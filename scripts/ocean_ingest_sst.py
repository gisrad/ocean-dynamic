#!/usr/bin/env python3
"""NOAA OISST v2.1 coastal sea surface temperature & Marine Heatwave ingest pipeline.

Fetches real daily OISST v2.1 from NOAA CoastWatch ERDDAP
(ncdcOisst21Agg_LonPM180 + NRT tail ncdcOisst21NrtAgg_LonPM180) in 5-year chunks
from 1982 to latest available date, computes cosine-latitude weighted coastal means,
1991-2020 climatology, Hobday et al. (2016) 90th-percentile seasonal MHW thresholds,
active MHW category, historical records, and outputs compact JSONs under
public/data/sst/.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import io
import json
import math
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import requests

ERDDAP_PRIMARY = "https://coastwatch.pfeg.noaa.gov/erddap/griddap"
ERDDAP_FALLBACK = "https://upwell.pfeg.noaa.gov/erddap/griddap"
AGG_DATASET = "ncdcOisst21Agg_LonPM180"
NRT_DATASET = "ncdcOisst21NrtAgg_LonPM180"
USER_AGENT = "transbulent-ocean-ingest/1.0 (+https://ocean.transbulent.id)"

ID_MONTHS = [
    "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
    "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
]

MHW_LABELS = {
    "none": "Normal (Di Bawah Ambang MHW)",
    "moderate": "MHW Sedang (Kategori I)",
    "strong": "MHW Kuat (Kategori II)",
    "severe": "MHW Parah (Kategori III)",
    "extreme": "MHW Ekstrem (Kategori IV)",
}

MHW_IMPACTS = {
    "none": "Suhu permukaan laut pesisir berada di bawah ambang persentil ke-90 musiman Hobday dkk. (2016).",
    "moderate": "Anomali panas melampaui persentil ke-90 selama >=5 hari; waspadai tekanan termal awal pada karang dangkal.",
    "strong": "Gelombang panas laut kuat (2-3x ambang); meningkatkan risiko pemutihan karang dan stres ikan pelagis.",
    "severe": "Gelombang panas laut parah (3-4x ambang); berisiko memicu pemutihan karang luas serta penguatan siklon lokal.",
    "extreme": "Gelombang panas laut ekstrem (>4x ambang); rekor anomali termal pesisir dengan dampak ekologis signifikan.",
}

BENCHMARK_COLORS = ["#D4891A", "#3B74A6", "#4D7344", "#7C4D8B"]

FIVE_YEAR_CHUNKS = [
    ("1982-01-01T12:00:00Z", "1986-12-31T12:00:00Z"),
    ("1987-01-01T12:00:00Z", "1991-12-31T12:00:00Z"),
    ("1992-01-01T12:00:00Z", "1996-12-31T12:00:00Z"),
    ("1997-01-01T12:00:00Z", "2001-12-31T12:00:00Z"),
    ("2002-01-01T12:00:00Z", "2006-12-31T12:00:00Z"),
    ("2007-01-01T12:00:00Z", "2011-12-31T12:00:00Z"),
    ("2012-01-01T12:00:00Z", "2016-12-31T12:00:00Z"),
    ("2017-01-01T12:00:00Z", "2021-12-31T12:00:00Z"),
    ("2022-01-01T12:00:00Z", "last"),
]


def snap_oisst_bounds(vmin: float, vmax: float) -> tuple[float, float]:
    """Snap [vmin, vmax] inward onto exact 0.25 deg OISST cell centers (...125, .375, .625, .875)."""
    lo = math.ceil((vmin - 0.125) / 0.25) * 0.25 + 0.125
    hi = math.floor((vmax - 0.125) / 0.25) * 0.25 + 0.125
    if lo > hi:
        mid = round((vmin + vmax) * 0.5 / 0.25) * 0.25 + 0.125
        return mid, mid
    return round(lo, 3), round(hi, 3)


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp * 0.5) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl * 0.5) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, a)))


def dist_to_polyline_km(lon: float, lat: float, poly: list[list[float]]) -> float:
    best = 1e9
    for i in range(len(poly) - 1):
        x1, y1 = poly[i]
        x2, y2 = poly[i + 1]
        dx, dy = x2 - x1, y2 - y1
        t = 0.0 if (dx == 0.0 and dy == 0.0) else max(
            0.0, min(1.0, ((lon - x1) * dx + (lat - y1) * dy) / (dx * dx + dy * dy))
        )
        px, py = x1 + t * dx, y1 + t * dy
        best = min(best, haversine_km(lon, lat, px, py))
    return best


def date_to_doy365(d: dt.date) -> int:
    """Map calendar date to 0..364 Day-of-Year, folding Feb 29 into Feb 28 (doy 58)."""
    is_leap = (d.year % 4 == 0 and d.year % 100 != 0) or (d.year % 400 == 0)
    yday = d.timetuple().tm_yday
    if not is_leap:
        return yday - 1
    if yday <= 59:
        return yday - 1
    if yday == 60:
        return 58
    return yday - 2


def doy365_to_label(doy: int, year: int | None = None) -> str:
    """Format 0..364 DOY into concise Indonesian date label, e.g. '18 Nov 2026' or '14 Okt'."""
    ref = dt.date(2023, 1, 1) + dt.timedelta(days=int(doy))
    m = ID_MONTHS[ref.month - 1]
    if year is None:
        return f"{ref.day:02d} {m}"
    return f"{ref.day:02d} {m} {year}"


def select_erddap_base() -> str:
    """Pick responsive ERDDAP mirror at startup so downed primary never stalls chunks."""
    for base in (ERDDAP_PRIMARY, ERDDAP_FALLBACK):
        try:
            r = requests.get(
                f"{base}/{AGG_DATASET}.dds",
                headers={"User-Agent": USER_AGENT},
                timeout=12,
            )
            if r.status_code == 200:
                print(f"[erddap] Selected mirror: {base}", flush=True)
                return base
        except requests.RequestException:
            continue
    return ERDDAP_FALLBACK


def build_chunks_for_bounds(lon_lo: float, lon_hi: float) -> list[tuple[str, str]]:
    """Use 1-year chunks for global span (avoid ERDDAP 408 timeout), 5-year chunks for regional."""
    if lon_hi - lon_lo > 120.0:
        cur_year = dt.datetime.now(dt.timezone.utc).year
        chunks: list[tuple[str, str]] = []
        for yr in range(1982, cur_year):
            chunks.append((f"{yr}-01-01T12:00:00Z", f"{yr}-12-31T12:00:00Z"))
        chunks.append((f"{cur_year}-01-01T12:00:00Z", "last"))
        return chunks
    return list(FIVE_YEAR_CHUNKS)


def fetch_erddap_csv(
    dataset: str,
    t_start: str,
    t_end: str,
    lat_lo: float,
    lat_hi: float,
    lat_stride: int,
    lon_lo: float,
    lon_hi: float,
    lon_stride: int,
    preferred_base: str = ERDDAP_PRIMARY,
    retries: int = 6,
    timeout: int = 150,
) -> str:
    """Download an ERDDAP OISST CSV slice with retries across primary and fallback mirrors."""
    query = (
        f"sst[({t_start}):1:({t_end})][(0):1:(0)]"
        f"[({lat_lo:.3f}):{lat_stride}:({lat_hi:.3f})]"
        f"[({lon_lo:.3f}):{lon_stride}:({lon_hi:.3f})]"
    )
    other_base = ERDDAP_FALLBACK if preferred_base == ERDDAP_PRIMARY else ERDDAP_PRIMARY
    last_err: Exception | None = None
    for attempt in range(retries):
        base = preferred_base if attempt % 2 == 0 else other_base
        url = f"{base}/{dataset}.csv?{query}"
        try:
            resp = requests.get(
                url,
                headers={"User-Agent": USER_AGENT},
                timeout=timeout,
            )
            if resp.status_code == 404 or (
                resp.status_code == 500 and "outside" in resp.text.lower()
            ):
                return ""
            if resp.status_code == 408 or resp.status_code == 429 or resp.status_code >= 500:
                last_err = RuntimeError(f"HTTP {resp.status_code} from {base}")
                wait_s = min(30.0, 3.0 * (2**attempt))
                print(
                    f"[warn] HTTP {resp.status_code} for {dataset} {t_start[:10]}..{t_end[:10]} ({base[:26]}), "
                    f"retry in {wait_s:.0f}s",
                    file=sys.stderr,
                    flush=True,
                )
                time.sleep(wait_s)
                continue
            resp.raise_for_status()
            return resp.text
        except requests.RequestException as exc:
            last_err = exc
            wait_s = min(30.0, 3.0 * (2**attempt))
            print(
                f"[warn] ERDDAP error ({exc}) on {dataset} {t_start[:10]}..{t_end[:10]} ({base[:26]}), "
                f"retry in {wait_s:.0f}s",
                file=sys.stderr,
                flush=True,
            )
            time.sleep(wait_s)
    raise RuntimeError(
        f"Failed ERDDAP {dataset} {t_start}..{t_end}: {last_err}"
    )


def parse_erddap_weighted_daily(
    csv_text: str,
    allowed_cells: set[tuple[float, float]] | None,
) -> tuple[dict[str, float], set[tuple[float, float]]]:
    """Parse ERDDAP CSV text into cosine-latitude weighted daily SST means."""
    if not csv_text:
        return {}, set()
    lines = csv_text.splitlines()
    if len(lines) < 3:
        return {}, set()

    num_by_day: dict[str, float] = defaultdict(float)
    den_by_day: dict[str, float] = defaultdict(float)
    seen_cells: set[tuple[float, float]] = set()
    cos_cache: dict[float, float] = {}

    for line in lines[2:]:
        if not line:
            continue
        row = line.split(",")
        if len(row) < 5:
            continue
        sst_str = row[4].strip()
        if not sst_str or sst_str == "NaN" or sst_str.lower() == "nan":
            continue
        try:
            sst_val = float(sst_str)
            lat = float(row[2])
            lon = float(row[3])
        except ValueError:
            continue
        if not math.isfinite(sst_val):
            continue

        if allowed_cells is not None:
            cell_key = (round(lon, 3), round(lat, 3))
            if cell_key not in allowed_cells:
                continue
            seen_cells.add(cell_key)
        else:
            seen_cells.add((round(lon, 3), round(lat, 3)))

        w = cos_cache.get(lat)
        if w is None:
            w = math.cos(math.radians(lat))
            cos_cache[lat] = w
        day_str = row[0][:10]
        num_by_day[day_str] += w * sst_val
        den_by_day[day_str] += w

    daily = {
        d: num_by_day[d] / den_by_day[d]
        for d in num_by_day
        if den_by_day[d] > 0.0
    }
    return daily, seen_cells


def compute_allowed_cells(region_cfg: dict[str, Any]) -> tuple[
    tuple[float, float, float, float],
    int,
    int,
    set[tuple[float, float]] | None,
]:
    """Compute snapped ERDDAP bounds and optional 75 km coastal cell filter."""
    bbox = region_cfg["bbox"]
    lat_lo, lat_hi = snap_oisst_bounds(bbox["lat"][0], bbox["lat"][1])
    lon_lo, lon_hi = snap_oisst_bounds(bbox["lon"][0], bbox["lon"][1])
    lat_stride = int(region_cfg.get("latStride", 2))
    lon_stride = int(region_cfg.get("lonStride", 2))

    poly = region_cfg.get("coastPolyline")
    max_km = region_cfg.get("maxCoastKm")
    if not poly or not max_km:
        return (lat_lo, lat_hi, lon_lo, lon_hi), lat_stride, lon_stride, None

    allowed: set[tuple[float, float]] = set()
    n_lat = int(round((lat_hi - lat_lo) / (0.25 * lat_stride))) + 1
    n_lon = int(round((lon_hi - lon_lo) / (0.25 * lon_stride))) + 1
    for i in range(n_lat):
        lat = round(lat_lo + i * 0.25 * lat_stride, 3)
        if lat > lat_hi + 1e-6:
            break
        for j in range(n_lon):
            lon = round(lon_lo + j * 0.25 * lon_stride, 3)
            if lon > lon_hi + 1e-6:
                break
            if dist_to_polyline_km(lon, lat, poly) <= float(max_km):
                allowed.add((lon, lat))
    if not allowed:
        raise RuntimeError(f"Coastal mask produced 0 candidate cells for {region_cfg['id']}")
    return (lat_lo, lat_hi, lon_lo, lon_hi), lat_stride, lon_stride, allowed


def circular_moving_mean(arr: np.ndarray, half_win: int = 15) -> np.ndarray:
    """Compute 31-day (2*half_win + 1) circular moving mean over length-365 array."""
    n = len(arr)
    out = np.empty(n, dtype=np.float64)
    offsets = np.arange(-half_win, half_win + 1)
    for d in range(n):
        idx = (d + offsets) % n
        out[d] = np.nanmean(arr[idx])
    return out


def compute_climatology_and_threshold(
    sst_by_year: dict[int, np.ndarray],
) -> tuple[np.ndarray, np.ndarray]:
    """Compute 1991-2020 daily baseline mean and Hobday et al. (2016) 90th-percentile threshold."""
    base_years = [y for y in range(1991, 2021) if y in sst_by_year]
    if len(base_years) < 20:
        raise RuntimeError(f"Insufficient baseline years (1991-2020): {len(base_years)}")
    base_mat = np.stack([sst_by_year[y] for y in base_years], axis=0)  # (30, 365)

    clim_raw = np.empty(365, dtype=np.float64)
    p90_raw = np.empty(365, dtype=np.float64)
    win_offsets = np.arange(-5, 6)  # 11-day moving window
    for d in range(365):
        idx = (d + win_offsets) % 365
        pool = base_mat[:, idx].ravel()
        pool = pool[np.isfinite(pool)]
        clim_raw[d] = float(np.mean(pool))
        p90_raw[d] = float(np.percentile(pool, 90))

    clim_mean = circular_moving_mean(clim_raw, half_win=15)
    p90_smooth = circular_moving_mean(p90_raw, half_win=15)
    threshold90 = p90_smooth - clim_mean
    return clim_mean, threshold90


def detect_mhw_metrics(
    anom_by_year: dict[int, np.ndarray],
    threshold90: np.ndarray,
    latest_date: dt.date,
) -> tuple[dict[str, Any], int]:
    """Detect active Hobday et al. (2016) MHW status (>=5 consecutive days above threshold90)."""
    cur_y = latest_date.year
    prev_y = cur_y - 1
    latest_doy = date_to_doy365(latest_date)

    # Concatenate previous year tail + current year up to latest_doy so New Year spells connect cleanly
    series: list[tuple[int, float, float]] = []
    if prev_y in anom_by_year:
        for d in range(365):
            v = float(anom_by_year[prev_y][d])
            if math.isfinite(v):
                series.append((prev_y, v, float(threshold90[d])))
    cur_arr = anom_by_year[cur_y]
    for d in range(latest_doy + 1):
        v = float(cur_arr[d])
        if math.isfinite(v):
            series.append((cur_y, v, float(threshold90[d])))

    exceed = [v > th for _, v, th in series]
    # Identify spells >= 5 consecutive days
    n = len(exceed)
    in_mhw = [False] * n
    i = 0
    while i < n:
        if not exceed[i]:
            i += 1
            continue
        j = i
        while j < n and exceed[j]:
            j += 1
        if j - i >= 5:
            for k in range(i, j):
                in_mhw[k] = True
        i = j

    # Active consecutive exceedance streak ending at latest day
    streak = 0
    for k in range(n - 1, -1, -1):
        if exceed[k]:
            streak += 1
        else:
            break

    cur_year_mhw_days = sum(1 for idx, (yr, _, _) in enumerate(series) if yr == cur_y and in_mhw[idx])

    status = "none"
    if streak >= 5 and n > 0:
        _, latest_anom, latest_th = series[-1]
        ratio = latest_anom / max(latest_th, 1e-6)
        if ratio >= 4.0:
            status = "extreme"
        elif ratio >= 3.0:
            status = "severe"
        elif ratio >= 2.0:
            status = "strong"
        else:
            status = "moderate"

    return (
        {
            "status": status,
            "categoryLabel": MHW_LABELS[status],
            "activeStreakDays": streak,
            "minConsecutiveDays": 5,
            "currentYearMhwDays": cur_year_mhw_days,
        },
        latest_doy,
    )


def ingest_sst_region(
    region_cfg: dict[str, Any],
    existing_path: Path | None,
    incremental: bool,
) -> tuple[dict[str, Any], str]:
    """Fetch OISST v2.1 series for one region and compute full MHW & anomaly output."""
    rid = region_cfg["id"]
    (lat_lo, lat_hi, lon_lo, lon_hi), lat_stride, lon_stride, allowed_cells = (
        compute_allowed_cells(region_cfg)
    )

    daily_sst: dict[str, float] = {}
    seen_cells: set[tuple[float, float]] = set()
    chunks_to_fetch = build_chunks_for_bounds(lon_lo, lon_hi)
    preferred_base = select_erddap_base()

    # Optional incremental reuse if caller asks for --incremental and existing JSON exists
    reused_years: dict[int, np.ndarray] = {}
    reused_clim: np.ndarray | None = None
    if incremental and existing_path and existing_path.exists():
        try:
            prev = json.loads(existing_path.read_text(encoding="utf-8"))
            if prev.get("yearStart") == 1982 and len(prev.get("climatologyC", [])) == 365:
                reused_clim = np.array(prev["climatologyC"], dtype=np.float64)
                for y_str, arr in prev.get("years", {}).items():
                    yr = int(y_str)
                    if yr < 2022:
                        reused_years[yr] = np.array(
                            [np.nan if v is None else float(v) for v in arr],
                            dtype=np.float64,
                        ) + reused_clim
                chunks_to_fetch = [("2022-01-01T12:00:00Z", "last")]
        except Exception:
            reused_years = {}
            reused_clim = None

    print(
        f"[{rid}] Querying OISST v2.1 ({len(chunks_to_fetch)} agg chunks, "
        f"lat=[{lat_lo},{lat_hi}]:{lat_stride}, lon=[{lon_lo},{lon_hi}]:{lon_stride})...",
        flush=True,
    )

    # Fetch Agg chunks concurrently (bounded to 3 workers to avoid ERDDAP 502/503 overload)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = {
            pool.submit(
                fetch_erddap_csv,
                AGG_DATASET,
                t0,
                t1,
                lat_lo,
                lat_hi,
                lat_stride,
                lon_lo,
                lon_hi,
                lon_stride,
                preferred_base,
            ): (t0, t1)
            for t0, t1 in chunks_to_fetch
        }
        for fut in concurrent.futures.as_completed(futures):
            t0, t1 = futures[fut]
            csv_text = fut.result()
            chunk_daily, chunk_cells = parse_erddap_weighted_daily(csv_text, allowed_cells)
            daily_sst.update(chunk_daily)
            seen_cells.update(chunk_cells)
            print(f"  [{rid}] Agg {t0[:4]}..{t1[:4]}: {len(chunk_daily)} days", flush=True)

    max_agg_day = max(daily_sst.keys()) if daily_sst else "2022-01-01"
    nrt_start_dt = dt.date.fromisoformat(max_agg_day) + dt.timedelta(days=1)
    nrt_csv = fetch_erddap_csv(
        NRT_DATASET,
        f"{nrt_start_dt.isoformat()}T12:00:00Z",
        "last",
        lat_lo,
        lat_hi,
        lat_stride,
        lon_lo,
        lon_hi,
        lon_stride,
        preferred_base,
        timeout=90,
    )
    nrt_daily, nrt_cells = parse_erddap_weighted_daily(nrt_csv, allowed_cells)
    if nrt_daily:
        daily_sst.update(nrt_daily)
        seen_cells.update(nrt_cells)
        print(f"  [{rid}] NRT tail ({nrt_start_dt}..{max(nrt_daily.keys())}): +{len(nrt_daily)} days")

    # Fill isolated missing ERDDAP granules (notably 1992-1998) via chronological linear interpolation
    observed_days_count = len(daily_sst)
    interpolated_gap_days = 0
    if daily_sst and not reused_years:
        sorted_days = sorted(daily_sst.keys())
        d_min = dt.date.fromisoformat(sorted_days[0]).toordinal()
        d_max = dt.date.fromisoformat(sorted_days[-1]).toordinal()
        obs_ord = np.array([dt.date.fromisoformat(s).toordinal() for s in sorted_days], dtype=np.float64)
        obs_val = np.array([daily_sst[s] for s in sorted_days], dtype=np.float64)
        all_ord = np.arange(d_min, d_max + 1, dtype=np.float64)
        interp_val = np.interp(all_ord, obs_ord, obs_val)
        for ord_i, val_i in zip(all_ord, interp_val):
            d_str = dt.date.fromordinal(int(ord_i)).isoformat()
            if d_str not in daily_sst:
                daily_sst[d_str] = float(val_i)
                interpolated_gap_days += 1

    # Organize into 365-day year arrays (leap Feb 29 averaged into Feb 28)
    accum: dict[int, dict[int, list[float]]] = defaultdict(lambda: defaultdict(list))
    for day_str, val in daily_sst.items():
        d_obj = dt.date.fromisoformat(day_str)
        if d_obj.year < 1982:
            continue
        accum[d_obj.year][date_to_doy365(d_obj)].append(val)

    sst_by_year: dict[int, np.ndarray] = dict(reused_years)
    for yr, doy_map in accum.items():
        arr = np.full(365, np.nan, dtype=np.float64)
        for doy, vals in doy_map.items():
            arr[doy] = float(np.mean(vals))
        sst_by_year[yr] = arr

    all_years = sorted(sst_by_year.keys())
    year_start = all_years[0]
    year_end = all_years[-1]
    latest_date_str = max(daily_sst.keys())
    latest_date = dt.date.fromisoformat(latest_date_str)
    latest_sst_c = daily_sst[latest_date_str]

    clim_mean, threshold90 = compute_climatology_and_threshold(sst_by_year)

    anom_by_year: dict[int, np.ndarray] = {
        yr: sst_by_year[yr] - clim_mean for yr in all_years
    }
    mhw_info, latest_doy = detect_mhw_metrics(anom_by_year, threshold90, latest_date)

    # Prior-year record (1982 .. year_end - 1) and current-year peak
    best_old_val = -1e9
    best_old_yr = year_start
    best_old_doy = 0
    for yr in all_years:
        if yr >= year_end:
            continue
        arr = anom_by_year[yr]
        if not np.isfinite(arr).any():
            continue
        d_idx = int(np.nanargmax(arr))
        val = float(arr[d_idx])
        if val > best_old_val:
            best_old_val = val
            best_old_yr = yr
            best_old_doy = d_idx

    cur_arr = anom_by_year[year_end]
    cur_peak_doy = int(np.nanargmax(cur_arr))
    cur_peak_val = float(cur_arr[cur_peak_doy])

    old_record = {
        "year": int(best_old_yr),
        "doy": int(best_old_doy),
        "dateLabel": doy365_to_label(best_old_doy, best_old_yr),
        "anomalyC": round(best_old_val, 2),
        "anomalyF": round(best_old_val * 9.0 / 5.0, 2),
    }
    cur_peak = {
        "year": int(year_end),
        "doy": int(cur_peak_doy),
        "dateLabel": doy365_to_label(cur_peak_doy, year_end),
        "anomalyC": round(cur_peak_val, 2),
        "anomalyF": round(cur_peak_val * 9.0 / 5.0, 2),
    }

    latest_anom_c = float(anom_by_year[year_end][latest_doy])
    prelim_cutoff = (latest_date - dt.timedelta(days=13)).isoformat()

    years_json: dict[str, list[float | None]] = {}
    for yr in all_years:
        arr = anom_by_year[yr]
        years_json[str(yr)] = [
            round(float(v), 2) if math.isfinite(float(v)) else None
            for v in arr
        ]

    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    thresh_latest = round(float(threshold90[latest_doy]), 2)
    latest_anom_round = round(latest_anom_c, 2)
    latest_sst_round = round(float(latest_sst_c), 2)
    bench_objs = [
        {
            "year": int(yr),
            "color": BENCHMARK_COLORS[idx % len(BENCHMARK_COLORS)],
            "label": str(yr),
        }
        for idx, yr in enumerate(region_cfg["benchmarkYears"])
    ]
    mhw_status_obj = {
        "category": mhw_info["status"],
        "label": mhw_info["categoryLabel"],
        "consecutiveDays": mhw_info["activeStreakDays"],
        "thresholdC": thresh_latest,
        "impactNote": MHW_IMPACTS[mhw_info["status"]],
    }

    payload = {
        "key": rid,
        "id": rid,
        "name": region_cfg["name"],
        "subtitle": f"Anomali suhu laut harian terhadap klimatologi 1991â€“2020 ({region_cfg['latRangeLabel']})",
        "latRangeLabel": region_cfg["latRangeLabel"],
        "baseline": "1991â€“2020",
        "baselinePeriod": "1991â€“2020",
        "source": "NOAA OISST v2.1",
        "generatedAt": now_iso,
        "yearStart": int(year_start),
        "yearEnd": int(year_end),
        "currentYear": int(year_end),
        "preliminaryDays": 14,
        "latestDate": latest_date_str,
        "isPreliminary": True,
        "latestAnomalyC": latest_anom_round,
        "latestSstC": latest_sst_round,
        "mhwStatus": mhw_status_obj,
        "benchmarkYears": bench_objs,
        "benchmarkYearNumbers": region_cfg["benchmarkYears"],
        "validOceanCells": len(seen_cells) if seen_cells else int(region_cfg.get("validOceanCells", 0)),
        "observedDays": int(observed_days_count),
        "interpolatedGapDays": int(interpolated_gap_days),
        "climatologyC": [round(float(v), 2) for v in clim_mean],
        "threshold90": [round(float(v), 2) for v in threshold90],
        "years": years_json,
        "latest": {
            "date": latest_date_str,
            "dateLabel": doy365_to_label(latest_doy, latest_date.year),
            "doy": int(latest_doy),
            "sstC": latest_sst_round,
            "anomalyC": latest_anom_round,
            "anomalyF": round(latest_anom_c * 9.0 / 5.0, 2),
            "threshold90C": thresh_latest,
            "isPreliminary": True,
            "preliminaryDays": 14,
            "preliminaryCutoffDate": prelim_cutoff,
            "preliminaryNote": "14 hari terakhir berstatus preliminary (NRT OISST v2.1)",
        },
        "mhw": mhw_info,
        "oldRecord": old_record,
        "currentYearPeak": cur_peak,
        "isNewAllTimeRecord": bool(cur_peak_val > best_old_val),
        "insetMap": region_cfg["insetMap"],
    }
    return payload, latest_date_str


def enrich_existing_sst_file(region_cfg: dict[str, Any], out_path: Path) -> tuple[dict[str, Any], str]:
    """Enrich an already-ingested OISST JSON file with full frontend contract fields."""
    prev = json.loads(out_path.read_text(encoding="utf-8"))
    rid = region_cfg["id"]
    latest = prev["latest"]
    mhw_info = prev["mhw"]
    bench_objs = [
        {
            "year": int(yr),
            "color": BENCHMARK_COLORS[idx % len(BENCHMARK_COLORS)],
            "label": str(yr),
        }
        for idx, yr in enumerate(region_cfg["benchmarkYears"])
    ]
    prev["key"] = rid
    prev["subtitle"] = f"Anomali suhu laut harian terhadap klimatologi 1991â€“2020 ({region_cfg['latRangeLabel']})"
    prev["baselinePeriod"] = "1991â€“2020"
    prev["preliminaryDays"] = 14
    prev["latestDate"] = latest["date"]
    prev["isPreliminary"] = True
    prev["latestAnomalyC"] = latest["anomalyC"]
    prev["latestSstC"] = latest["sstC"]
    prev["mhwStatus"] = {
        "category": mhw_info["status"],
        "label": mhw_info["categoryLabel"],
        "consecutiveDays": mhw_info["activeStreakDays"],
        "thresholdC": latest["threshold90C"],
        "impactNote": MHW_IMPACTS[mhw_info["status"]],
    }
    prev["benchmarkYears"] = bench_objs
    prev["benchmarkYearNumbers"] = region_cfg["benchmarkYears"]
    return prev, latest["date"]


def build_region_summary(rid: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "key": rid,
        "id": rid,
        "name": payload["name"],
        "latRangeLabel": payload["latRangeLabel"],
        "dataUrl": f"/data/sst/{rid}.json",
        "benchmarkYears": payload["benchmarkYearNumbers"],
        "yearStart": payload["yearStart"],
        "yearEnd": payload["yearEnd"],
        "latest": payload["latest"],
        "mhw": payload["mhw"],
        "oldRecord": payload["oldRecord"],
        "currentYearPeak": payload["currentYearPeak"],
        "isNewAllTimeRecord": payload["isNewAllTimeRecord"],
    }


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Ingest NOAA OISST v2.1 daily coastal anomalies")
    parser.add_argument(
        "--corridors",
        type=Path,
        default=repo_root / "scripts" / "ocean_corridors.json",
        help="Path to ocean_corridors.json",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=repo_root / "public" / "data" / "sst",
        help="Output directory for SST JSON files",
    )
    parser.add_argument(
        "--region",
        default="all",
        help="SST region ID or 'all'",
    )
    parser.add_argument(
        "--only",
        default="",
        help="Comma-separated SST region keys to ingest while preserving other existing JSONs",
    )
    parser.add_argument(
        "--incremental",
        action="store_true",
        help="Reuse pre-2022 series from existing output JSONs and only refresh 2022-last",
    )
    parser.add_argument(
        "--reformat-existing",
        action="store_true",
        help="Enrich existing SST JSON files in-place without hitting ERDDAP",
    )
    args = parser.parse_args()

    cfg = json.loads(args.corridors.read_text(encoding="utf-8"))
    sst_regions: dict[str, dict[str, Any]] = cfg["sstRegions"]
    if args.only.strip():
        selected = [k.strip() for k in args.only.split(",") if k.strip()]
    elif args.region != "all":
        selected = [k.strip() for k in args.region.split(",") if k.strip()]
    else:
        selected = list(sst_regions.keys())

    for rid in selected:
        if rid not in sst_regions:
            raise ValueError(f"Unknown SST region '{rid}'. Available: {list(sst_regions.keys())}")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    summaries: dict[str, dict[str, Any]] = {}

    index_path = args.out_dir / "index.json"
    if index_path.exists():
        try:
            prev_idx = json.loads(index_path.read_text(encoding="utf-8"))
            for item in prev_idx.get("regions", []):
                summaries[item["id"]] = item
        except Exception:
            pass

    for rid in selected:
        out_path = args.out_dir / f"{rid}.json"
        if args.reformat_existing and out_path.exists():
            payload, latest_str = enrich_existing_sst_file(sst_regions[rid], out_path)
        else:
            payload, latest_str = ingest_sst_region(sst_regions[rid], out_path, args.incremental)
        out_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        out_path.write_text(out_text, encoding="utf-8")
        size_kb = len(out_text.encode("utf-8")) / 1024.0
        print(
            f"[{rid}] Wrote {out_path.name} ({size_kb:.1f} KB), latest={latest_str} "
            f"({payload['latest']['anomalyC']:+.2f}Â°C), MHW={payload['mhw']['status']}, "
            f"oldRecord={payload['oldRecord']['anomalyC']:+.2f}Â°C ({payload['oldRecord']['dateLabel']})"
        )
        summaries[rid] = build_region_summary(rid, payload)

    # Ensure any preserved existing region JSON not in `summaries` is also picked up into index.json
    for rid in sst_regions:
        if rid not in summaries:
            existing_file = args.out_dir / f"{rid}.json"
            if existing_file.exists():
                try:
                    existing_payload = json.loads(existing_file.read_text(encoding="utf-8"))
                    summaries[rid] = build_region_summary(rid, existing_payload)
                except Exception:
                    pass

    ordered_summaries = [summaries[k] for k in sst_regions if k in summaries]
    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    index_payload = {
        "version": 1,
        "runId": f"oisst-{now_iso[:10]}",
        "generatedAt": now_iso,
        "source": "NOAA OISST v2.1 (ERDDAP coastwatch.pfeg.noaa.gov)",
        "baseline": "1991â€“2020",
        "defaultRegion": "selatan-jawa-bali",
        "regions": ordered_summaries,
    }
    index_path.write_text(
        json.dumps(index_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Wrote index: {index_path} ({len(ordered_summaries)} regions)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
