#!/usr/bin/env python3
"""Build crisp global + high-res Indonesian coastline & border GeoJSONs.

Downloads Natural Earth 50m global land, 10m detailed land (for Indonesia),
and 50m country boundary lines, replaces Indonesian archipelago polygons
with 10m detail without touching continental Eurasia or Australia, applies
topology-preserving Douglas-Peucker simplification, rounds coordinates to
3 decimal places, strips properties, and writes:
  - apps/ocean/public/data/geo/world-land.geojson
  - apps/ocean/public/data/geo/world-borders.geojson
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

import requests
from shapely.geometry import MultiPolygon, Polygon, Point, mapping, shape

NE_BASE_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson"
)
NE_FILES = (
    "ne_50m_land.geojson",
    "ne_10m_land.geojson",
    "ne_50m_admin_0_boundary_lines_land.geojson",
)

# Indonesia swap zone: islands whose bbox touches ID_INTERSECT_BBOX and lies
# completely inside ID_CONTAIN_BBOX are swapped from 50m to 10m detail.
# This replaces Sumatra, Java, Bali..Timor, Borneo, Sulawesi, Maluku, and New Guinea
# while leaving mainland Eurasia (including Malay Peninsula) and Australia intact.
ID_INTERSECT_BBOX = (94.0, -11.5, 141.5, 6.5)
ID_CONTAIN_BBOX = (90.0, -13.0, 152.0, 9.0)

TOL_WORLD_50M = 0.04
TOL_INDONESIA_10M = 0.012
COORD_DECIMALS = 3
USER_AGENT = "transbulent-ocean-geo/1.0 (+https://ocean.transbulent.id)"

LAND_VERIFICATION_POINTS: dict[str, tuple[float, float]] = {
    "Sumatra": (101.5, -0.5),
    "Java": (110.0, -7.2),
    "Bali": (115.1, -8.4),
    "Lombok": (116.3, -8.6),
    "Kalimantan": (114.0, 0.0),
    "Sulawesi": (120.2, -2.0),
    "Papua": (138.0, -4.0),
    "Australia": (134.0, -25.0),
    "North America": (-100.0, 40.0),
    "Eurasia": (100.0, 50.0),
}


def bbox_intersects(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def bbox_inside(
    inner: tuple[float, float, float, float], outer: tuple[float, float, float, float]
) -> bool:
    return (
        inner[0] >= outer[0]
        and inner[1] >= outer[1]
        and inner[2] <= outer[2]
        and inner[3] <= outer[3]
    )


def is_indonesian_archipelago_polygon(poly: Polygon) -> bool:
    bounds = poly.bounds
    return bbox_intersects(bounds, ID_INTERSECT_BBOX) and bbox_inside(
        bounds, ID_CONTAIN_BBOX
    )


def download_natural_earth(cache_dir: Path, force_download: bool = False) -> dict[str, Path]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})

    for fname in NE_FILES:
        out_path = cache_dir / fname
        if force_download or not out_path.exists() or out_path.stat().st_size == 0:
            url = f"{NE_BASE_URL}/{fname}"
            print(f"[download] {url} ...")
            resp = session.get(url, timeout=90)
            resp.raise_for_status()
            out_path.write_bytes(resp.content)
        else:
            print(f"[cache] {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
        paths[fname] = out_path
    return paths


def explode_polygons(geojson_path: Path) -> list[Polygon]:
    raw = json.loads(geojson_path.read_text(encoding="utf-8"))
    polys: list[Polygon] = []
    for feat in raw.get("features", []):
        geom_raw = feat.get("geometry")
        if not geom_raw:
            continue
        geom = shape(geom_raw)
        if isinstance(geom, Polygon):
            polys.append(geom)
        elif isinstance(geom, MultiPolygon):
            polys.extend(geom.geoms)
    return polys


def clean_ring(coords: Any, decimals: int = COORD_DECIMALS) -> list[list[float]] | None:
    dedup: list[list[float]] = []
    for pt in coords:
        rx = round(float(pt[0]), decimals)
        ry = round(float(pt[1]), decimals)
        if rx == -0.0:
            rx = 0.0
        if ry == -0.0:
            ry = 0.0
        rounded = [rx, ry]
        if not dedup or dedup[-1] != rounded:
            dedup.append(rounded)
    if len(dedup) >= 2 and dedup[0] != dedup[-1]:
        dedup.append(dedup[0])
    if len(dedup) < 4:
        return None
    # Ensure ring encloses non-zero area (at least 3 distinct vertices)
    if len({(p[0], p[1]) for p in dedup[:-1]}) < 3:
        return None
    return dedup


def simplify_polygon_to_features(
    poly: Polygon, tolerance: float, decimals: int = COORD_DECIMALS
) -> list[dict[str, Any]]:
    simplified = poly.simplify(tolerance, preserve_topology=True)
    if simplified.is_empty or simplified.area <= 0.0:
        return []

    parts = (
        list(simplified.geoms)
        if isinstance(simplified, MultiPolygon)
        else [simplified]
    )
    out: list[dict[str, Any]] = []
    for part in parts:
        if not isinstance(part, Polygon) or part.is_empty or part.area <= 0.0:
            continue
        geom = mapping(part)
        coords = geom.get("coordinates", [])
        if not coords:
            continue
        ext = clean_ring(coords[0], decimals)
        if not ext:
            continue
        rings = [ext]
        for hole in coords[1:]:
            cleaned_hole = clean_ring(hole, decimals)
            if cleaned_hole:
                rings.append(cleaned_hole)
        out.append(
            {
                "type": "Feature",
                "properties": {},
                "geometry": {"type": "Polygon", "coordinates": rings},
            }
        )
    return out


def round_line_coords(coords: Any, decimals: int = COORD_DECIMALS) -> list[list[float]]:
    dedup: list[list[float]] = []
    for pt in coords:
        rx = round(float(pt[0]), decimals)
        ry = round(float(pt[1]), decimals)
        if rx == -0.0:
            rx = 0.0
        if ry == -0.0:
            ry = 0.0
        rounded = [rx, ry]
        if not dedup or dedup[-1] != rounded:
            dedup.append(rounded)
    return dedup


def build_world_land(ne_50m_path: Path, ne_10m_path: Path, out_path: Path) -> list[dict[str, Any]]:
    polys_50m = explode_polygons(ne_50m_path)
    polys_10m = explode_polygons(ne_10m_path)

    kept_50m = [p for p in polys_50m if not is_indonesian_archipelago_polygon(p)]
    kept_10m = [p for p in polys_10m if is_indonesian_archipelago_polygon(p)]

    features: list[dict[str, Any]] = []
    for poly in kept_50m:
        features.extend(simplify_polygon_to_features(poly, TOL_WORLD_50M))
    for poly in kept_10m:
        features.extend(simplify_polygon_to_features(poly, TOL_INDONESIA_10M))

    fc = {"type": "FeatureCollection", "features": features}
    out_text = json.dumps(fc, ensure_ascii=False, separators=(",", ":"))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(out_text, encoding="utf-8")
    print(
        f"[world-land] Wrote {out_path} ({len(out_text.encode('utf-8')) / 1024:.1f} KB, "
        f"{len(features)} features: {len(kept_50m)} 50m-world + {len(kept_10m)} 10m-ID)"
    )
    return features


def build_world_borders(ne_borders_path: Path, out_path: Path) -> list[dict[str, Any]]:
    raw = json.loads(ne_borders_path.read_text(encoding="utf-8"))
    features: list[dict[str, Any]] = []
    for feat in raw.get("features", []):
        geom = feat.get("geometry")
        if not geom:
            continue
        gtype = geom.get("type")
        if gtype == "LineString":
            line = round_line_coords(geom.get("coordinates", []))
            if len(line) >= 2:
                features.append(
                    {
                        "type": "Feature",
                        "properties": {},
                        "geometry": {"type": "LineString", "coordinates": line},
                    }
                )
        elif gtype == "MultiLineString":
            lines = [
                line
                for line in (
                    round_line_coords(seg) for seg in geom.get("coordinates", [])
                )
                if len(line) >= 2
            ]
            if lines:
                features.append(
                    {
                        "type": "Feature",
                        "properties": {},
                        "geometry": {
                            "type": "MultiLineString",
                            "coordinates": lines,
                        },
                    }
                )

    fc = {"type": "FeatureCollection", "features": features}
    out_text = json.dumps(fc, ensure_ascii=False, separators=(",", ":"))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(out_text, encoding="utf-8")
    print(
        f"[world-borders] Wrote {out_path} ({len(out_text.encode('utf-8')) / 1024:.1f} KB, "
        f"{len(features)} features)"
    )
    return features


def verify_outputs(land_path: Path, borders_path: Path) -> None:
    land_fc = json.loads(land_path.read_text(encoding="utf-8"))
    borders_fc = json.loads(borders_path.read_text(encoding="utf-8"))

    assert land_fc.get("type") == "FeatureCollection"
    assert borders_fc.get("type") == "FeatureCollection"
    land_geoms = [shape(f["geometry"]) for f in land_fc["features"]]
    invalid = sum(1 for g in land_geoms if not g.is_valid)
    if invalid:
        raise RuntimeError(f"Found {invalid} invalid geometries in {land_path}")

    for label, (lon, lat) in LAND_VERIFICATION_POINTS.items():
        pt = Point(lon, lat)
        hits = sum(1 for g in land_geoms if g.contains(pt))
        if hits != 1:
            raise RuntimeError(
                f"Expected exactly 1 polygon covering {label} ({lon}, {lat}), got {hits}"
            )
    print(
        f"[verify] Passed all {len(LAND_VERIFICATION_POINTS)} island/continent checks "
        f"(land={len(land_geoms)} valid polygons, borders={len(borders_fc['features'])} lines)."
    )


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description="Build hybrid 50m global + 10m Indonesia land & border GeoJSONs"
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=repo_root / "apps" / "ocean" / "public" / "data" / "geo",
        help="Output directory for GeoJSON files",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=Path(tempfile.gettempdir()) / "ne_cache",
        help="Temporary cache directory for downloaded Natural Earth files",
    )
    parser.add_argument(
        "--force-download",
        action="store_true",
        help="Re-download Natural Earth source GeoJSONs even if cached",
    )
    args = parser.parse_args()

    ne_paths = download_natural_earth(args.cache_dir, force_download=args.force_download)
    land_out = args.out_dir / "world-land.geojson"
    borders_out = args.out_dir / "world-borders.geojson"

    build_world_land(
        ne_paths["ne_50m_land.geojson"],
        ne_paths["ne_10m_land.geojson"],
        land_out,
    )
    build_world_borders(
        ne_paths["ne_50m_admin_0_boundary_lines_land.geojson"],
        borders_out,
    )
    verify_outputs(land_out, borders_out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
