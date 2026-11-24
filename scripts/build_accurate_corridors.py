#!/usr/bin/env python3
"""Rebuild ALL 24 coastal corridor geometries (9 Indonesia, 10 Global, 5 US West Coast)
strictly from Natural Earth coastline polygons (world-land.geojson + 10m global land).

Each corridor's LineString/MultiLineString is extracted from:
    land_union.buffer(offshore_deg).boundary âˆ© ocean_sector_polygon
minus land_union.buffer(clearance_deg), ensuring:
  - 0.0% land intersection (strictly offshore in ocean water)
  - Natural coastal curvature (>= 15 vertices per corridor)
  - Consistent orientation and seaward labelAnchor placement
"""

from __future__ import annotations

import json
import math
import tempfile
from pathlib import Path
from typing import Any

import requests
from shapely.geometry import LineString, MultiLineString, Point, Polygon, shape
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parents[1]
WORLD_LAND_PATH = ROOT / "public" / "data" / "geo" / "world-land.geojson"
CORRIDORS_JSON_PATH = ROOT / "scripts" / "ocean_corridors.json"
WAVES_DIR = ROOT / "public" / "data" / "waves"

NE_10M_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_land.geojson"
)


def load_10m_geoms() -> list[Any]:
    cache_path = Path(tempfile.gettempdir()) / "ocean_ne_cache" / "ne_10m_land.geojson"
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    if not cache_path.exists() or cache_path.stat().st_size < 1_000_000:
        print(f"[download] Fetching Natural Earth 10m land -> {cache_path}")
        resp = requests.get(
            NE_10M_URL,
            headers={"User-Agent": "transbulent-ocean-corridors/2.0"},
            timeout=120,
        )
        resp.raise_for_status()
        cache_path.write_bytes(resp.content)
    raw = json.loads(cache_path.read_text(encoding="utf-8"))
    out = []
    for ft in raw.get("features", []):
        g = ft.get("geometry")
        if g:
            geom = shape(g)
            if not geom.is_valid:
                geom = geom.buffer(0)
            out.append(geom)
    return out


def load_world_land_geoms() -> list[Any]:
    raw = json.loads(WORLD_LAND_PATH.read_text(encoding="utf-8"))
    out = []
    for ft in raw.get("features", []):
        g = ft.get("geometry")
        if g:
            geom = shape(g)
            if not geom.is_valid:
                geom = geom.buffer(0)
            out.append(geom)
    return out


def extract_lines(geom: Any) -> list[LineString]:
    if geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom] if len(geom.coords) >= 2 else []
    if isinstance(geom, MultiLineString):
        lines = []
        for g in geom.geoms:
            if len(g.coords) >= 2:
                lines.append(g)
        return lines
    if hasattr(geom, "geoms"):
        lines: list[LineString] = []
        for sub in geom.geoms:
            lines.extend(extract_lines(sub))
        return lines
    return []


def round_coords(coords: Any, decimals: int = 4) -> list[list[float]]:
    out: list[list[float]] = []
    for x, y in coords:
        rx = round(float(x), decimals)
        ry = round(float(y), decimals)
        if not out or (abs(out[-1][0] - rx) > 1e-6 or abs(out[-1][1] - ry) > 1e-6):
            out.append([rx, ry])
    return out


