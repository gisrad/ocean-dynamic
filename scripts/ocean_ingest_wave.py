#!/usr/bin/env python3
"""Ocean wave forecast ingest pipeline for ocean.transbulent.id.

Supports:
  - --source open-meteo (default):
      * 'global' via PacIOOS NOAA WAVEWATCH III Global ERDDAP (ww3_global)
      * regional grids ('indonesia', 'us-west-coast') via Open-Meteo Marine API
      * all coastal corridors & calibrated Rob (tide anomaly + wave setup) via Open-Meteo Marine
  - --source gfs-s3: NOAA GFS-Wave 0.25 deg GRIB2 from AWS Open Data S3 (xarray + cfgrib)
  - --source cmems: Copernicus Marine GLOBAL_ANALYSISFORECAST_WAV_001_027 (1/12 deg)

Outputs under apps/ocean/public/data/waves/:
  - manifest.json
  - <region>/frames/f00.png .. f55.png (RGBA8 quantized ocean textures, row 0 = latMax, A=255)
  - <region>/coastal-peaks.json
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
import requests
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter, map_coordinates

OPEN_METEO_URL = "https://marine-api.open-meteo.com/v1/marine"
PACIOOS_WW3_URL = "https://pae-paha.pacioos.hawaii.edu/erddap/griddap/ww3_global.csv"
GFS_S3_BASE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
FRAME_COUNT = 56
STEP_HOURS = 3
BATCH_SIZE = 70
WW3_CHUNK_STEPS = 8
USER_AGENT = "transbulent-ocean-ingest/1.1 (+https://ocean.transbulent.id)"

BMKG_LABELS = {
    "tenang": "Tenang",
    "rendah": "Rendah",
    "sedang": "Sedang",
    "tinggi": "Tinggi",
    "sangat-tinggi": "Sangat Tinggi",
    "ekstrem": "Ekstrem",
}


def classify_bmkg(hs: float) -> str:
    if hs < 0.5:
        return "tenang"
    if hs < 1.25:
        return "rendah"
    if hs < 2.5:
        return "sedang"
    if hs < 4.0:
        return "tinggi"
    if hs < 6.0:
        return "sangat-tinggi"
    return "ekstrem"


def classify_rob(total_surge_m: float) -> str:
    if total_surge_m >= 1.35:
        return "siaga"
    if total_surge_m >= 0.90:
        return "waspada"
    return "rendah"


def to_utc_iso(ts_str: str) -> str:
    """Normalize Open-Meteo or datetime string to YYYY-MM-DDTHH:MM:SSZ."""
    clean = ts_str.strip()
    if clean.endswith("Z"):
        return clean if len(clean) == 20 else clean.replace("Z", ":00Z")
    if len(clean) == 16:
        return f"{clean}:00Z"
    return f"{clean}Z"


def http_get_json(
    session: requests.Session,
    url: str,
    params: dict[str, Any],
    retries: int = 6,
    timeout: int = 35,
) -> Any:
    """GET JSON with polite exponential backoff on transient failures or 429."""
    for attempt in range(retries):
        try:
            resp = session.get(url, params=params, timeout=timeout)
            if resp.status_code == 429 or resp.status_code >= 500:
                if resp.status_code == 429 and "hourly api request limit" in resp.text.lower():
                    raise RuntimeError(f"Open-Meteo hourly limit exceeded: {resp.text.strip()}")
                retry_after = resp.headers.get("Retry-After")
                wait_s = (
                    float(retry_after)
                    if retry_after and retry_after.replace(".", "", 1).isdigit()
                    else min(65.0, 5.0 * (2**attempt))
                )
                print(
                    f"[warn] HTTP {resp.status_code} from {url}, retrying in {wait_s:.1f}s...",
                    file=sys.stderr,
                )
                time.sleep(wait_s)
                continue
            resp.raise_for_status()
            return resp.json()
        except requests.RequestException as exc:
            if attempt == retries - 1:
                raise
            wait_s = min(45.0, 2.5 * (2**attempt))
            print(
                f"[warn] Request error ({exc}), retrying in {wait_s:.1f}s...",
                file=sys.stderr,
            )
            time.sleep(wait_s)
    raise RuntimeError(f"Failed GET {url} after {retries} attempts")


def http_get_text(
    session: requests.Session,
    url: str,
    retries: int = 5,
    timeout: int = 90,
) -> str:
    """GET plain/CSV text with polite exponential backoff."""
    for attempt in range(retries):
        try:
            resp = session.get(url, timeout=timeout)
            if resp.status_code == 429 or resp.status_code >= 500:
                wait_s = min(45.0, 4.0 * (2**attempt))
                print(
                    f"[warn] HTTP {resp.status_code} from {url[:90]}..., retrying in {wait_s:.1f}s...",
                    file=sys.stderr,
                )
                time.sleep(wait_s)
                continue
            resp.raise_for_status()
            return resp.text
        except requests.RequestException as exc:
            if attempt == retries - 1:
                raise
            wait_s = min(45.0, 3.0 * (2**attempt))
            print(
                f"[warn] Request error ({exc}), retrying in {wait_s:.1f}s...",
                file=sys.stderr,
            )
            time.sleep(wait_s)
    raise RuntimeError(f"Failed GET {url[:90]} after {retries} attempts")


def fetch_open_meteo_points(
    session: requests.Session,
    coords: list[tuple[float, float]],
    sleep_s: float = 1.0,
) -> list[dict[str, Any]]:
    """Fetch Open-Meteo Marine hourly series for (lon, lat) coords in batches <= 70."""
    results: list[dict[str, Any]] = []
    total_batches = math.ceil(len(coords) / BATCH_SIZE)
    for b_idx, start in enumerate(range(0, len(coords), BATCH_SIZE), start=1):
        batch = coords[start : start + BATCH_SIZE]
        params = {
            "latitude": ",".join(f"{lat:.5f}" for _, lat in batch),
            "longitude": ",".join(f"{lon:.5f}" for lon, _ in batch),
            "hourly": "wave_height,wave_period,wave_direction,sea_level_height_msl",
            "forecast_days": 7,
            "timezone": "UTC",
        }
        payload = http_get_json(session, OPEN_METEO_URL, params)
        if isinstance(payload, dict):
            results.append(payload)
        elif isinstance(payload, list):
            results.extend(payload)
        else:
            raise ValueError(f"Unexpected Open-Meteo payload type: {type(payload)}")
        if total_batches > 15 and (b_idx % 10 == 0 or b_idx == total_batches):
            print(f"  [open-meteo] batch {b_idx}/{total_batches} complete", flush=True)
        if start + BATCH_SIZE < len(coords) and sleep_s > 0:
            time.sleep(sleep_s)
    return results


def parse_corridor_series(
    region_cfg: dict[str, Any],
    responses: list[dict[str, Any]],
    slices: dict[str, slice],
) -> dict[str, list[dict[str, np.ndarray]]]:
    corridor_series: dict[str, list[dict[str, np.ndarray]]] = {}
    for corr in region_cfg["corridors"]:
        cid = corr["id"]
        slc = slices[cid]
        pts_data: list[dict[str, np.ndarray]] = []
        for item in responses[slc]:
            hourly = item.get("hourly", {})
            pts_data.append(
                {
                    "hs": np.array(
                        [np.nan if v is None else float(v) for v in hourly.get("wave_height", [])],
                        dtype=np.float64,
                    ),
                    "tp": np.array(
                        [np.nan if v is None else float(v) for v in hourly.get("wave_period", [])],
                        dtype=np.float64,
                    ),
                    "dir": np.array(
                        [np.nan if v is None else float(v) for v in hourly.get("wave_direction", [])],
                        dtype=np.float64,
                    ),
                    "sea_level": np.array(
                        [
                            np.nan if v is None else float(v)
                            for v in hourly.get("sea_level_height_msl", [])
                        ],
                        dtype=np.float64,
                    ),
                }
            )
        corridor_series[cid] = pts_data
    return corridor_series


def fill_temporal_gaps(arr: np.ndarray, valid_mask: np.ndarray) -> np.ndarray:
    """Fill isolated or trailing NaN timesteps on valid ocean cells by temporal interpolation."""
    out = arr.copy()
    t_len, ny, nx = out.shape
    t_idx = np.arange(t_len)
    for r in range(ny):
        for c in range(nx):
            if not valid_mask[r, c]:
                continue
            series = out[:, r, c]
            finite = np.isfinite(series)
            if finite.all():
                continue
            if finite.any():
                out[:, r, c] = np.interp(t_idx, t_idx[finite], series[finite])
    return out


def fill_temporal_dir_gaps(arr: np.ndarray, valid_mask: np.ndarray) -> np.ndarray:
    """Fill temporal gaps in wave direction (deg) via unit vector interpolation."""
    out = arr.copy()
    t_len, ny, nx = out.shape
    t_idx = np.arange(t_len)
    for r in range(ny):
        for c in range(nx):
            if not valid_mask[r, c]:
                continue
            series = out[:, r, c]
            finite = np.isfinite(series)
            if finite.all():
                continue
            if finite.any():
                rad = np.deg2rad(series[finite])
                cos_i = np.interp(t_idx, t_idx[finite], np.cos(rad))
                sin_i = np.interp(t_idx, t_idx[finite], np.sin(rad))
                out[:, r, c] = (np.degrees(np.arctan2(sin_i, cos_i)) + 360.0) % 360.0
    return out


def upsample_and_encode_frame(
    hs_c: np.ndarray,
    tp_c: np.ndarray,
    dir_c: np.ndarray,
    ocean_mask: np.ndarray,
    out_w: int,
    out_h: int,
    wrap_lon: bool = False,
) -> np.ndarray:
    """Upsample coarse (ny, nx) grid to (out_h, out_w) RGBA8 with full-raster EDT ocean fill (A=255).

    Valid ocean pixels remain intact; land pixels receive nearest-valid-ocean RGB
    so crisp vector land polygons can render directly on top without coastal dark fringes.
    """
    if wrap_lon:
        # Append -180 deg column onto +180 deg edge so global longitude spans [-180, +180] seamlessly
        hs_c = np.concatenate([hs_c, hs_c[:, :1]], axis=1)
        tp_c = np.concatenate([tp_c, tp_c[:, :1]], axis=1)
        dir_c = np.concatenate([dir_c, dir_c[:, :1]], axis=1)
        ocean_mask = np.concatenate([ocean_mask, ocean_mask[:, :1]], axis=1)

    ny, nx = ocean_mask.shape
    y_coords = np.linspace(0.0, ny - 1.0, out_h)
    x_coords = np.linspace(0.0, nx - 1.0, out_w)
    yy, xx = np.meshgrid(y_coords, x_coords, indexing="ij")

    mask_f = ocean_mask.astype(np.float64)
    w_fine = map_coordinates(mask_f, [yy, xx], order=1, mode="nearest")
    valid_interp = w_fine > 0.05
    ocean_fine = w_fine >= 0.45

    rad_c = np.deg2rad(np.where(ocean_mask & np.isfinite(dir_c), dir_c, 0.0))
    uc = np.where(ocean_mask & np.isfinite(dir_c), np.cos(rad_c), 0.0)
    vc = np.where(ocean_mask & np.isfinite(dir_c), np.sin(rad_c), 0.0)
    hs_clean = np.where(ocean_mask & np.isfinite(hs_c), hs_c, 0.0)
    tp_clean = np.where(ocean_mask & np.isfinite(tp_c), tp_c, 0.0)

    gauss_mode: Any = ("nearest", "wrap") if wrap_lon else "nearest"
    w_gauss = gaussian_filter(valid_interp.astype(np.float64), sigma=1.4, mode=gauss_mode)
    w_gauss_safe = np.maximum(w_gauss, 1e-6)
    w_fine_safe = np.maximum(w_fine, 1e-6)

    def smooth_field(coarse: np.ndarray) -> np.ndarray:
        num = map_coordinates(coarse, [yy, xx], order=1, mode="nearest")
        fine = np.where(valid_interp, num / w_fine_safe, 0.0)
        smoothed = gaussian_filter(
            np.where(valid_interp, fine, 0.0), sigma=1.4, mode=gauss_mode
        )
        return np.where(valid_interp, smoothed / w_gauss_safe, 0.0)

    hs_smooth = smooth_field(hs_clean)
    tp_smooth = smooth_field(tp_clean)
    u_smooth = smooth_field(uc)
    v_smooth = smooth_field(vc)

    if wrap_lon:
        # Tile 3x horizontally so EDT nearest-ocean search wraps cleanly across +-180 deg
        tiled_land = np.tile(~ocean_fine, (1, 3))
        indices = distance_transform_edt(
            tiled_land, return_distances=False, return_indices=True
        )
        idx_r = indices[0][:, out_w : 2 * out_w]
        idx_c = indices[1][:, out_w : 2 * out_w] % out_w
    else:
        indices = distance_transform_edt(
            ~ocean_fine, return_distances=False, return_indices=True
        )
        idx_r = indices[0]
        idx_c = indices[1]

    hs_out = hs_smooth[idx_r, idx_c]
    tp_out = tp_smooth[idx_r, idx_c]
    u_out = u_smooth[idx_r, idx_c]
    v_out = v_smooth[idx_r, idx_c]
    dir_out = (np.degrees(np.arctan2(v_out, u_out)) + 360.0) % 360.0

    r_ch = np.clip(np.round((hs_out / 12.0) * 255.0), 0, 255).astype(np.uint8)
    g_ch = np.clip(np.round((tp_out / 25.0) * 255.0), 0, 255).astype(np.uint8)
    calm_mask = hs_out < 0.05
    b_ch = np.where(
        calm_mask,
        255,
        np.clip(np.round(((dir_out % 360.0) / 360.0) * 254.0), 0, 254),
    ).astype(np.uint8)
    a_ch = np.full((out_h, out_w), 255, dtype=np.uint8)

    return np.stack([r_ch, g_ch, b_ch, a_ch], axis=-1)


def compute_coastal_peaks(
    region_cfg: dict[str, Any],
    corridor_series: dict[str, list[dict[str, np.ndarray]]],
    timestamps: list[str],
    step_indices: list[int],
) -> dict[str, Any]:
    """Build coastal-peaks.json summary with datum-calibrated Rob tide anomaly."""
    corridors_out: list[dict[str, Any]] = []
    for corr in region_cfg["corridors"]:
        cid = corr["id"]
        pts = corridor_series.get(cid, [])
        if not pts:
            raise RuntimeError(f"Missing samplePoint data for corridor {cid}")

        hs_mat = np.array([p["hs"][step_indices] for p in pts], dtype=np.float64)
        tp_mat = np.array([p["tp"][step_indices] for p in pts], dtype=np.float64)
        dir_mat = np.array([p["dir"][step_indices] for p in pts], dtype=np.float64)
        sl_all = np.array([p["sea_level"] for p in pts], dtype=np.float64)

        step_max = np.nanmax(hs_mat, axis=0)
        step_mean = np.nanmean(hs_mat, axis=0)
        best_step = int(np.nanargmax(step_max + 1e-4 * step_mean))

        peak_col_hs = hs_mat[:, best_step]
        valid_hs = peak_col_hs[np.isfinite(peak_col_hs)]
        range_min = round(float(np.min(valid_hs)), 2)
        range_max = round(float(np.max(valid_hs)), 2)
        peak_hs = range_max
        hmax = round(1.86 * peak_hs, 2)

        peak_pt_idx = int(np.nanargmax(peak_col_hs))
        peak_tp_val = tp_mat[peak_pt_idx, best_step]
        peak_dir_val = dir_mat[peak_pt_idx, best_step]
        peak_tp = round(float(peak_tp_val), 1) if np.isfinite(peak_tp_val) else 0.0
        peak_dir = round(float(peak_dir_val) % 360.0, 1) if np.isfinite(peak_dir_val) else 0.0
        peak_time_iso = timestamps[best_step]
        bmkg_key = classify_bmkg(peak_hs)

        valid_sl = sl_all[np.isfinite(sl_all)]
        peak_sea_level = round(float(np.max(valid_sl)), 2) if valid_sl.size else 0.0
        mean_sea_level_7d = round(float(np.mean(valid_sl)), 2) if valid_sl.size else 0.0
        tide_anomaly = round(max(0.0, peak_sea_level - mean_sea_level_7d), 2)
        wave_setup = round(0.15 * peak_hs, 2)
        total_surge = round(tide_anomaly + wave_setup, 2)
        rob_risk = classify_rob(total_surge)

        corridors_out.append(
            {
                "id": cid,
                "name": corr["name"],
                "short": corr["short"],
                "shortName": corr["short"],
                "coordinates": corr["coordinates"],
                "segments": corr.get("segments", [corr["coordinates"]]),
                "samplePoint": corr["samplePoints"][peak_pt_idx],
                "samplePoints": corr["samplePoints"],
                "labelAnchor": corr["labelAnchor"],
                "labelOffset": corr["labelOffset"],
                "peakHs": peak_hs,
                "rangeMinHs": range_min,
                "rangeMaxHs": range_max,
                "hmax": hmax,
                "peakTp": peak_tp,
                "peakDirDeg": peak_dir,
                "peakTimeIso": peak_time_iso,
                "peakFrameIndex": best_step,
                "bmkgKey": bmkg_key,
                "bmkgLabel": BMKG_LABELS[bmkg_key],
                "peakSeaLevelM": peak_sea_level,
                "meanSeaLevel7dM": mean_sea_level_7d,
                "tideAnomalyM": tide_anomaly,
                "waveSetupM": wave_setup,
                "totalCoastalSurgeM": total_surge,
                "robRisk": rob_risk,
            }
        )

    top_wave = max(corridors_out, key=lambda c: (c["peakHs"], c["rangeMinHs"]))
    top_rob = max(corridors_out, key=lambda c: c["totalCoastalSurgeM"])
    hs_id = f"{top_wave['peakHs']:.1f}".replace(".", ",")
    hmax_id = f"{top_wave['hmax']:.1f}".replace(".", ",")
    headline_title = f"GELOMBANG {top_wave['bmkgLabel'].upper()} Â· {top_wave['short'].upper()}"
    headline_subtitle = f"Puncak {hs_id} m (Hmax ~{hmax_id} m) Â· {top_wave['name']}"
    headline_text = (
        f"Gelombang puncak {hs_id} m "
        f"(Hmax ~{hmax_id} m, kategori {top_wave['bmkgLabel']}) "
        f"mengarah ke {top_wave['name']} pada {top_wave['peakTimeIso']}."
    )

    return {
        "region": region_cfg["id"],
        "regionName": region_cfg["name"],
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "timezone": region_cfg["timezone"],
        "tzLabel": region_cfg["tzLabel"],
        "headline": {
            "title": headline_title,
            "subtitle": headline_subtitle,
            "summary": headline_text,
            "peakCorridorId": top_wave["id"],
            "peakCorridorName": top_wave["name"],
            "topCorridorId": top_wave["id"],
            "topCorridorName": top_wave["name"],
            "topCorridorShort": top_wave["short"],
            "peakHs": top_wave["peakHs"],
            "hmax": top_wave["hmax"],
            "peakTimeIso": top_wave["peakTimeIso"],
            "peakFrameIndex": top_wave["peakFrameIndex"],
            "bmkgKey": top_wave["bmkgKey"],
            "bmkgLabel": top_wave["bmkgLabel"],
            "topRobCorridorId": top_rob["id"],
            "maxCoastalSurgeM": top_rob["totalCoastalSurgeM"],
            "robRisk": top_rob["robRisk"],
            "text": headline_text,
        },
        "corridors": corridors_out,
    }


def fetch_ww3_chunk_csv(
    session: requests.Session,
    t0_iso: str,
    t1_iso: str,
) -> str:
    query = (
        f"Thgt[({t0_iso}):3:({t1_iso})][(0.0):1:(0.0)][(-72.0):3:(72.0)][(0.0):4:(359.5)],"
        f"Tper[({t0_iso}):3:({t1_iso})][(0.0):1:(0.0)][(-72.0):3:(72.0)][(0.0):4:(359.5)],"
        f"Tdir[({t0_iso}):3:({t1_iso})][(0.0):1:(0.0)][(-72.0):3:(72.0)][(0.0):4:(359.5)]"
    )
    return http_get_text(session, f"{PACIOOS_WW3_URL}?{query}", retries=4, timeout=75)


def ingest_global_open_meteo_fallback(
    session: requests.Session,
    step_indices: list[int],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Fetch global ocean wave grid (3.0 deg lat x 3.75 deg lon) from Open-Meteo Marine when PacIOOS is down."""
    lats = np.linspace(72.0, -72.0, 49)  # row 0 = +72.0 -> row 48 = -72.0 (step 3.0 deg)
    lons = np.arange(-180.0, 180.0, 3.75)  # 96 cols (-180..+176.25 step 3.75 deg)
    ny, nx = len(lats), len(lons)

    land_path = (
        Path(__file__).resolve().parent.parent
        / "apps"
        / "ocean"
        / "public"
        / "data"
        / "geo"
        / "world-land.geojson"
    )
    ocean_candidates: list[tuple[int, int, float, float]] = []
    if land_path.exists():
        try:
            from shapely.geometry import Point, shape
            from shapely.strtree import STRtree

            land_fc = json.loads(land_path.read_text(encoding="utf-8"))
            inland_polys = []
            for feat in land_fc.get("features", []):
                geom = shape(feat["geometry"])
                if geom.area > 12.0:
                    shrunk = geom.buffer(-1.5)
                    if not shrunk.is_empty:
                        inland_polys.append(shrunk)
            tree = STRtree(inland_polys)
            for r, lat in enumerate(lats):
                for c, lon in enumerate(lons):
                    if len(tree.query(Point(float(lon), float(lat)), predicate="within")) == 0:
                        ocean_candidates.append((r, c, float(lon), float(lat)))
        except Exception as exc:
            print(f"[warn] Inland mask optimization skipped ({exc})", file=sys.stderr)

    if not ocean_candidates:
        ocean_candidates = [
            (r, c, float(lon), float(lat))
            for r, lat in enumerate(lats)
            for c, lon in enumerate(lons)
        ]

    print(
        f"[global] Fallback Open-Meteo global grid: querying {len(ocean_candidates)} "
        f"ocean/coastal cells ({math.ceil(len(ocean_candidates) / BATCH_SIZE)} batches)...",
        flush=True,
    )
    coords = [(lon, lat) for _, _, lon, lat in ocean_candidates]
    responses = fetch_open_meteo_points(session, coords, sleep_s=0.35)
    if len(responses) != len(ocean_candidates):
        raise RuntimeError(
            f"Expected {len(ocean_candidates)} Open-Meteo records, got {len(responses)}"
        )

    hs_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    tp_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    dir_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    ocean_mask = np.zeros((ny, nx), dtype=bool)

    for (r, c, _, _), rec in zip(ocean_candidates, responses):
        hourly = rec.get("hourly", {})
        hs_raw = hourly.get("wave_height", [])
        if len(hs_raw) < (FRAME_COUNT - 1) * STEP_HOURS + 1:
            continue
        hs_arr = np.array(
            [np.nan if v is None else float(v) for v in hs_raw], dtype=np.float64
        )[step_indices]
        if np.isfinite(hs_arr).any():
            ocean_mask[r, c] = True
            hs_grid[:, r, c] = hs_arr
            tp_grid[:, r, c] = np.array(
                [np.nan if v is None else float(v) for v in hourly.get("wave_period", [])],
                dtype=np.float64,
            )[step_indices]
            dir_grid[:, r, c] = np.array(
                [np.nan if v is None else float(v) for v in hourly.get("wave_direction", [])],
                dtype=np.float64,
            )[step_indices]

    hs_grid = fill_temporal_gaps(hs_grid, ocean_mask)
    tp_grid = fill_temporal_gaps(tp_grid, ocean_mask)
    dir_grid = fill_temporal_dir_gaps(dir_grid, ocean_mask)
    return hs_grid, tp_grid, dir_grid, ocean_mask


