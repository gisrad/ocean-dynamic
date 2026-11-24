#!/usr/bin/env python3
"""Build compact, hidden-until-clicked Indonesia administrative impact GeoJSONs:
  - apps/ocean/public/data/geo/id-provinsi.geojson (< 350 KB target)
  - apps/ocean/public/data/geo/id-kabkota.geojson  (< 1.5 MB target)

Downloads open geoBoundaries IDN ADM1 (Provinsi) & ADM2 (Kabupaten/Kota),
joins each polygon to its nearest Indonesian coastal wave corridor from
scripts/ocean_corridors.json (when within coastal proximity), computes nearest
seaward point (coastLon, coastLat), simplifies geometry, and strips bloated props.
"""

from __future__ import annotations

import json
import math
import tempfile
from pathlib import Path
from typing import Any

import requests
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, mapping, shape
from shapely.ops import nearest_points, unary_union

ROOT = Path(__file__).resolve().parents[1]
GEO_DIR = ROOT / "public" / "data" / "geo"
CORRIDORS_JSON_PATH = ROOT / "scripts" / "ocean_corridors.json"
WAVES_ID_PEAKS_PATH = ROOT / "public" / "data" / "waves" / "indonesia" / "coastal-peaks.json"

GB_API_ADM1 = "https://www.geoboundaries.org/api/current/gbOpen/IDN/ADM1/"
GB_API_ADM2 = "https://www.geoboundaries.org/api/current/gbOpen/IDN/ADM2/"
USER_AGENT = "transbulent-ocean-admin/1.0 (+https://ocean.transbulent.id)"


def download_gb_geojson(api_url: str, cache_name: str) -> dict[str, Any]:
    cache_path = Path(tempfile.gettempdir()) / "ocean_ne_cache" / cache_name
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    if cache_path.exists() and cache_path.stat().st_size > 10_000:
        return json.loads(cache_path.read_text(encoding="utf-8"))

    meta_resp = requests.get(api_url, headers={"User-Agent": USER_AGENT}, timeout=45)
    meta_resp.raise_for_status()
    meta = meta_resp.json()
    dl_url = meta.get("simplifiedGeometryGeoJSON") or meta.get("gjDownloadURL")
    if not dl_url:
        raise RuntimeError(f"Missing GeoJSON download URL from {api_url}")
    print(f"[download] {cache_name} <- {dl_url}")
    gj_resp = requests.get(dl_url, headers={"User-Agent": USER_AGENT}, timeout=120)
    gj_resp.raise_for_status()
    cache_path.write_bytes(gj_resp.content)
    return json.loads(cache_path.read_text(encoding="utf-8"))


def round_coords_nested(obj: Any, decimals: int = 3) -> Any:
    if isinstance(obj, (list, tuple)):
        if obj and isinstance(obj[0], (int, float)):
            return [round(float(obj[0]), decimals), round(float(obj[1]), decimals)]
        return [round_coords_nested(item, decimals) for item in obj]
    return obj


def slugify(text: str) -> str:
    clean = "".join(ch.lower() if ch.isalnum() else "-" for ch in text)
    while "--" in clean:
        clean = clean.replace("--", "-")
    return clean.strip("-") or "wilayah"


def load_indonesia_corridors() -> list[dict[str, Any]]:
    src_path = WAVES_ID_PEAKS_PATH if WAVES_ID_PEAKS_PATH.exists() else CORRIDORS_JSON_PATH
    raw = json.loads(src_path.read_text(encoding="utf-8"))
    if "corridors" in raw:
        corrs = raw["corridors"]
    else:
        corrs = raw["waveRegions"]["indonesia"]["corridors"]

    out = []
    for c in corrs:
        segs = c.get("segments") or [c["coordinates"]]
        line = unary_union([LineString(s) for s in segs if len(s) >= 2])
        out.append(
            {
                "id": c["id"],
                "name": c["name"],
                "shortName": c.get("shortName") or c.get("short") or c["name"],
                "geom": line,
                "samplePoint": c.get("samplePoint") or c.get("samplePoints", [[110.0, -8.5]])[0],
            }
        )
    return out