def extract_corridor_contour(
    land_geoms: list[Any],
    sector_coords: list[tuple[float, float]] | list[list[tuple[float, float]]],
    offshore_deg: float,
    simplify_tol: float,
    min_seg_len_deg: float,
    min_clearance_deg: float,
) -> tuple[list[list[list[float]]], Any, Any]:
    """Build strictly-offshore coastal segments inside selector polygon(s)."""
    if sector_coords and isinstance(sector_coords[0][0], (list, tuple)):
        sectors = unary_union([Polygon(poly) for poly in sector_coords])  # type: ignore[arg-type]
    else:
        sectors = Polygon(sector_coords)  # type: ignore[arg-type]

    if not sectors.is_valid:
        sectors = sectors.buffer(0)

    search_box = sectors.buffer(offshore_deg * 2.5 + 0.5)
    relevant = []
    for g in land_geoms:
        if g.intersects(search_box):
            clipped = g.intersection(search_box)
            if not clipped.is_empty:
                relevant.append(clipped)
    if not relevant:
        raise ValueError("No land geometry found near selector polygon!")

    land_union = unary_union(relevant)
    if not land_union.is_valid:
        land_union = land_union.buffer(0)

    # Generate clean offshore rim and carve out any narrow-strait bridge close to land
    offshore_zone = land_union.buffer(offshore_deg, resolution=12)
    raw_boundary = offshore_zone.boundary.intersection(sectors)
    clearance_zone = land_union.buffer(min_clearance_deg, resolution=8)
    safe_boundary = raw_boundary.difference(clearance_zone)

    lines = extract_lines(safe_boundary)
    if not lines:
        raise ValueError("No coastal boundary lines extracted inside sector!")

    merged = linemerge(lines)
    merged_lines = extract_lines(merged)
    kept: list[LineString] = []
    for line in merged_lines:
        if line.length < min_seg_len_deg:
            continue
        simp = line.simplify(simplify_tol, preserve_topology=True)
        if not simp.is_empty and simp.length >= min_seg_len_deg:
            # Verify simplification never cuts into land
            if land_union.intersects(simp):
                # Keep higher fidelity if simplified touches land
                simp2 = line.simplify(simplify_tol * 0.25, preserve_topology=True)
                if land_union.intersects(simp2):
                    simp = line
                else:
                    simp = simp2
            if not land_union.intersects(simp) and len(simp.coords) >= 3:
                kept.append(simp)

    if not kept:
        # Relax min_seg_len_deg if small islands
        for line in sorted(merged_lines, key=lambda l: l.length, reverse=True)[:4]:
            simp = line.simplify(simplify_tol * 0.4, preserve_topology=True)
            if not simp.is_empty and not land_union.intersects(simp) and len(simp.coords) >= 3:
                kept.append(simp)

    if not kept:
        raise ValueError("All extracted segments intersected land or were empty!")

    if len(kept) > 4:
        kept = sorted(kept, key=lambda l: l.length, reverse=True)[:4]

    segments = [round_coords(seg.coords, 4) for seg in kept]
    result_geom = MultiLineString(kept) if len(kept) > 1 else kept[0]
    return segments, result_geom, land_union