def ingest_global_ww3_erddap(
    session: requests.Session,
    region_cfg: dict[str, Any],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[str], dict[str, list[dict[str, np.ndarray]]]]:
    """Fetch 7-day global grid from PacIOOS NOAA WAVEWATCH III ERDDAP (with Open-Meteo fallback) + corridors."""
    corridor_coords: list[tuple[float, float]] = []
    corridor_slices: dict[str, slice] = {}
    cursor = 0
    for corr in region_cfg["corridors"]:
        pts = [(float(lon), float(lat)) for lon, lat in corr["samplePoints"]]
        corridor_coords.extend(pts)
        corridor_slices[corr["id"]] = slice(cursor, cursor + len(pts))
        cursor += len(pts)

    print(
        f"[global] Fetching {len(corridor_coords)} corridor points from Open-Meteo Marine...",
        flush=True,
    )
    om_responses = fetch_open_meteo_points(session, corridor_coords)
    if len(om_responses) != len(corridor_coords):
        raise RuntimeError(
            f"Expected {len(corridor_coords)} Open-Meteo records for global, got {len(om_responses)}"
        )

    raw_times = om_responses[0].get("hourly", {}).get("time", [])
    if len(raw_times) < (FRAME_COUNT - 1) * STEP_HOURS + 1:
        raise RuntimeError(f"Insufficient hourly timestamps for global: {len(raw_times)}")
    step_indices = list(range(0, FRAME_COUNT * STEP_HOURS, STEP_HOURS))
    timestamps = [to_utc_iso(raw_times[i]) for i in step_indices]
    target_dts = [
        dt.datetime.strptime(ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
        for ts in timestamps
    ]
    time_to_step = {ts: idx for idx, ts in enumerate(timestamps)}
    corridor_series = parse_corridor_series(region_cfg, om_responses, corridor_slices)

    # Probe latest available timestamp in PacIOOS ww3_global (quick 2-attempt check, fallback to Open-Meteo if down)
    try:
        last_csv = http_get_text(
            session,
            f"{PACIOOS_WW3_URL}?Thgt[(last)][(0.0)][(0.0)][(0.0)]",
            retries=2,
            timeout=20,
        )
        last_lines = [ln.strip() for ln in last_csv.splitlines() if ln.strip()]
        if len(last_lines) < 3:
            raise RuntimeError("Empty probe response from PacIOOS ww3_global")
        ww3_last_iso = last_lines[-1].split(",")[0].strip()
        ww3_last_dt = dt.datetime.strptime(ww3_last_iso, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=dt.timezone.utc
        )
        print(
            f"[global] PacIOOS ww3_global latest={ww3_last_iso}, target range={timestamps[0]}..{timestamps[-1]}",
            flush=True,
        )

        ny = 97  # -72..72 step 1.5 deg
        nx = 180  # -180..178 step 2.0 deg
        hs_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
        tp_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
        dir_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)

        def ingest_chunk(step_start: int, step_end_incl: int) -> None:
            dt0 = target_dts[step_start]
            if dt0 > ww3_last_dt:
                return
            max_dt1 = target_dts[step_end_incl]
            if max_dt1 > ww3_last_dt:
                hours_diff = int((ww3_last_dt - dt0).total_seconds() // 3600)
                aligned_hours = (hours_diff // STEP_HOURS) * STEP_HOURS
                if aligned_hours < 0:
                    return
                dt1 = dt0 + dt.timedelta(hours=aligned_hours)
            else:
                dt1 = max_dt1

            t0_iso = dt0.strftime("%Y-%m-%dT%H:%M:%SZ")
            t1_iso = dt1.strftime("%Y-%m-%dT%H:%M:%SZ")
            csv_text = fetch_ww3_chunk_csv(session, t0_iso, t1_iso)
            lines = csv_text.splitlines()
            parsed_rows = 0
            for line in lines[2:]:
                if not line:
                    continue
                parts = line.split(",")
                if len(parts) < 7:
                    continue
                t_idx = time_to_step.get(parts[0])
                if t_idx is None:
                    continue
                try:
                    lat_val = float(parts[2])
                    lon_val = float(parts[3])
                except ValueError:
                    continue
                r = int(round((72.0 - lat_val) / 1.5))
                if r < 0 or r >= ny:
                    continue
                lon_rolled = ((lon_val + 180.0) % 360.0) - 180.0
                c = int(round((lon_rolled + 180.0) / 2.0)) % nx

                hs_s, tp_s, dir_s = parts[4], parts[5], parts[6]
                if hs_s != "NaN" and hs_s != "":
                    val_hs = float(hs_s)
                    if math.isfinite(val_hs):
                        hs_grid[t_idx, r, c] = val_hs
                if tp_s != "NaN" and tp_s != "":
                    val_tp = float(tp_s)
                    if math.isfinite(val_tp):
                        tp_grid[t_idx, r, c] = val_tp
                if dir_s != "NaN" and dir_s != "":
                    val_dir = float(dir_s)
                    if math.isfinite(val_dir):
                        dir_grid[t_idx, r, c] = val_dir
                parsed_rows += 1
            print(f"  [global] ww3_global {t0_iso}..{t1_iso}: {parsed_rows} rows", flush=True)

        for s0 in range(0, FRAME_COUNT, WW3_CHUNK_STEPS):
            s1 = min(FRAME_COUNT - 1, s0 + WW3_CHUNK_STEPS - 1)
            try:
                ingest_chunk(s0, s1)
            except Exception as exc:
                print(
                    f"[warn] Global chunk {s0}..{s1} failed ({exc}), splitting into 4-step subchunks",
                    file=sys.stderr,
                )
                mid = s0 + (s1 - s0) // 2
                ingest_chunk(s0, mid)
                if mid + 1 <= s1:
                    ingest_chunk(mid + 1, s1)

        ocean_mask = np.isfinite(hs_grid).any(axis=0)
        if not ocean_mask.any():
            raise RuntimeError("PacIOOS ww3_global returned zero finite ocean cells")

        hs_grid = fill_temporal_gaps(hs_grid, ocean_mask)
        tp_grid = fill_temporal_gaps(tp_grid, ocean_mask)
        dir_grid = fill_temporal_dir_gaps(dir_grid, ocean_mask)
        return hs_grid, tp_grid, dir_grid, ocean_mask, timestamps, corridor_series
    except Exception as exc:
        print(
            f"[warn] PacIOOS ww3_global ERDDAP unavailable ({exc}); switching to Open-Meteo global grid fallback.",
            file=sys.stderr,
            flush=True,
        )
        hs_grid, tp_grid, dir_grid, ocean_mask = ingest_global_open_meteo_fallback(
            session, step_indices
        )
        return hs_grid, tp_grid, dir_grid, ocean_mask, timestamps, corridor_series


def ingest_region_open_meteo(
    session: requests.Session,
    region_cfg: dict[str, Any],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[str], dict[str, list[dict[str, np.ndarray]]]]:
    """Fetch 7-day grid + corridor sample points from Open-Meteo Marine."""
    lon_min, lat_min, lon_max, lat_max = region_cfg["bbox"]
    nx, ny = region_cfg["grid"]
    lons = np.linspace(lon_min, lon_max, nx)
    lats = np.linspace(lat_max, lat_min, ny)  # row 0 = latMax (North) -> row ny-1 = latMin (South)

    grid_coords: list[tuple[float, float]] = [
        (float(lon), float(lat)) for lat in lats for lon in lons
    ]

    corridor_coords: list[tuple[float, float]] = []
    corridor_slices: dict[str, slice] = {}
    cursor = len(grid_coords)
    for corr in region_cfg["corridors"]:
        pts = [(float(lon), float(lat)) for lon, lat in corr["samplePoints"]]
        corridor_coords.extend(pts)
        corridor_slices[corr["id"]] = slice(cursor, cursor + len(pts))
        cursor += len(pts)

    all_coords = grid_coords + corridor_coords
    print(
        f"[{region_cfg['id']}] Fetching {len(grid_coords)} grid + {len(corridor_coords)} corridor points "
        f"({math.ceil(len(all_coords) / BATCH_SIZE)} batches)..."
    )
    responses = fetch_open_meteo_points(session, all_coords)
    if len(responses) != len(all_coords):
        raise RuntimeError(
            f"Expected {len(all_coords)} Open-Meteo records, got {len(responses)}"
        )

    raw_times = responses[0].get("hourly", {}).get("time", [])
    if len(raw_times) < (FRAME_COUNT - 1) * STEP_HOURS + 1:
        raise RuntimeError(f"Insufficient hourly timestamps: {len(raw_times)}")
    step_indices = list(range(0, FRAME_COUNT * STEP_HOURS, STEP_HOURS))
    timestamps = [to_utc_iso(raw_times[i]) for i in step_indices]

    hs_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    tp_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    dir_grid = np.full((FRAME_COUNT, ny, nx), np.nan, dtype=np.float64)
    ocean_mask = np.zeros((ny, nx), dtype=bool)

    for idx in range(len(grid_coords)):
        r = idx // nx
        c = idx % nx
        hourly = responses[idx].get("hourly", {})
        hs_raw = hourly.get("wave_height", [])
        tp_raw = hourly.get("wave_period", [])
        dir_raw = hourly.get("wave_direction", [])
        hs_arr = np.array(
            [np.nan if v is None else float(v) for v in hs_raw], dtype=np.float64
        )[step_indices]
        if np.isfinite(hs_arr).any():
            ocean_mask[r, c] = True
            hs_grid[:, r, c] = hs_arr
            tp_grid[:, r, c] = np.array(
                [np.nan if v is None else float(v) for v in tp_raw], dtype=np.float64
            )[step_indices]
            dir_grid[:, r, c] = np.array(
                [np.nan if v is None else float(v) for v in dir_raw], dtype=np.float64
            )[step_indices]

    hs_grid = fill_temporal_gaps(hs_grid, ocean_mask)
    tp_grid = fill_temporal_gaps(tp_grid, ocean_mask)
    dir_grid = fill_temporal_dir_gaps(dir_grid, ocean_mask)

    corridor_series = parse_corridor_series(region_cfg, responses, corridor_slices)
    return hs_grid, tp_grid, dir_grid, ocean_mask, timestamps, corridor_series


def find_latest_gfs_cycle(session: requests.Session) -> tuple[str, str]:
    """Locate the most recent NOAA GFS-Wave 0.25 deg forecast cycle on AWS S3."""
    now = dt.datetime.now(dt.timezone.utc)
    for hours_back in range(0, 30, 6):
        candidate = now - dt.timedelta(hours=hours_back)
        cycle_hour = (candidate.hour // 6) * 6
        ymd = candidate.strftime("%Y%m%d")
        hh = f"{cycle_hour:02d}"
        probe_url = (
            f"{GFS_S3_BASE}/gfs.{ymd}/{hh}/wave/gridded/"
            f"gfswave.t{hh}z.global.0p25.f000.grib2"
        )
        head = session.head(probe_url, timeout=15)
        if head.status_code == 200:
            return ymd, hh
    raise RuntimeError("No recent NOAA GFS-Wave cycle found on AWS S3")


def ingest_region_gfs_s3(
    session: requests.Session,
    region_cfg: dict[str, Any],
    ymd: str,
    hh: str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[str], dict[str, list[dict[str, np.ndarray]]]]:
    """Download NOAA GFS-Wave 0.25 deg GRIB2 steps f000..f165 from AWS S3 using xarray + cfgrib."""
    try:
        import xarray as xr  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "xarray and cfgrib are required for --source gfs-s3"
        ) from exc

    lon_min, lat_min, lon_max, lat_max = region_cfg["bbox"]
    base_dt = dt.datetime.strptime(f"{ymd}{hh}", "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)
    timestamps: list[str] = []
    hs_list: list[np.ndarray] = []
    tp_list: list[np.ndarray] = []
    dir_list: list[np.ndarray] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        for step in range(FRAME_COUNT):
            fhr = step * STEP_HOURS
            url = (
                f"{GFS_S3_BASE}/gfs.{ymd}/{hh}/wave/gridded/"
                f"gfswave.t{hh}z.global.0p25.f{fhr:03d}.grib2"
            )
            grib_path = Path(tmpdir) / f"gfswave.f{fhr:03d}.grib2"
            with session.get(url, stream=True, timeout=60) as resp:
                resp.raise_for_status()
                with grib_path.open("wb") as fh:
                    for chunk in resp.iter_content(chunk_size=1024 * 256):
                        fh.write(chunk)

            ds = xr.open_dataset(
                grib_path,
                engine="cfgrib",
                backend_kwargs={"indexpath": ""},
            )
            lon_vals = ds["longitude"].values
            if lon_vals.max() > 180.0:
                ds = ds.assign_coords(longitude=((ds["longitude"] + 180.0) % 360.0) - 180.0)
                ds = ds.sortby("longitude")
            if ds["latitude"].values[0] < ds["latitude"].values[-1]:
                ds = ds.sortby("latitude", ascending=False)

            sub = ds.sel(
                latitude=slice(lat_max, lat_min),
                longitude=slice(lon_min, lon_max),
            )
            swh_var = "swh" if "swh" in sub else "HTSGW"
            tp_var = "perpw" if "perpw" in sub else "PERPW"
            dir_var = "dirpw" if "dirpw" in sub else "DIRPW"

            hs_list.append(sub[swh_var].values.astype(np.float64))
            tp_list.append(sub[tp_var].values.astype(np.float64))
            dir_list.append(sub[dir_var].values.astype(np.float64))
            timestamps.append((base_dt + dt.timedelta(hours=fhr)).strftime("%Y-%m-%dT%H:%M:%SZ"))
            ds.close()
            grib_path.unlink(missing_ok=True)

    hs_grid = np.stack(hs_list, axis=0)
    tp_grid = np.stack(tp_list, axis=0)
    dir_grid = np.stack(dir_list, axis=0)
    ocean_mask = np.isfinite(hs_grid).any(axis=0)
    hs_grid = fill_temporal_gaps(hs_grid, ocean_mask)
    tp_grid = fill_temporal_gaps(tp_grid, ocean_mask)
    dir_grid = fill_temporal_dir_gaps(dir_grid, ocean_mask)

    corridor_coords: list[tuple[float, float]] = []
    corridor_slices: dict[str, slice] = {}
    cursor = 0
    for corr in region_cfg["corridors"]:
        pts = [(float(lon), float(lat)) for lon, lat in corr["samplePoints"]]
        corridor_coords.extend(pts)
        corridor_slices[corr["id"]] = slice(cursor, cursor + len(pts))
        cursor += len(pts)

    responses = fetch_open_meteo_points(session, corridor_coords)
    corridor_series = parse_corridor_series(region_cfg, responses, corridor_slices)
    return hs_grid, tp_grid, dir_grid, ocean_mask, timestamps, corridor_series


def ingest_region_cmems(
    session: requests.Session,
    region_cfg: dict[str, Any],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[str], dict[str, list[dict[str, np.ndarray]]]]:
    """Fetch Copernicus Marine 1/12 deg GLOBAL_ANALYSISFORECAST_WAV_001_027 when credentials exist."""
    user = os.environ.get("COPERNICUSMARINE_SERVICE_USERNAME")
    password = os.environ.get("COPERNICUSMARINE_SERVICE_PASSWORD")
    if not user or not password:
        raise RuntimeError(
            "CMEMS credentials missing (set COPERNICUSMARINE_SERVICE_USERNAME and "
            "COPERNICUSMARINE_SERVICE_PASSWORD, or use --source open-meteo / gfs-s3)."
        )
    try:
        import copernicusmarine  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "copernicusmarine package is not installed; install it to use --source cmems."
        ) from exc

    lon_min, lat_min, lon_max, lat_max = region_cfg["bbox"]
    start_dt = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    end_dt = start_dt + dt.timedelta(hours=(FRAME_COUNT - 1) * STEP_HOURS)

    ds = copernicusmarine.open_dataset(
        dataset_id="cmems_mod_glo_wav_anfc_0.083deg_PT3H-i",
        variables=["VHM0", "VTPK", "VMDR"],
        minimum_longitude=lon_min,
        maximum_longitude=lon_max,
        minimum_latitude=lat_min,
        maximum_latitude=lat_max,
        start_datetime=start_dt.isoformat(),
        end_datetime=end_dt.isoformat(),
        username=user,
        password=password,
    )
    if ds["latitude"].values[0] < ds["latitude"].values[-1]:
        ds = ds.sortby("latitude", ascending=False)

    times = ds["time"].values[:FRAME_COUNT]
    timestamps = [np.datetime_as_string(t, unit="s") + "Z" for t in times]
    hs_grid = ds["VHM0"].values[:FRAME_COUNT].astype(np.float64)
    tp_grid = ds["VTPK"].values[:FRAME_COUNT].astype(np.float64)
    dir_grid = ds["VMDR"].values[:FRAME_COUNT].astype(np.float64)
    ds.close()

    ocean_mask = np.isfinite(hs_grid).any(axis=0)
    hs_grid = fill_temporal_gaps(hs_grid, ocean_mask)
    tp_grid = fill_temporal_gaps(tp_grid, ocean_mask)
    dir_grid = fill_temporal_dir_gaps(dir_grid, ocean_mask)

    corridor_coords: list[tuple[float, float]] = []
    corridor_slices: dict[str, slice] = {}
    cursor = 0
    for corr in region_cfg["corridors"]:
        pts = [(float(lon), float(lat)) for lon, lat in corr["samplePoints"]]
        corridor_coords.extend(pts)
        corridor_slices[corr["id"]] = slice(cursor, cursor + len(pts))
        cursor += len(pts)

    responses = fetch_open_meteo_points(session, corridor_coords)
    corridor_series = parse_corridor_series(region_cfg, responses, corridor_slices)
    return hs_grid, tp_grid, dir_grid, ocean_mask, timestamps, corridor_series


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Ingest ocean wave textures & coastal peaks")
    parser.add_argument(
        "--source",
        choices=["open-meteo", "gfs-s3", "cmems"],
        default="open-meteo",
        help="Wave data source backend",
    )
    parser.add_argument(
        "--corridors",
        type=Path,
        default=repo_root / "scripts" / "ocean_corridors.json",
        help="Path to ocean_corridors.json",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=repo_root / "apps" / "ocean" / "public" / "data" / "waves",
        help="Output directory for waves data",
    )
    parser.add_argument(
        "--region",
        default="all",
        help="Region ID(s) comma-separated to ingest or 'all'",
    )
    args = parser.parse_args()

    corridors_cfg = json.loads(args.corridors.read_text(encoding="utf-8"))
    wave_regions: dict[str, dict[str, Any]] = corridors_cfg["waveRegions"]
    selected_ids = (
        list(wave_regions.keys())
        if args.region == "all"
        else [r.strip() for r in args.region.split(",") if r.strip()]
    )
    for rid in selected_ids:
        if rid not in wave_regions:
            raise ValueError(f"Unknown region '{rid}'. Available: {list(wave_regions.keys())}")

    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})

    gfs_cycle: tuple[str, str] | None = None
    if args.source == "gfs-s3":
        gfs_cycle = find_latest_gfs_cycle(session)
        print(f"[gfs-s3] Using cycle {gfs_cycle[0]} {gfs_cycle[1]}Z")

    now_utc = dt.datetime.now(dt.timezone.utc)
    run_id = (
        f"{gfs_cycle[0]}T{gfs_cycle[1]}Z"
        if gfs_cycle
        else now_utc.strftime("%Y%m%dT%HZ")
    )

    attribution_map = {
        "open-meteo": "Data: NOAA WAVEWATCH III / Open-Meteo Marine",
        "gfs-s3": "Data: NOAA GFS-Wave / WAVEWATCH III",
        "cmems": "Data: EU Copernicus Marine Service (CMEMS 1/12Â°)",
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    manifest_regions: dict[str, Any] = {}
    step_indices = list(range(0, FRAME_COUNT * STEP_HOURS, STEP_HOURS))

    for rid in selected_ids:
        rcfg = wave_regions[rid]
        if args.source == "open-meteo":
            if rid == "global":
                hs_g, tp_g, dir_g, mask_g, timestamps, corr_series = ingest_global_ww3_erddap(
                    session, rcfg
                )
            else:
                hs_g, tp_g, dir_g, mask_g, timestamps, corr_series = ingest_region_open_meteo(
                    session, rcfg
                )
        elif args.source == "gfs-s3":
            assert gfs_cycle is not None
            hs_g, tp_g, dir_g, mask_g, timestamps, corr_series = ingest_region_gfs_s3(
                session, rcfg, gfs_cycle[0], gfs_cycle[1]
            )
        else:
            hs_g, tp_g, dir_g, mask_g, timestamps, corr_series = ingest_region_cmems(
                session, rcfg
            )

        out_w, out_h = rcfg["outSize"]
        frames_dir = args.out_dir / rid / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        wrap_lon = rid == "global"
        max_hs_grid = float(np.nanmax(np.where(mask_g[None, :, :], hs_g, 0.0)))
        for step in range(FRAME_COUNT):
            rgba = upsample_and_encode_frame(
                hs_g[step], tp_g[step], dir_g[step], mask_g, out_w, out_h, wrap_lon=wrap_lon
            )
            frame_path = frames_dir / f"f{step:02d}.png"
            Image.fromarray(rgba, mode="RGBA").save(frame_path, optimize=True)

        peaks = compute_coastal_peaks(rcfg, corr_series, timestamps, step_indices)
        peaks_path = args.out_dir / rid / "coastal-peaks.json"
        peaks_path.write_text(
            json.dumps(peaks, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        manifest_regions[rid] = {
            "key": rid,
            "id": rid,
            "name": rcfg["name"],
            "bbox": rcfg["bbox"],
            "center": rcfg["center"],
            "zoom": rcfg["zoom"],
            "width": out_w,
            "height": out_h,
            "outSize": rcfg["outSize"],
            "timezone": rcfg["timezone"],
            "tzLabel": rcfg["tzLabel"],
            "frameCount": FRAME_COUNT,
            "stepHours": STEP_HOURS,
            "indexPad": 2,
            "timestamps": timestamps,
            "framePathTemplate": f"/data/waves/{rid}/frames/f{{index}}.png",
            "coastalPeaksUrl": f"/data/waves/{rid}/coastal-peaks.json",
            "maxHs": round(max_hs_grid, 2),
            "oceanCells": int(mask_g.sum()),
            "totalGridCells": int(mask_g.size),
        }
        print(
            f"[{rid}] Wrote {FRAME_COUNT} frames ({out_w}x{out_h}), maxHs={max_hs_grid:.2f}m, "
            f"topCorridor={peaks['headline']['topCorridorShort']} ({peaks['headline']['peakHs']}m), "
            f"topRob={peaks['headline']['topRobCorridorId']} ({peaks['headline']['maxCoastalSurgeM']}m {peaks['headline']['robRisk']})"
        )

    manifest_path = args.out_dir / "manifest.json"
    existing_regions: dict[str, Any] = {}
    if manifest_path.exists():
        try:
            existing_regions = json.loads(manifest_path.read_text(encoding="utf-8")).get("regions", {})
        except Exception:
            existing_regions = {}
    existing_regions.update(manifest_regions)

    # Recover any already-ingested region on disk (e.g. 'global' from an earlier split run)
    fallback_timestamps = next(
        (v.get("timestamps") for v in existing_regions.values() if isinstance(v, dict) and v.get("timestamps")),
        None,
    )
    for rid, rcfg in wave_regions.items():
        if rid in existing_regions:
            continue
        r_frames = args.out_dir / rid / "frames"
        r_peaks = args.out_dir / rid / "coastal-peaks.json"
        if r_peaks.exists() and (r_frames / f"f{FRAME_COUNT - 1:02d}.png").exists() and fallback_timestamps:
            with Image.open(r_frames / "f00.png") as im:
                w_px, h_px = im.size
            max_hs_val = 0.0
            for fpath in r_frames.glob("f*.png"):
                with Image.open(fpath) as im:
                    arr_r = np.asarray(im)[..., 0]
                    max_hs_val = max(max_hs_val, float(arr_r.max()) / 255.0 * 12.0)
            existing_regions[rid] = {
                "key": rid,
                "id": rid,
                "name": rcfg["name"],
                "bbox": rcfg["bbox"],
                "center": rcfg["center"],
                "zoom": rcfg["zoom"],
                "width": w_px,
                "height": h_px,
                "outSize": rcfg["outSize"],
                "timezone": rcfg["timezone"],
                "tzLabel": rcfg["tzLabel"],
                "frameCount": FRAME_COUNT,
                "stepHours": STEP_HOURS,
                "indexPad": 2,
                "timestamps": fallback_timestamps,
                "framePathTemplate": f"/data/waves/{rid}/frames/f{{index}}.png",
                "coastalPeaksUrl": f"/data/waves/{rid}/coastal-peaks.json",
                "maxHs": round(max_hs_val, 2),
                "oceanCells": int(rcfg.get("grid", [0, 0])[0] * rcfg.get("grid", [0, 0])[1]),
                "totalGridCells": int(rcfg.get("grid", [0, 0])[0] * rcfg.get("grid", [0, 0])[1]),
            }

    ordered_regions = {
        k: existing_regions[k]
        for k in wave_regions
        if k in existing_regions
    }
    for k, v in existing_regions.items():
        if k not in ordered_regions:
            ordered_regions[k] = v

    manifest = {
        "version": 1,
        "generatedAt": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "staleAfter": (now_utc + dt.timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "runId": run_id,
        "source": args.source,
        "attribution": attribution_map[args.source],
        "hsMax": 12.0,
        "tpMax": 25.0,
        "defaultRegion": "indonesia",
        "globalRegion": "global",
        "encoding": {
            "r": {"var": "hs", "unit": "m", "min": 0.0, "max": 12.0},
            "g": {"var": "tp", "unit": "s", "min": 0.0, "max": 25.0},
            "b": {"var": "dir", "unit": "deg", "min": 0.0, "max": 360.0, "calmValue": 255},
            "a": {"var": "oceanMask", "ocean": 255, "land": 0},
        },
        "regions": ordered_regions,
    }
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Wrote manifest: {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
