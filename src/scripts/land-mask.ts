/**
 * Shared high-resolution vector-rasterized land mask built from `/data/geo/world-land.geojson`.
 * Provides O(1) bitfield `isLandPoint(lon, lat)` across:
 *   - Global grid: 2880 × 1440 (0.125°)
 *   - Indonesia high-res: 2000 × 880 (0.025° ~ 2.7 km across [92..142, -14..8])
 *   - US West Coast high-res: 840 × 840 (0.025° ~ 2.7 km across [-136..-115, 29..50])
 */

interface RawFeature {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
}

interface RawFeatureCollection {
  features?: RawFeature[];
}

interface PackedGrid {
  lonMin: number;
  lonMax: number;
  latMin: number;
  latMax: number;
  w: number;
  h: number;
  dlon: number;
  dlat: number;
  bits: Uint8Array;
}

export interface OceanLandMask {
  isLand(lon: number, lat: number): boolean;
  isOcean(lon: number, lat: number): boolean;
}

function wrapLon(lon: number): number {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === -180 && lon > 0 ? 180 : w;
}

function createPackedGrid(
  lonMin: number,
  latMin: number,
  lonMax: number,
  latMax: number,
  w: number,
  h: number
): PackedGrid {
  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    w,
    h,
    dlon: (lonMax - lonMin) / w,
    dlat: (latMax - latMin) / h,
    bits: new Uint8Array(Math.ceil((w * h) / 8)),
  };
}

function flipBit(grid: PackedGrid, row: number, col: number): void {
  const idx = row * grid.w + col;
  grid.bits[idx >> 3] ^= 1 << (idx & 7);
}

function readBit(grid: PackedGrid, lon: number, lat: number): boolean {
  if (lon < grid.lonMin || lon > grid.lonMax || lat < grid.latMin || lat > grid.latMax) {
    return false;
  }
  const col = Math.min(grid.w - 1, Math.max(0, Math.floor(((lon - grid.lonMin) / (grid.lonMax - grid.lonMin)) * grid.w)));
  const row = Math.min(grid.h - 1, Math.max(0, Math.floor(((grid.latMax - lat) / (grid.latMax - grid.latMin)) * grid.h)));
  const idx = row * grid.w + col;
  return ((grid.bits[idx >> 3] >> (idx & 7)) & 1) === 1;
}

function rasterizeRingsIntoGrid(grid: PackedGrid, ringsList: number[][][][]): void {
  const crossXs: number[] = [];
  for (const polyRings of ringsList) {
    // Compute bbox of outer ring to skip disjoint polygons quickly
    const outer = polyRings[0];
    if (!outer || outer.length < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < outer.length; i++) {
      const [px, py] = outer[i];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (maxX < grid.lonMin || minX > grid.lonMax || maxY < grid.latMin || minY > grid.latMax) {
      continue;
    }

    const rowStart = Math.max(0, Math.floor(((grid.latMax - maxY) / (grid.latMax - grid.latMin)) * grid.h) - 1);
    const rowEnd = Math.min(grid.h - 1, Math.ceil(((grid.latMax - minY) / (grid.latMax - grid.latMin)) * grid.h) + 1);

    for (const ring of polyRings) {
      if (ring.length < 3) continue;
      for (let r = rowStart; r <= rowEnd; r++) {
        const lat = grid.latMax - (r + 0.5) * grid.dlat;
        crossXs.length = 0;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const xi = ring[i][0];
          const yi = ring[i][1];
          const xj = ring[j][0];
          const yj = ring[j][1];
          const straddles = (yi > lat) !== (yj > lat);
          if (straddles) {
            const xCross = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
            crossXs.push(xCross);
          }
        }
        if (crossXs.length < 2) continue;
        crossXs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < crossXs.length; k += 2) {
          const x0 = crossXs[k];
          const x1 = crossXs[k + 1];
          if (x1 < grid.lonMin || x0 > grid.lonMax) continue;
          const c0 = Math.max(0, Math.floor(((x0 - grid.lonMin) / (grid.lonMax - grid.lonMin)) * grid.w));
          const c1 = Math.min(grid.w - 1, Math.floor(((x1 - grid.lonMin) / (grid.lonMax - grid.lonMin)) * grid.w));
          for (let c = c0; c <= c1; c++) {
            flipBit(grid, r, c);
          }
        }
      }
    }
  }
}

let cachedMask: OceanLandMask | null = null;
let loadPromise: Promise<OceanLandMask> | null = null;

function buildMaskFromGeoJson(fc: RawFeatureCollection): OceanLandMask {
  const polys: number[][][][] = [];
  for (const ft of fc.features ?? []) {
    const geom = ft.geometry;
    if (!geom || !geom.coordinates) continue;
    if (geom.type === 'Polygon') {
      polys.push(geom.coordinates as number[][][]);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates as number[][][][]) {
        polys.push(poly);
      }
    }
  }

  const globalGrid = createPackedGrid(-180, -90, 180, 90, 2880, 1440);
  const indoGrid = createPackedGrid(92, -14, 142, 8, 2000, 880);
  const uswcGrid = createPackedGrid(-136, 29, -115, 50, 840, 840);

  rasterizeRingsIntoGrid(globalGrid, polys);
  rasterizeRingsIntoGrid(indoGrid, polys);
  rasterizeRingsIntoGrid(uswcGrid, polys);

  const isLand = (lon: number, lat: number): boolean => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
    if (lat <= -85 || lat >= 85) return true;
    const wLon = wrapLon(lon);
    if (wLon >= 92 && wLon <= 142 && lat >= -14 && lat <= 8) {
      return readBit(indoGrid, wLon, lat);
    }
    if (wLon >= -136 && wLon <= -115 && lat >= 29 && lat <= 50) {
      return readBit(uswcGrid, wLon, lat);
    }
    return readBit(globalGrid, wLon, lat);
  };

  return {
    isLand,
    isOcean: (lon: number, lat: number) => !isLand(lon, lat),
  };
}

export async function ensureLandMask(): Promise<OceanLandMask | null> {
  if (cachedMask) return cachedMask;
  if (!loadPromise) {
    loadPromise = fetch('/data/geo/world-land.geojson')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<RawFeatureCollection>;
      })
      .then((fc) => {
        cachedMask = buildMaskFromGeoJson(fc);
        return cachedMask;
      })
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  try {
    return await loadPromise;
  } catch {
    return null;
  }
}

export function getLandMaskSync(): OceanLandMask | null {
  return cachedMask;
}

export function isLandPointSync(lon: number, lat: number): boolean {
  return cachedMask ? cachedMask.isLand(lon, lat) : false;
}