def compute_seaward_anchor(
    segments: list[list[list[float]]],
    land_union: Any,
    offset_push: float = 0.08,
) -> list[float]:
    longest = max(segments, key=lambda s: LineString(s).length)
    mid = longest[len(longest) // 2]
    pt = Point(mid[0], mid[1])
    # Push slightly seaward away from nearest land point if possible
    nearest_land = land_union.boundary
    # Sample a small circle around mid and pick point farthest from land
    best_lon, best_lat = mid[0], mid[1]
    best_dist = pt.distance(nearest_land)
    for deg in range(0, 360, 30):
        rad = math.radians(deg)
        cand_x = mid[0] + math.cos(rad) * offset_push
        cand_y = mid[1] + math.sin(rad) * offset_push
        cand = Point(cand_x, cand_y)
        if land_union.intersects(cand):
            continue
        d = cand.distance(nearest_land)
        if d > best_dist:
            best_dist = d
            best_lon, best_lat = cand_x, cand_y
    return [round(best_lon, 3), round(best_lat, 3)]


# Sector definitions carefully isolating ONLY the seaward coastline of each corridor.
# Indonesia uses high-res world-land.geojson (Natural Earth 10m polygons for all ID islands).
INDONESIA_SPECS: dict[str, dict[str, Any]] = {
    "barat-aceh-nias": {
        # Ocean-facing West Aceh -> Meulaboh -> Tapaktuan -> Singkil, plus West Nias & Simeulue
        "sectors": [
            # Mainland West Aceh -> Singkil (excludes Malacca Strait north/east coast)
            [
                (94.8, 5.75),
                (95.4, 5.55),
                (95.85, 4.45),
                (96.95, 3.35),
                (97.75, 2.35),
                (98.05, 1.85),
                (97.3, 1.85),
                (94.8, 4.9),
                (94.8, 5.75),
            ],
            # Western ocean rim of Nias
            [
                (96.9, 1.65),
                (97.52, 1.5),
                (97.8, 0.5),
                (97.0, 0.5),
                (96.9, 1.65),
            ],
        ],
        "offshore": 0.055,
        "clearance": 0.012,
        "simplify": 0.014,
        "min_len": 0.55,
        "offset": [118, 14],
    },
    "barat-sumatra-mentawai": {
        # Western Indian Ocean coast of Sumatra (Airbangis -> Padang -> Bengkulu -> Krui)
        # + outer Mentawai ocean rim, excluding eastern Lampung/Java Sea side
        "sectors": [
            # Outer West Sumatra mainland + Mentawai Indian Ocean side
            [
                (97.9, -0.5),
                (99.55, 0.35),
                (100.3, -0.9),
                (100.95, -2.5),
                (102.35, -3.9),
                (104.05, -5.5),
                (104.35, -6.05),
                (102.5, -6.2),
                (98.2, -2.8),
                (97.8, -0.8),
                (97.9, -0.5),
            ]
        ],
        "offshore": 0.055,
        "clearance": 0.012,
        "simplify": 0.014,
        "min_len": 0.75,
        "offset": [-116, 18],
    },
    "selat-sunda-banten": {
        # True outer Ujung Kulon peninsula -> South Banten -> Pelabuhan Ratu -> Cidaun coast
        "sectors": [
            [
                (105.05, -6.58),
                (105.45, -6.68),
                (106.05, -6.88),
                (106.6, -7.02),
                (107.28, -7.45),
                (107.28, -7.95),
                (105.5, -7.55),
                (104.95, -7.05),
                (105.05, -6.58),
            ]
        ],
        "offshore": 0.05,
        "clearance": 0.012,
        "simplify": 0.01,
        "min_len": 0.4,
        "offset": [-108, 34],
    },
    "selatan-jateng-diy": {
        # South Java: Pangandaran -> Cilacap -> Kebumen -> Parangtritis -> Gunungkidul
        "sectors": [
            [
                (108.3, -7.7),
                (109.2, -7.7),
                (110.1, -7.92),
                (110.9, -8.12),
                (110.9, -8.7),
                (108.3, -8.3),
                (108.3, -7.7),
            ]
        ],
        "offshore": 0.05,
        "clearance": 0.012,
        "simplify": 0.01,
        "min_len": 0.5,
        "offset": [-72, 42],
    },
    "selatan-jatim-pacitan": {
        # South East Java: Pacitan -> Malang Selatan -> Lumajang -> Jember -> Banyuwangi
        "sectors": [
            [
                (111.0, -8.15),
                (112.4, -8.25),
                (113.8, -8.3),
                (114.6, -8.62),
                (114.6, -9.2),
                (111.0, -8.85),
                (111.0, -8.15),
            ]
        ],
        "offshore": 0.05,
        "clearance": 0.012,
        "simplify": 0.01,
        "min_len": 0.5,
        "offset": [10, 58],
    },
    "bali-lombok-ntt": {
        # South Bali -> South Lombok -> South Sumbawa -> South Sumba (Indian Ocean rims)
        "sectors": [
            # Bali + Lombok + Sumbawa south coasts
            [
                (114.9, -8.72),
                (115.6, -8.72),
                (116.7, -8.82),
                (118.4, -8.75),
                (119.25, -8.68),
                (119.25, -9.4),
                (114.9, -9.35),
                (114.9, -8.72),
            ],
            # Sumba south coast
            [
                (118.8, -9.7),
                (120.9, -10.05),
                (120.9, -10.65),
                (118.8, -10.2),
                (118.8, -9.7),
            ],
        ],
        "offshore": 0.05,
        "clearance": 0.012,
        "simplify": 0.01,
        "min_len": 0.45,
        "offset": [98, 42],
    },
    "laut-natuna-utara": {
        # Natuna Besar (Bunguran) island rim + South Anambas rim facing Laut Natuna Utara
        "sectors": [
            [
                (105.9, 2.2),
                (108.95, 2.2),
                (108.95, 4.5),
                (105.9, 4.5),
                (105.9, 2.2),
            ]
        ],
        "offshore": 0.055,
        "clearance": 0.012,
        "simplify": 0.01,
        "min_len": 0.35,
        "offset": [0, -48],
    },
    "selat-makassar": {
        # TRUE West Sulawesi shoreline: Donggala -> Mamuju -> Majene -> Parepare -> Makassar!
        "sectors": [
            [
                (119.2, 1.3),
                (119.85, 1.3),
                (119.35, -0.5),
                (119.1, -2.5),
                (119.65, -3.5),
                (119.65, -5.6),
                (118.55, -5.6),
                (118.55, -2.4),
                (119.0, -1.2),
                (119.2, 1.3),
            ]
        ],
        "offshore": 0.045,
        "clearance": 0.012,
        "simplify": 0.011,
        "min_len": 0.65,
        "offset": [108, -10],
    },
    "laut-banda-raja-ampat": {
        # True Southern Seram / Ambon rim + Western Misool / Raja Ampat archipelago contour
        "sectors": [
            # Ambon & South Seram rim facing Banda Sea
            [
                (127.6, -3.95),
                (130.9, -3.95),
                (130.9, -3.25),
                (129.0, -3.35),
                (127.6, -3.65),
                (127.6, -3.95),
            ],
            # Misool & Waigeo Raja Ampat outer rim
            [
                (129.4, -2.3),
                (130.9, -2.3),
                (130.9, -0.1),
                (129.4, -0.1),
                (129.4, -2.3),
            ],
        ],
        "offshore": 0.05,
        "clearance": 0.012,
        "simplify": 0.011,
        "min_len": 0.45,
        "offset": [102, 22],
    },
}

USWC_SPECS: dict[str, dict[str, Any]] = {
    "washington": {
        "sectors": [[(-125.5, 48.6), (-124.2, 48.6), (-123.75, 46.25), (-125.5, 46.25), (-125.5, 48.6)]],
        "offshore": 0.06,
        "clearance": 0.014,
        "simplify": 0.014,
        "min_len": 0.6,
        "offset": [-94, -10],
    },
    "oregon": {
        "sectors": [[(-125.5, 46.2), (-123.75, 46.2), (-124.0, 42.0), (-125.5, 42.0), (-125.5, 46.2)]],
        "offshore": 0.06,
        "clearance": 0.014,
        "simplify": 0.014,
        "min_len": 0.8,
        "offset": [-90, 0],
    },
    "north-california": {
        "sectors": [[(-125.5, 42.0), (-124.0, 42.0), (-123.4, 38.85), (-125.5, 38.85), (-125.5, 42.0)]],
        "offshore": 0.06,
        "clearance": 0.014,
        "simplify": 0.014,
        "min_len": 0.6,
        "offset": [-100, 4],
    },
    "central-california": {
        "sectors": [[(-124.0, 38.8), (-122.7, 38.8), (-120.55, 35.1), (-124.0, 35.1), (-124.0, 38.8)]],
        "offshore": 0.06,
        "clearance": 0.014,
        "simplify": 0.014,
        "min_len": 0.6,
        "offset": [-104, 10],
    },
    "south-california": {
        "sectors": [[(-121.6, 35.05), (-120.3, 35.05), (-117.0, 32.52), (-121.6, 32.52), (-121.6, 35.05)]],
        "offshore": 0.06,
        "clearance": 0.014,
        "simplify": 0.014,
        "min_len": 0.6,
        "offset": [-102, 16],
    },
}

GLOBAL_SPECS: dict[str, dict[str, Any]] = {
    "global-selatan-jawa": {
        "sectors": [[(105.2, -6.9), (114.6, -8.5), (114.6, -9.3), (105.2, -7.8), (105.2, -6.9)]],
        "offshore": 0.08,
        "clearance": 0.02,
        "simplify": 0.03,
        "min_len": 1.2,
        "offset": [0, 36],
    },
    "global-us-west": {
        "sectors": [[(-126.0, 48.4), (-123.8, 48.4), (-120.5, 34.4), (-126.0, 34.4), (-126.0, 48.4)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.5,
        "offset": [-84, 0],
    },
    "global-north-atlantic": {
        # Outer Irish & Scottish Atlantic coast
        "sectors": [[(-12.5, 58.6), (-5.8, 58.6), (-8.5, 51.3), (-12.5, 51.3), (-12.5, 58.6)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 0.9,
        "offset": [-84, 14],
    },
    "global-east-japan": {
        # East Honshu Pacific coast
        "sectors": [[(140.1, 34.8), (143.2, 34.8), (143.2, 41.2), (141.0, 41.2), (140.4, 38.2), (140.1, 34.8)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.2,
        "offset": [82, 10],
    },
    "global-south-australia": {
        # Southern Australia coast (Albany -> Great Australian Bight -> Kangaroo Island)
        "sectors": [[(115.0, -35.8), (138.8, -36.5), (138.8, -32.2), (128.0, -31.5), (115.0, -34.2), (115.0, -35.8)]],
        "offshore": 0.1,
        "clearance": 0.02,
        "simplify": 0.04,
        "min_len": 1.5,
        "offset": [0, 34],
    },
    "global-cape-good-hope": {
        # South Africa Cape Peninsula -> Mossel Bay
        "sectors": [[(17.2, -32.5), (18.2, -32.5), (19.6, -34.6), (23.2, -34.0), (23.2, -35.8), (17.2, -35.8), (17.2, -32.5)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.2,
        "offset": [0, 34],
    },
    "global-chile": {
        # Central-South Chile Pacific coast
        "sectors": [[(-76.5, -36.5), (-72.6, -36.5), (-73.5, -44.2), (-76.5, -44.2), (-76.5, -36.5)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.2,
        "offset": [-80, 12],
    },
    "global-bay-of-bengal": {
        # East India Bay of Bengal coast (Chennai -> Visakhapatnam -> Puri)
        "sectors": [[(79.8, 12.2), (80.5, 16.0), (85.6, 19.6), (86.8, 18.8), (82.0, 12.2), (79.8, 12.2)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.2,
        "offset": [78, 16],
    },
    "global-us-east": {
        # US East Coast (Cape Fear -> Cape Hatteras -> Outer Banks -> Ocean City)
        "sectors": [[(-78.1, 33.6), (-76.5, 34.4), (-75.65, 35.2), (-75.95, 36.8), (-75.1, 38.4), (-73.5, 38.6), (-74.2, 33.2), (-78.1, 33.6)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.025,
        "min_len": 0.7,
        "offset": [80, 8],
    },
    "global-arabian-sea": {
        # Oman Arabian Sea coast (Salalah -> Masirah -> Ras al Hadd)
        "sectors": [[(53.8, 16.5), (58.8, 22.5), (60.6, 22.0), (57.5, 16.0), (53.8, 16.5)]],
        "offshore": 0.09,
        "clearance": 0.02,
        "simplify": 0.035,
        "min_len": 1.2,
        "offset": [76, 18],
    },
}

REGION_SPECS = {
    "indonesia": INDONESIA_SPECS,
    "us-west-coast": USWC_SPECS,
    "global": GLOBAL_SPECS,
}


def patch_json_corridors(
    corridor_list: list[dict[str, Any]],
    region_key: str,
    built_map: dict[str, dict[str, Any]],
) -> None:
    for item in corridor_list:
        cid = item["id"]
        if cid not in built_map:
            continue
        info = built_map[cid]
        segments = info["segments"]
        # Keep primary longest LineString in `coordinates` for single-line consumers,
        # and full MultiLineString segments in `segments` for archipelago corridors.
        longest = max(segments, key=lambda s: LineString(s).length)
        item["coordinates"] = longest
        item["segments"] = segments
        item["labelAnchor"] = info["labelAnchor"]
        item["labelOffset"] = info["labelOffset"]


def main() -> int:
    world_geoms = load_world_land_geoms()
    ten_m_geoms = load_10m_geoms()

    built_by_region: dict[str, dict[str, dict[str, Any]]] = {}

    for region_key, specs in REGION_SPECS.items():
        land_source = world_geoms if region_key == "indonesia" else ten_m_geoms
        built_by_region[region_key] = {}
        print(f"\n=== Extracting corridors for {region_key} ({len(specs)} corridors) ===")
        for cid, spec in specs.items():
            segments, result_geom, land_union = extract_corridor_contour(
                land_source,
                spec["sectors"],
                offshore_deg=spec["offshore"],
                simplify_tol=spec["simplify"],
                min_seg_len_deg=spec["min_len"],
                min_clearance_deg=spec["clearance"],
            )
            total_pts = sum(len(seg) for seg in segments)
            assert not land_union.intersects(result_geom), (
                f"{region_key}/{cid} intersects land!"
            )
            assert total_pts >= 15, (
                f"{region_key}/{cid} has too few vertices ({total_pts})"
            )
            anchor = compute_seaward_anchor(segments, land_union, offset_push=spec["offshore"] * 0.9)
            built_by_region[region_key][cid] = {
                "segments": segments,
                "labelAnchor": anchor,
                "labelOffset": spec["offset"],
            }
            print(
                f"  [OK] {cid:24s} -> {len(segments)} seg(s), {total_pts:3d} pts, "
                f"anchor={anchor}, land_hit=False"
            )

    # 1. Update scripts/ocean_corridors.json
    corridors_cfg = json.loads(CORRIDORS_JSON_PATH.read_text(encoding="utf-8"))
    for region_key, built_map in built_by_region.items():
        patch_json_corridors(
            corridors_cfg["waveRegions"][region_key]["corridors"],
            region_key,
            built_map,
        )
    CORRIDORS_JSON_PATH.write_text(
        json.dumps(corridors_cfg, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"\nUpdated {CORRIDORS_JSON_PATH}")

    # 2. Patch live coastal-peaks.json in apps/ocean/public/data/waves/{region}/coastal-peaks.json
    for region_key, built_map in built_by_region.items():
        peaks_path = WAVES_DIR / region_key / "coastal-peaks.json"
        if not peaks_path.exists():
            print(f"[warn] Missing {peaks_path}, skipping.")
            continue
        peaks_data = json.loads(peaks_path.read_text(encoding="utf-8"))
        patch_json_corridors(peaks_data.get("corridors", []), region_key, built_map)
        peaks_path.write_text(
            json.dumps(peaks_data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"Patched {peaks_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