def main() -> int:
    GEO_DIR.mkdir(parents=True, exist_ok=True)
    corridors = load_indonesia_corridors()

    adm1_raw = download_gb_geojson(GB_API_ADM1, "idn_adm1_simplified.geojson")
    adm2_raw = download_gb_geojson(GB_API_ADM2, "idn_adm2_simplified.geojson")

    # Build coastline ocean union from non-coastal gap check using world-land bounds
    world_land_raw = json.loads((GEO_DIR / "world-land.geojson").read_text(encoding="utf-8"))
    id_land_geoms = []
    for ft in world_land_raw.get("features", []):
        g = ft.get("geometry")
        if not g:
            continue
        shp = shape(g)
        b = shp.bounds
        if b[2] >= 92.0 and b[0] <= 143.0 and b[3] >= -13.0 and b[1] <= 8.0:
            if not shp.is_valid:
                shp = shp.buffer(0)
            id_land_geoms.append(shp)
    id_land_union = unary_union(id_land_geoms)

    # 1. Process ADM1 (Provinsi)
    prov_records: list[tuple[str, Any]] = []
    adm1_features: list[dict[str, Any]] = []
    for idx, ft in enumerate(adm1_raw.get("features", [])):
        props = ft.get("properties") or {}
        name = str(props.get("shapeName") or props.get("name") or f"Provinsi {idx+1}").strip()
        geom = shape(ft["geometry"])
        if not geom.is_valid:
            geom = geom.buffer(0)
        prov_records.append((name, geom))

        # Match corridor intersecting within 0.35 deg (~38 km)
        best_corr = None
        best_dist = 999.0
        for c in corridors:
            d = geom.distance(c["geom"])
            if d < best_dist:
                best_dist = d
                best_corr = c

        is_coastal = best_dist <= 0.42
        corridor_id = best_corr["id"] if (best_corr and is_coastal) else ""
        if best_corr and is_coastal:
            _, sea_pt = nearest_points(geom, best_corr["geom"])
            coast_lon = round(float(sea_pt.x), 3)
            coast_lat = round(float(sea_pt.y), 3)
        else:
            # Find nearest Indonesia ocean point outside land_union
            rep = geom.representative_point()
            coast_lon = round(float(rep.x), 3)
            coast_lat = round(float(rep.y), 3)

        simp = geom.simplify(0.02, preserve_topology=True)
        if simp.is_empty:
            simp = geom
        mp = mapping(simp)
        mp["coordinates"] = round_coords_nested(mp["coordinates"], 3)

        adm1_features.append(
            {
                "type": "Feature",
                "id": idx + 1,
                "properties": {
                    "id": slugify(name),
                    "name": name,
                    "level": "provinsi",
                    "isCoastal": bool(is_coastal),
                    "corridorId": corridor_id,
                    "coastLon": coast_lon,
                    "coastLat": coast_lat,
                },
                "geometry": mp,
            }
        )

    prov_out_path = GEO_DIR / "id-provinsi.geojson"
    prov_out_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": adm1_features}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"[OK] id-provinsi.geojson: {len(adm1_features)} features, {prov_out_path.stat().st_size / 1024:.1f} KB")

    # 2. Process ADM2 (Kabupaten/Kota)
    adm2_features: list[dict[str, Any]] = []
    coastal_count = 0
    for idx, ft in enumerate(adm2_raw.get("features", [])):
        props = ft.get("properties") or {}
        name = str(props.get("shapeName") or props.get("name") or f"Wilayah {idx+1}").strip()
        geom = shape(ft["geometry"])
        if not geom.is_valid:
            geom = geom.buffer(0)

        # Infer parent Province by representative point / intersection
        prov_name = str(props.get("PROVINSI") or props.get("ADM1_NAME") or "").strip()
        if not prov_name:
            rep = geom.representative_point()
            for pname, pgeom in prov_records:
                if pgeom.contains(rep):
                    prov_name = pname
                    break
            if not prov_name:
                best_area = -1.0
                for pname, pgeom in prov_records:
                    if pgeom.intersects(geom):
                        a = pgeom.intersection(geom).area
                        if a > best_area:
                            best_area = a
                            prov_name = pname

        # Check corridor match within 0.30 deg (~33 km)
        best_corr = None
        best_dist = 999.0
        for c in corridors:
            d = geom.distance(c["geom"])
            if d < best_dist:
                best_dist = d
                best_corr = c

        is_coastal = best_dist <= 0.30
        corridor_id = best_corr["id"] if (best_corr and is_coastal) else ""

        if best_corr and is_coastal:
            coastal_count += 1
            _, sea_pt = nearest_points(geom, best_corr["geom"])
            coast_lon = round(float(sea_pt.x), 3)
            coast_lat = round(float(sea_pt.y), 3)
        else:
            # Check if near general outer coastline of Indonesia
            rep = geom.representative_point()
            # Push toward nearest boundary of id_land_union (seaward edge)
            if id_land_union.intersects(rep):
                near_shore = nearest_points(rep, id_land_union.boundary)[1]
                dx = near_shore.x - rep.x
                dy = near_shore.y - rep.y
                mag = math.hypot(dx, dy) or 1.0
                coast_lon = round(float(near_shore.x + (dx / mag) * 0.08), 3)
                coast_lat = round(float(near_shore.y + (dy / mag) * 0.08), 3)
                # Check if its outer shore sits < 0.08 deg from geometry -> coastal non-corridor
                if geom.distance(near_shore) < 0.06:
                    is_coastal = True
            else:
                coast_lon = round(float(rep.x), 3)
                coast_lat = round(float(rep.y), 3)

        simp = geom.simplify(0.015, preserve_topology=True)
        if simp.is_empty:
            simp = geom
        mp = mapping(simp)
        mp["coordinates"] = round_coords_nested(mp["coordinates"], 3)

        adm2_features.append(
            {
                "type": "Feature",
                "id": idx + 1,
                "properties": {
                    "id": slugify(name),
                    "name": name,
                    "prov": prov_name or "Indonesia",
                    "level": "kabkota",
                    "isCoastal": bool(is_coastal),
                    "corridorId": corridor_id,
                    "coastLon": coast_lon,
                    "coastLat": coast_lat,
                },
                "geometry": mp,
            }
        )

    kab_out_path = GEO_DIR / "id-kabkota.geojson"
    kab_out_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": adm2_features}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"[OK] id-kabkota.geojson: {len(adm2_features)} features "
        f"({coastal_count} matched to 9 corridors), {kab_out_path.stat().st_size / 1024:.1f} KB"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
