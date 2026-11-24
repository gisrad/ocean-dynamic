/**
 * Interactive 60 FPS Orthographic 3D Globe Engine for ocean.transbulent.id.
 * Inspired by earth.nullschool.net with zero external tile latency:
 *   1. WebGL2 (with WebGL1 fallback) ray-cast orthographic sphere (`globe-gl`)
 *   2. Geographic-space wave streamline advection (`globe-streamlines`)
 *   3. Horizon-clipped vector land, shorelines, borders & Act 2 corridors (`globe-overlay`)
 */

import {
  classifyWaveBmkg,
  formatWaveRange,
  type CoastalPeakCorridor,
  type UnitSystem,
  type WaveManifest,
  type WavePaletteMode,
  type WaveRegionMeta,
} from './ocean-shared';

export interface WaveSample {
  hs: number;
  tp: number;
  dir: number;
  isOcean: boolean;
}

export interface GlobeOptions {
  container: HTMLElement;
  initialCenter?: [number, number];
  initialZoom?: number;
  miniMode?: boolean;
  autoRotateDegPerSec?: number;
  hsMax?: number;
  tpMax?: number;
  onHover?: (
    info: { lon: number; lat: number; x: number; y: number; sample: WaveSample } | null
  ) => void;
  onClick?: (info: { lon: number; lat: number; sample: WaveSample }) => void;
  onViewChange?: (view: { lon: number; lat: number; zoom: number }) => void;
  onProgress?: (loaded: number, total: number) => void;
  onFirstFrame?: () => void;
  onSelectCorridor?: (corridor: CoastalPeakCorridor) => void;
}

interface CpuFrameData {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

interface LutStop {
  t: number;
  r: number;
  g: number;
  b: number;
}

interface RegionSlotState {
  kind: 'global' | 'overlay';
  meta: WaveRegionMeta | null;
  frames: (CpuFrameData | null)[];
  glTextures: (WebGLTexture | null)[];
  bboxVec: Float32Array;
  loadAbort: AbortController | null;
  pendingQueue: number[];
  activeLoads: number;
  loadedCount: number;
  firstFrameNotified: boolean;
}

interface PrebuiltRing {
  /** Packed 3D unit-sphere coordinates [wx0, wy0, wz0, wx1, wy1, wz1, ...] for closed ring (no duplicate end). */
  xyz: Float32Array;
  /** Number of unique vertices (length / 3). */
  count: number;
  /** +1 for CW geographic outer rings (Canvas CW arc), -1 for CCW hole rings. */
  dir: 1 | -1;
  /** Flag (1) on edge i -> (i+1)%count if it lies on the ±180° antimeridian seam. */
  seamEdges: Uint8Array;
}

interface PrebuiltPolygon {
  rings: PrebuiltRing[];
  centerX: number;
  centerY: number;
  centerZ: number;
  sinRadius: number;
  chordRadius: number;
}

interface PrebuiltLine {
  xyz: Float32Array;
  count: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  sinRadius: number;
  chordRadius: number;
}

interface GeoAssets {
  polygons: PrebuiltPolygon[];
  borders: PrebuiltLine[];
  landMask: Uint8Array;
  maxRingVerts: number;
}

interface HorizonSegment {
  inAngle: number;
  outAngle: number;
  points: number[];
}

interface HorizonEvent {
  angle: number;
  type: 'in' | 'out';
  segIdx: number;
}

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PlacedPill {
  box: RectBox;
  corridor: CoastalPeakCorridor;
}

interface FlyAnimation {
  startLon: number;
  startLat: number;
  startZoom: number;
  deltaLon: number;
  deltaLat: number;
  deltaZoom: number;
  startTime: number;
  durationMs: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TAU = Math.PI * 2;

const DEFAULT_CENTER: [number, number] = [105.0, -2.0];
const DEFAULT_ZOOM = 1.0;
const MIN_ZOOM = 0.9;
const MAX_ZOOM = 4.2;
const MIN_LAT = -85.0;
const MAX_LAT = 85.0;
const BASE_RADIUS_RATIO = 0.44;
const MINI_BASE_RADIUS_RATIO = 0.315;
const INERTIA_DAMPING = 0.92;

const DEFAULT_HS_MAX = 12.0;
const DEFAULT_TP_MAX = 25.0;
const SLOT_LOAD_CONCURRENCY = 4;
const PRIORITY_FRAME_COUNT = 9;

const PARTICLE_COUNT_FULL = 1400;
const PARTICLE_COUNT_MINI = 420;
const STREAM_DECAY_ALPHA = 0.1; // destination-out alpha: retains 0.90 per frame
const STREAM_STROKE_STYLE = 'rgba(225, 246, 255, 0.68)';

const WAVE_OPACITY_ACT1 = 0.94;
const WAVE_OPACITY_ACT2 = 0.25;
const ACT2_FADE_IN_MS = 520;
const ACT2_FADE_OUT_MS = 450;

const LAND_MASK_W = 720;
const LAND_MASK_H = 360;

const BROADCAST_STOPS_METERS: ReadonlyArray<[number, string]> = [
  [0.0, '#16324F'],
  [0.5, '#1E5683'],
  [1.25, '#1A7FBF'],
  [1.8, '#18A89E'],
  [2.5, '#2EC46B'],
  [3.5, '#B8D92B'],
  [4.2, '#F5A623'],
  [5.2, '#F25C19'],
  [6.5, '#D92626'],
  [8.0, '#9E0B22'],
  [10.0, '#7A1FA2'],
  [12.0, '#D946EF'],
];

const CRAMERI_STOPS_PERCENT: ReadonlyArray<[number, string]> = [
  [0.0, '#011959'],
  [0.16, '#103F60'],
  [0.32, '#246161'],
  [0.48, '#4A754E'],
  [0.64, '#8B873A'],
  [0.8, '#D2965A'],
  [0.92, '#FBB1B2'],
  [1.0, '#FACCFA'],
];

const FONT_SANS = '"Schibsted Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

let cachedGeoPromise: Promise<GeoAssets> | null = null;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapLon180(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function shortestLonDeltaDeg(fromLon: number, toLon: number): number {
  let d = wrapLon180(toLon) - wrapLon180(fromLon);
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function srgbToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(lin: number): number {
  const c = clamp(lin, 0, 1);
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function buildLutPixels(stops: LutStop[]): Uint8Array {
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let lo = stops[0];
    let hi = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s].t && t <= stops[s + 1].t) {
        lo = stops[s];
        hi = stops[s + 1];
        break;
      }
    }
    const span = hi.t - lo.t;
    const f = span > 1e-6 ? clamp((t - lo.t) / span, 0, 1) : 0;
    const r = linearToSrgb(srgbToLinear(lo.r) * (1 - f) + srgbToLinear(hi.r) * f);
    const g = linearToSrgb(srgbToLinear(lo.g) * (1 - f) + srgbToLinear(hi.g) * f);
    const b = linearToSrgb(srgbToLinear(lo.b) * (1 - f) + srgbToLinear(hi.b) * f);
    const idx = i * 4;
    out[idx] = r;
    out[idx + 1] = g;
    out[idx + 2] = b;
    out[idx + 3] = 255;
  }
  return out;
}

function buildStops(entries: ReadonlyArray<[number, string]>, divisor: number): LutStop[] {
  return entries.map(([val, hex]) => {
    const [r, g, b] = parseHexRgb(hex);
    return { t: clamp(val / divisor, 0, 1), r, g, b };
  });
}

function formatFrameUrl(meta: WaveRegionMeta, index: number): string {
  const padWidth = (meta as WaveRegionMeta & { indexPad?: number }).indexPad ?? 2;
  const padded = String(index).padStart(padWidth, '0');
  return meta.framePathTemplate.replace('{index}', padded);
}

function isSameRegionMeta(a: WaveRegionMeta | null, b: WaveRegionMeta | null): boolean {
  if (!a || !b) return false;
  return (
    a.key === b.key &&
    a.framePathTemplate === b.framePathTemplate &&
    a.frameCount === b.frameCount &&
    a.timestamps[0] === b.timestamps[0]
  );
}

function createEmptySlot(kind: 'global' | 'overlay'): RegionSlotState {
  return {
    kind,
    meta: null,
    frames: [],
    glTextures: [],
    bboxVec: new Float32Array(4),
    loadAbort: null,
    pendingQueue: [],
    activeLoads: 0,
    loadedCount: 0,
    firstFrameNotified: false,
  };
}

function signedLonLatArea(ring: number[][]): number {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return area * 0.5;
}

function computeBoundingSphere(xyz: Float32Array, count: number): {
  cx: number;
  cy: number;
  cz: number;
  sinRadius: number;
  chordRadius: number;
} {
  if (count === 0) {
    return { cx: 0, cy: 0, cz: 1, sinRadius: 1, chordRadius: 2 };
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    sx += xyz[o];
    sy += xyz[o + 1];
    sz += xyz[o + 2];
  }
  const len = Math.hypot(sx, sy, sz);
  if (len < 1e-5) {
    return { cx: 0, cy: 0, cz: 1, sinRadius: 1, chordRadius: 2 };
  }
  const cx = sx / len;
  const cy = sy / len;
  const cz = sz / len;

  let minDot = 1;
  let maxChordSq = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const vx = xyz[o];
    const vy = xyz[o + 1];
    const vz = xyz[o + 2];
    const dot = vx * cx + vy * cy + vz * cz;
    if (dot < minDot) minDot = dot;
    const dx = vx - cx;
    const dy = vy - cy;
    const dz = vz - cz;
    const c2 = dx * dx + dy * dy + dz * dz;
    if (c2 > maxChordSq) maxChordSq = c2;
  }

  const sinRadius = minDot <= 0 ? 1.0 : Math.min(1.0, Math.sqrt(Math.max(0, 1 - minDot * minDot)) + 0.01);
  const chordRadius = Math.min(2.0, Math.sqrt(maxChordSq) + 0.01);
  return { cx, cy, cz, sinRadius, chordRadius };
}

function buildRing(rawRing: number[][], isHole: boolean): PrebuiltRing | null {
  if (rawRing.length < 4) return null;
  const area = signedLonLatArea(rawRing);
  // Enforce consistent winding: CW (area < 0) for outer landmass, CCW (area > 0) for holes.
  const wantNegative = !isHole;
  const ordered =
    (wantNegative && area > 0) || (!wantNegative && area < 0)
      ? rawRing.slice().reverse()
      : rawRing;

  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const hasClosingDup =
    Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6;
  const count = hasClosingDup ? ordered.length - 1 : ordered.length;
  if (count < 3) return null;

  const xyz = new Float32Array(count * 3);
  const seamEdges = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const lonDeg = ordered[i][0];
    const latDeg = ordered[i][1];
    const lon = lonDeg * DEG2RAD;
    const lat = latDeg * DEG2RAD;
    const cLat = Math.cos(lat);
    const o = i * 3;
    xyz[o] = cLat * Math.cos(lon);
    xyz[o + 1] = cLat * Math.sin(lon);
    xyz[o + 2] = Math.sin(lat);

    const nextPt = ordered[(i + 1) % count];
    const a180 = Math.abs(Math.abs(lonDeg) - 180) < 1e-3;
    const b180 = Math.abs(Math.abs(nextPt[0]) - 180) < 1e-3;
    const polarSeam = latDeg < -89.5 && nextPt[1] < -89.5;
    if ((a180 && b180) || polarSeam) {
      seamEdges[i] = 1;
    }
  }

  return {
    xyz,
    count,
    dir: isHole ? -1 : 1,
    seamEdges,
  };
}

function buildLine(rawCoords: number[][]): PrebuiltLine | null {
  const count = rawCoords.length;
  if (count < 2) return null;
  const xyz = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const lon = rawCoords[i][0] * DEG2RAD;
    const lat = rawCoords[i][1] * DEG2RAD;
    const cLat = Math.cos(lat);
    const o = i * 3;
    xyz[o] = cLat * Math.cos(lon);
    xyz[o + 1] = cLat * Math.sin(lon);
    xyz[o + 2] = Math.sin(lat);
  }
  const bounds = computeBoundingSphere(xyz, count);
  return {
    xyz,
    count,
    centerX: bounds.cx,
    centerY: bounds.cy,
    centerZ: bounds.cz,
    sinRadius: bounds.sinRadius,
    chordRadius: bounds.chordRadius,
  };
}

interface RawGeoJsonFeature {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
}

interface RawGeoJsonCollection {
  features?: RawGeoJsonFeature[];
}

function rasterizeLandMask(features: RawGeoJsonFeature[]): Uint8Array {
  const canvas = document.createElement('canvas');
  canvas.width = LAND_MASK_W;
  canvas.height = LAND_MASK_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const mask = new Uint8Array(LAND_MASK_W * LAND_MASK_H);
  if (!ctx) return mask;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, LAND_MASK_W, LAND_MASK_H);
  ctx.fillStyle = '#FFFFFF';

  const drawPolygonRings = (rings: number[][][]) => {
    ctx.beginPath();
    for (const ring of rings) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length; i++) {
        const px = ((ring[i][0] + 180) / 360) * LAND_MASK_W;
        const py = ((90 - ring[i][1]) / 180) * LAND_MASK_H;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
    ctx.fill('evenodd');
  };

  for (const ft of features) {
    const geom = ft.geometry;
    if (!geom || !geom.coordinates) continue;
    if (geom.type === 'Polygon') {
      drawPolygonRings(geom.coordinates as number[][][]);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates as number[][][][]) {
        drawPolygonRings(poly);
      }
    }
  }

  const pixels = ctx.getImageData(0, 0, LAND_MASK_W, LAND_MASK_H).data;
  for (let i = 0; i < mask.length; i++) {
    mask[i] = pixels[i * 4] >= 128 ? 1 : 0;
  }
  return mask;
}

function loadGeoAssets(): Promise<GeoAssets> {
  if (cachedGeoPromise) return cachedGeoPromise;

  cachedGeoPromise = (async (): Promise<GeoAssets> => {
    const [landResp, bordersResp] = await Promise.all([
      fetch('/data/geo/world-land.geojson'),
      fetch('/data/geo/world-borders.geojson'),
    ]);

    if (!landResp.ok) {
      throw new Error(`Gagal memuat world-land.geojson (${landResp.status})`);
    }
    const landJson = (await landResp.json()) as RawGeoJsonCollection;
    const bordersJson = bordersResp.ok
      ? ((await bordersResp.json()) as RawGeoJsonCollection)
      : { features: [] };

    const landFeatures = landJson.features ?? [];
    const landMask = rasterizeLandMask(landFeatures);

    const polygons: PrebuiltPolygon[] = [];
    let maxRingVerts = 64;

    const pushPolygon = (rawRings: number[][][]) => {
      const builtRings: PrebuiltRing[] = [];
      for (let ri = 0; ri < rawRings.length; ri++) {
        const ring = buildRing(rawRings[ri], ri > 0);
        if (ring) {
          builtRings.push(ring);
          if (ring.count > maxRingVerts) maxRingVerts = ring.count;
        }
      }
      if (builtRings.length === 0) return;
      const outer = builtRings[0];
      const bounds = computeBoundingSphere(outer.xyz, outer.count);
      polygons.push({
        rings: builtRings,
        centerX: bounds.cx,
        centerY: bounds.cy,
        centerZ: bounds.cz,
        sinRadius: bounds.sinRadius,
        chordRadius: bounds.chordRadius,
      });
    };

    for (const ft of landFeatures) {
      const geom = ft.geometry;
      if (!geom || !geom.coordinates) continue;
      if (geom.type === 'Polygon') {
        pushPolygon(geom.coordinates as number[][][]);
      } else if (geom.type === 'MultiPolygon') {
        for (const poly of geom.coordinates as number[][][][]) {
          pushPolygon(poly);
        }
      }
    }

    const borders: PrebuiltLine[] = [];
    for (const ft of bordersJson.features ?? []) {
      const geom = ft.geometry;
      if (!geom || !geom.coordinates) continue;
      if (geom.type === 'LineString') {
        const line = buildLine(geom.coordinates as number[][]);
        if (line) {
          borders.push(line);
          if (line.count > maxRingVerts) maxRingVerts = line.count;
        }
      } else if (geom.type === 'MultiLineString') {
        for (const coords of geom.coordinates as number[][][]) {
          const line = buildLine(coords);
          if (line) {
            borders.push(line);
            if (line.count > maxRingVerts) maxRingVerts = line.count;
          }
        }
      }
    }

    return { polygons, borders, landMask, maxRingVerts };
  })().catch((err) => {
    cachedGeoPromise = null;
    throw err;
  });

  return cachedGeoPromise;
}

const VERT_SRC_GL2 = `#version 300 es
precision highp float;
in vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_SRC_GL2 = `#version 300 es
precision highp float;
uniform sampler2D u_globalTexA;
uniform sampler2D u_globalTexB;
uniform sampler2D u_overlayTexA;
uniform sampler2D u_overlayTexB;
uniform sampler2D u_lut;
uniform vec4 u_globalBbox;
uniform vec4 u_overlayBbox;
uniform vec2 u_centerPx;
uniform float u_radiusPx;
uniform float u_viewLonDeg;
uniform float u_viewSinLat;
uniform float u_viewCosLat;
uniform float u_globalMix;
uniform float u_overlayMix;
uniform float u_hasGlobal;
uniform float u_hasOverlay;
uniform float u_opacity;
uniform float u_hsMax;
uniform float u_contourStrength;
out vec4 fragColor;

void main() {
  vec2 p = (gl_FragCoord.xy - u_centerPx) / max(1.0, u_radiusPx);
  float r = length(p);
  vec3 spaceCol = vec3(0.02353, 0.03922, 0.06667); // #060A11

  if (r > 1.055) {
    fragColor = vec4(spaceCol, 1.0);
    return;
  }

  // Soft cyan atmospheric rim glow around sphere (r in [1.0, 1.055])
  float rimT = clamp((r - 1.0) / 0.055, 0.0, 1.0);
  float outerGlow = pow(1.0 - rimT, 2.6) * 0.56;
  vec3 glowCol = vec3(0.11, 0.68, 0.78);
  vec3 outsideCol = mix(spaceCol, glowCol, outerGlow);

  float aaPx = 1.25 / max(1.0, u_radiusPx);
  if (r > 1.0 + aaPx) {
    fragColor = vec4(outsideCol, 1.0);
    return;
  }

  float rClamped = min(r, 1.0);
  float sz = sqrt(max(0.0, 1.0 - rClamped * rClamped));

  // Inverse orthographic projection from (p.x, p.y, sz) and (centerLon, centerLat)
  float sinLat = clamp(sz * u_viewSinLat + p.y * u_viewCosLat, -1.0, 1.0);
  float latDeg = asin(sinLat) * 57.2957795131;
  float lonDenom = sz * u_viewCosLat - p.y * u_viewSinLat;
  float dLonRad = (abs(p.x) < 1e-6 && abs(lonDenom) < 1e-6) ? 0.0 : atan(p.x, lonDenom);
  float rawLon = u_viewLonDeg + dLonRad * 57.2957795131;
  float lonDeg = mod(rawLon + 180.0, 360.0) - 180.0;

  float gHs = 0.0;
  float gAlpha = 0.0;
  if (u_hasGlobal > 0.5) {
    float ug = (lonDeg - u_globalBbox.x) / max(1e-5, u_globalBbox.z - u_globalBbox.x);
    float vg = (u_globalBbox.w - latDeg) / max(1e-5, u_globalBbox.w - u_globalBbox.y);
    if (vg >= 0.0 && vg <= 1.0) {
      vec4 gA = texture(u_globalTexA, vec2(ug, vg));
      vec4 gB = texture(u_globalTexB, vec2(ug, vg));
      float gMask = mix(gA.a, gB.a, u_globalMix);
      if (gMask >= 0.15) {
        float wA = gA.a * (1.0 - u_globalMix);
        float wB = gB.a * u_globalMix;
        float wSum = max(wA + wB, 1e-4);
        gHs = clamp((gA.r * wA + gB.r * wB) / wSum, 0.0, 1.0);
        float latEdge = smoothstep(u_globalBbox.y, u_globalBbox.y + 2.5, latDeg) *
                        smoothstep(u_globalBbox.w, u_globalBbox.w - 2.5, latDeg);
        gAlpha = smoothstep(0.15, 0.65, gMask) * latEdge;
      }
    }
  }

  float oHs = 0.0;
  float oAlpha = 0.0;
  float feather = 0.0;
  bool inOverlay = (
    u_hasOverlay > 0.5 &&
    lonDeg >= u_overlayBbox.x && lonDeg <= u_overlayBbox.z &&
    latDeg >= u_overlayBbox.y && latDeg <= u_overlayBbox.w
  );
  if (inOverlay) {
    float uo = (lonDeg - u_overlayBbox.x) / max(1e-5, u_overlayBbox.z - u_overlayBbox.x);
    float vo = (u_overlayBbox.w - latDeg) / max(1e-5, u_overlayBbox.w - u_overlayBbox.y);
    float dLon = min(lonDeg - u_overlayBbox.x, u_overlayBbox.z - lonDeg);
    float dLat = min(latDeg - u_overlayBbox.y, u_overlayBbox.w - latDeg);
    feather = smoothstep(0.0, 2.0, min(dLon, dLat));
    vec4 oA = texture(u_overlayTexA, vec2(uo, vo));
    vec4 oB = texture(u_overlayTexB, vec2(uo, vo));
    float oMask = mix(oA.a, oB.a, u_overlayMix);
    if (oMask >= 0.15) {
      float wA = oA.a * (1.0 - u_overlayMix);
      float wB = oB.a * u_overlayMix;
      float wSum = max(wA + wB, 1e-4);
      oHs = clamp((oA.r * wA + oB.r * wB) / wSum, 0.0, 1.0);
      oAlpha = smoothstep(0.15, 0.65, oMask);
    }
  }

  float oWeight = inOverlay ? (u_hasGlobal > 0.5 ? feather : 1.0) : 0.0;
  float hsNorm = 0.0;
  float edgeAlpha = 0.0;
  if (oAlpha > 0.001 && gAlpha > 0.001) {
    hsNorm = mix(gHs, oHs, oWeight);
    edgeAlpha = mix(gAlpha, oAlpha, oWeight);
  } else if (oAlpha > 0.001) {
    hsNorm = oHs;
    edgeAlpha = (u_hasGlobal > 0.5) ? (oAlpha * oWeight) : oAlpha;
  } else if (gAlpha > 0.001) {
    hsNorm = gHs;
    edgeAlpha = inOverlay ? (gAlpha * (1.0 - oWeight)) : gAlpha;
  }

  float shade = 0.82 + 0.18 * sz;
  vec3 oceanBase = vec3(0.02745, 0.05098, 0.07843) * shade; // #070D14
  vec3 sphereCol = oceanBase;

  if (edgeAlpha > 0.004) {
    vec4 lut = texture(u_lut, vec2(hsNorm, 0.5));
    float hsMeters = hsNorm * u_hsMax;
    if (u_contourStrength > 0.0 && hsMeters > 0.25) {
      float f = abs(fract(hsMeters * 2.0) - 0.5);
      float fw = max(fwidth(hsMeters * 2.0), 0.02);
      float contour = 1.0 - smoothstep(0.0, fw * 1.15, f);
      lut.rgb *= (1.0 - u_contourStrength * contour);
    }
    vec3 waveCol = lut.rgb * shade;
    float wMix = clamp(lut.a * u_opacity * edgeAlpha, 0.0, 1.0);
    sphereCol = mix(oceanBase, waveCol, wMix);
  }

  float fresnel = pow(1.0 - sz, 3.2) * 0.16;
  sphereCol = mix(sphereCol, glowCol, fresnel);

  float insideMask = smoothstep(1.0 + aaPx, 1.0 - aaPx, r);
  vec3 finalCol = mix(outsideCol, sphereCol, insideMask);
  fragColor = vec4(finalCol, 1.0);
}`;

const VERT_SRC_GL1 = `
precision highp float;
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_SRC_GL1 = `
precision highp float;
uniform sampler2D u_globalTexA;
uniform sampler2D u_globalTexB;
uniform sampler2D u_overlayTexA;
uniform sampler2D u_overlayTexB;
uniform sampler2D u_lut;
uniform vec4 u_globalBbox;
uniform vec4 u_overlayBbox;
uniform vec2 u_centerPx;
uniform float u_radiusPx;
uniform float u_viewLonDeg;
uniform float u_viewSinLat;
uniform float u_viewCosLat;
uniform float u_globalMix;
uniform float u_overlayMix;
uniform float u_hasGlobal;
uniform float u_hasOverlay;
uniform float u_opacity;
uniform float u_hsMax;
uniform float u_contourStrength;

void main() {
  vec2 p = (gl_FragCoord.xy - u_centerPx) / max(1.0, u_radiusPx);
  float r = length(p);
  vec3 spaceCol = vec3(0.02353, 0.03922, 0.06667);

  if (r > 1.055) {
    gl_FragColor = vec4(spaceCol, 1.0);
    return;
  }

  float rimT = clamp((r - 1.0) / 0.055, 0.0, 1.0);
  float outerGlow = pow(1.0 - rimT, 2.6) * 0.56;
  vec3 glowCol = vec3(0.11, 0.68, 0.78);
  vec3 outsideCol = mix(spaceCol, glowCol, outerGlow);

  float aaPx = 1.25 / max(1.0, u_radiusPx);
  if (r > 1.0 + aaPx) {
    gl_FragColor = vec4(outsideCol, 1.0);
    return;
  }

  float rClamped = min(r, 1.0);
  float sz = sqrt(max(0.0, 1.0 - rClamped * rClamped));

  float sinLat = clamp(sz * u_viewSinLat + p.y * u_viewCosLat, -1.0, 1.0);
  float latDeg = asin(sinLat) * 57.2957795131;
  float lonDenom = sz * u_viewCosLat - p.y * u_viewSinLat;
  float dLonRad = (abs(p.x) < 1e-6 && abs(lonDenom) < 1e-6) ? 0.0 : atan(p.x, lonDenom);
  float rawLon = u_viewLonDeg + dLonRad * 57.2957795131;
  float lonDeg = mod(rawLon + 180.0, 360.0) - 180.0;

  float gHs = 0.0;
  float gAlpha = 0.0;
  if (u_hasGlobal > 0.5) {
    float ug = clamp((lonDeg - u_globalBbox.x) / max(1e-5, u_globalBbox.z - u_globalBbox.x), 0.0, 1.0);
    float vg = (u_globalBbox.w - latDeg) / max(1e-5, u_globalBbox.w - u_globalBbox.y);
    if (vg >= 0.0 && vg <= 1.0) {
      vec4 gA = texture2D(u_globalTexA, vec2(ug, vg));
      vec4 gB = texture2D(u_globalTexB, vec2(ug, vg));
      float gMask = mix(gA.a, gB.a, u_globalMix);
      if (gMask >= 0.15) {
        float wA = gA.a * (1.0 - u_globalMix);
        float wB = gB.a * u_globalMix;
        float wSum = max(wA + wB, 1e-4);
        gHs = clamp((gA.r * wA + gB.r * wB) / wSum, 0.0, 1.0);
        float latEdge = smoothstep(u_globalBbox.y, u_globalBbox.y + 2.5, latDeg) *
                        smoothstep(u_globalBbox.w, u_globalBbox.w - 2.5, latDeg);
        gAlpha = smoothstep(0.15, 0.65, gMask) * latEdge;
      }
    }
  }

  float oHs = 0.0;
  float oAlpha = 0.0;
  float feather = 0.0;
  bool inOverlay = (
    u_hasOverlay > 0.5 &&
    lonDeg >= u_overlayBbox.x && lonDeg <= u_overlayBbox.z &&
    latDeg >= u_overlayBbox.y && latDeg <= u_overlayBbox.w
  );
  if (inOverlay) {
    float uo = (lonDeg - u_overlayBbox.x) / max(1e-5, u_overlayBbox.z - u_overlayBbox.x);
    float vo = (u_overlayBbox.w - latDeg) / max(1e-5, u_overlayBbox.w - u_overlayBbox.y);
    float dLon = min(lonDeg - u_overlayBbox.x, u_overlayBbox.z - lonDeg);
    float dLat = min(latDeg - u_overlayBbox.y, u_overlayBbox.w - latDeg);
    feather = smoothstep(0.0, 2.0, min(dLon, dLat));
    vec4 oA = texture2D(u_overlayTexA, vec2(uo, vo));
    vec4 oB = texture2D(u_overlayTexB, vec2(uo, vo));
    float oMask = mix(oA.a, oB.a, u_overlayMix);
    if (oMask >= 0.15) {
      float wA = oA.a * (1.0 - u_overlayMix);
      float wB = oB.a * u_overlayMix;
      float wSum = max(wA + wB, 1e-4);
      oHs = clamp((oA.r * wA + oB.r * wB) / wSum, 0.0, 1.0);
      oAlpha = smoothstep(0.15, 0.65, oMask);
    }
  }

  float oWeight = inOverlay ? (u_hasGlobal > 0.5 ? feather : 1.0) : 0.0;
  float hsNorm = 0.0;
  float edgeAlpha = 0.0;
  if (oAlpha > 0.001 && gAlpha > 0.001) {
    hsNorm = mix(gHs, oHs, oWeight);
    edgeAlpha = mix(gAlpha, oAlpha, oWeight);
  } else if (oAlpha > 0.001) {
    hsNorm = oHs;
    edgeAlpha = (u_hasGlobal > 0.5) ? (oAlpha * oWeight) : oAlpha;
  } else if (gAlpha > 0.001) {
    hsNorm = gHs;
    edgeAlpha = inOverlay ? (gAlpha * (1.0 - oWeight)) : gAlpha;
  }

  float shade = 0.82 + 0.18 * sz;
  vec3 oceanBase = vec3(0.02745, 0.05098, 0.07843) * shade;
  vec3 sphereCol = oceanBase;

  if (edgeAlpha > 0.004) {
    vec4 lut = texture2D(u_lut, vec2(hsNorm, 0.5));
    float hsMeters = hsNorm * u_hsMax;
    if (u_contourStrength > 0.0 && hsMeters > 0.25) {
      float f = abs(fract(hsMeters * 2.0) - 0.5);
      float contour = 1.0 - smoothstep(0.0, 0.045, f);
      lut.rgb *= (1.0 - u_contourStrength * contour);
    }
    vec3 waveCol = lut.rgb * shade;
    float wMix = clamp(lut.a * u_opacity * edgeAlpha, 0.0, 1.0);
    sphereCol = mix(oceanBase, waveCol, wMix);
  }

  float fresnel = pow(1.0 - sz, 3.2) * 0.16;
  sphereCol = mix(sphereCol, glowCol, fresnel);

  float insideMask = smoothstep(1.0 + aaPx, 1.0 - aaPx, r);
  vec3 finalCol = mix(outsideCol, sphereCol, insideMask);
  gl_FragColor = vec4(finalCol, 1.0);
}`;

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Gagal membuat shader WebGL bola dunia.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Kompilasi shader bola dunia gagal: ${info}`);
  }
  return shader;
}

function boxesOverlap(a: RectBox, b: RectBox, pad = 6): boolean {
  return !(
    a.x + a.w + pad < b.x ||
    b.x + b.w + pad < a.x ||
    a.y + a.h + pad < b.y ||
    b.y + b.h + pad < a.y
  );
}

export class OrthographicGlobe {
  private readonly container: HTMLElement;
  private readonly miniMode: boolean;

  private readonly glCanvas: HTMLCanvasElement;
  private readonly streamCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly streamCtx: CanvasRenderingContext2D | null;
  private readonly overlayCtx: CanvasRenderingContext2D | null;
  private compositeCanvas: HTMLCanvasElement | null = null;
  private compositeCtx: CanvasRenderingContext2D | null = null;

  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private isWebGL2 = false;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private aPosLoc = -1;

  private uGlobalTexALoc: WebGLUniformLocation | null = null;
  private uGlobalTexBLoc: WebGLUniformLocation | null = null;
  private uOverlayTexALoc: WebGLUniformLocation | null = null;
  private uOverlayTexBLoc: WebGLUniformLocation | null = null;
  private uLutLoc: WebGLUniformLocation | null = null;
  private uGlobalBboxLoc: WebGLUniformLocation | null = null;
  private uOverlayBboxLoc: WebGLUniformLocation | null = null;
  private uCenterPxLoc: WebGLUniformLocation | null = null;
  private uRadiusPxLoc: WebGLUniformLocation | null = null;
  private uViewLonDegLoc: WebGLUniformLocation | null = null;
  private uViewSinLatLoc: WebGLUniformLocation | null = null;
  private uViewCosLatLoc: WebGLUniformLocation | null = null;
  private uGlobalMixLoc: WebGLUniformLocation | null = null;
  private uOverlayMixLoc: WebGLUniformLocation | null = null;
  private uHasGlobalLoc: WebGLUniformLocation | null = null;
  private uHasOverlayLoc: WebGLUniformLocation | null = null;
  private uOpacityLoc: WebGLUniformLocation | null = null;
  private uHsMaxLoc: WebGLUniformLocation | null = null;
  private uContourLoc: WebGLUniformLocation | null = null;

  private lutBroadcastTex: WebGLTexture | null = null;
  private lutCrameriTex: WebGLTexture | null = null;
  private dummyEmptyTex: WebGLTexture | null = null;

  private globalSlot: RegionSlotState = createEmptySlot('global');
  private overlaySlot: RegionSlotState = createEmptySlot('overlay');
  private overlayCpuCache = new Map<string, (CpuFrameData | null)[]>();

  private decodeCanvas: HTMLCanvasElement | null = null;
  private decodeCtx: CanvasRenderingContext2D | null = null;

  private centerLon: number;
  private centerLat: number;
  private zoom: number;
  private autoRotateDegPerSec: number;

  private currentFrame = 0;
  private opacity = WAVE_OPACITY_ACT1;
  private palette: WavePaletteMode = 'broadcast';
  private hsMax: number;
  private tpMax: number;

  private cssW = 1;
  private cssH = 1;
  private pxW = 1;
  private pxH = 1;
  private dpr = 1;

  private geoAssets: GeoAssets | null = null;
  private scratchRx = new Float64Array(64);
  private scratchRy = new Float64Array(64);
  private scratchRz = new Float64Array(64);

  // Streamline particles in geographic space
  private streamlinesEnabled = false;
  private readonly particleCount: number;
  private readonly pLon: Float32Array;
  private readonly pLat: Float32Array;
  private readonly pAge: Float32Array;
  private readonly pMaxAge: Float32Array;
  private particlesSeeded = false;

  // Act 2 coastal ribbons & pills
  private act2Active = false;
  private corridors: CoastalPeakCorridor[] = [];
  private unit: UnitSystem = 'm';
  private placedPills: PlacedPill[] = [];
  private opacityAnim: { start: number; target: number; t0: number; durationMs: number } | null =
    null;

  // Interaction & animation state
  private activePointers = new Map<number, { x: number; y: number }>();
  private dragStartDist = 0;
  private dragLastTs = 0;
  private isDragging = false;
  private pinchStartDist = 0;
  private pinchStartZoom = 1.0;
  private velLon = 0;
  private velLat = 0;
  private flyAnim: FlyAnimation | null = null;

  private glDirty = true;
  private overlayDirty = true;
  private rafId: number | null = null;
  private lastTickTs = 0;
  private destroyed = false;

  private resizeObserver: ResizeObserver | null = null;

  private onHoverCb?: GlobeOptions['onHover'];
  private onClickCb?: GlobeOptions['onClick'];
  private onViewChangeCb?: GlobeOptions['onViewChange'];
  private onProgressCb?: GlobeOptions['onProgress'];
  private onFirstFrameCb?: GlobeOptions['onFirstFrame'];
  private onSelectCorridorCb?: GlobeOptions['onSelectCorridor'];

  constructor(options: GlobeOptions) {
    this.container = options.container;
    this.miniMode = Boolean(options.miniMode);
    this.centerLon = wrapLon180(options.initialCenter?.[0] ?? DEFAULT_CENTER[0]);
    this.centerLat = clamp(options.initialCenter?.[1] ?? DEFAULT_CENTER[1], MIN_LAT, MAX_LAT);
    this.zoom = clamp(options.initialZoom ?? DEFAULT_ZOOM, MIN_ZOOM, MAX_ZOOM);
    this.autoRotateDegPerSec = options.autoRotateDegPerSec ?? (this.miniMode ? 2.2 : 0);
    this.hsMax = options.hsMax ?? DEFAULT_HS_MAX;
    this.tpMax = options.tpMax ?? DEFAULT_TP_MAX;

    this.onHoverCb = options.onHover;
    this.onClickCb = options.onClick;
    this.onViewChangeCb = options.onViewChange;
    this.onProgressCb = options.onProgress;
    this.onFirstFrameCb = options.onFirstFrame;
    this.onSelectCorridorCb = options.onSelectCorridor;

    this.particleCount = this.miniMode ? PARTICLE_COUNT_MINI : PARTICLE_COUNT_FULL;
    this.pLon = new Float32Array(this.particleCount);
    this.pLat = new Float32Array(this.particleCount);
    this.pAge = new Float32Array(this.particleCount);
    this.pMaxAge = new Float32Array(this.particleCount);

    if (typeof window !== 'undefined' && getComputedStyle(this.container).position === 'static') {
      this.container.style.position = 'relative';
    }

    this.glCanvas = this.createStackedCanvas('globe-gl', 1, 'Bola dunia gelombang laut');
    this.streamCanvas = this.createStackedCanvas('globe-streamlines', 2);
    this.overlayCanvas = this.createStackedCanvas(
      'globe-overlay',
      3,
      'Bola dunia prakiraan gelombang laut interaktif'
    );
    this.overlayCanvas.style.touchAction = this.miniMode ? 'pan-y' : 'none';

    this.streamCtx = this.streamCanvas.getContext('2d');
    this.overlayCtx = this.overlayCanvas.getContext('2d');

    this.container.appendChild(this.glCanvas);
    this.container.appendChild(this.streamCanvas);
    this.container.appendChild(this.overlayCanvas);

    this.initWebGL();
    this.resize();
    this.bindEvents();

    // Begin fetching vector coastlines/borders once into module cache
    void loadGeoAssets()
      .then((assets) => {
        if (this.destroyed) return;
        this.geoAssets = assets;
        if (this.scratchRx.length < assets.maxRingVerts) {
          this.scratchRx = new Float64Array(assets.maxRingVerts);
          this.scratchRy = new Float64Array(assets.maxRingVerts);
          this.scratchRz = new Float64Array(assets.maxRingVerts);
        }
        this.overlayDirty = true;
        if (this.streamlinesEnabled && !this.particlesSeeded) {
          this.seedAllParticles();
        }
        this.renderNow();
      })
      .catch(() => undefined);

    this.renderNow();
    this.ensureLoopRunning();
  }

  private createStackedCanvas(
    className: string,
    zIndex: number,
    ariaLabel?: string
  ): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.className = className;
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.zIndex = String(zIndex);
    if (ariaLabel) {
      canvas.setAttribute('aria-label', ariaLabel);
    } else {
      canvas.setAttribute('aria-hidden', 'true');
    }
    return canvas;
  }

  private initWebGL(): void {
    const ctxOpts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    };

    const gl2 = this.glCanvas.getContext('webgl2', ctxOpts) as WebGL2RenderingContext | null;
    const gl = gl2 ?? (this.glCanvas.getContext('webgl', ctxOpts) as WebGLRenderingContext | null);
    if (!gl) return;

    this.gl = gl;
    this.isWebGL2 = Boolean(gl2);

    const vs = compileShader(gl, gl.VERTEX_SHADER, this.isWebGL2 ? VERT_SRC_GL2 : VERT_SRC_GL1);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, this.isWebGL2 ? FRAG_SRC_GL2 : FRAG_SRC_GL1);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Gagal membuat program WebGL bola dunia.');
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || 'Unknown link error';
      gl.deleteProgram(program);
      throw new Error(`Tautan shader bola dunia gagal: ${info}`);
    }

    this.program = program;
    this.aPosLoc = gl.getAttribLocation(program, 'a_pos');
    this.uGlobalTexALoc = gl.getUniformLocation(program, 'u_globalTexA');
    this.uGlobalTexBLoc = gl.getUniformLocation(program, 'u_globalTexB');
    this.uOverlayTexALoc = gl.getUniformLocation(program, 'u_overlayTexA');
    this.uOverlayTexBLoc = gl.getUniformLocation(program, 'u_overlayTexB');
    this.uLutLoc = gl.getUniformLocation(program, 'u_lut');
    this.uGlobalBboxLoc = gl.getUniformLocation(program, 'u_globalBbox');
    this.uOverlayBboxLoc = gl.getUniformLocation(program, 'u_overlayBbox');
    this.uCenterPxLoc = gl.getUniformLocation(program, 'u_centerPx');
    this.uRadiusPxLoc = gl.getUniformLocation(program, 'u_radiusPx');
    this.uViewLonDegLoc = gl.getUniformLocation(program, 'u_viewLonDeg');
    this.uViewSinLatLoc = gl.getUniformLocation(program, 'u_viewSinLat');
    this.uViewCosLatLoc = gl.getUniformLocation(program, 'u_viewCosLat');
    this.uGlobalMixLoc = gl.getUniformLocation(program, 'u_globalMix');
    this.uOverlayMixLoc = gl.getUniformLocation(program, 'u_overlayMix');
    this.uHasGlobalLoc = gl.getUniformLocation(program, 'u_hasGlobal');
    this.uHasOverlayLoc = gl.getUniformLocation(program, 'u_hasOverlay');
    this.uOpacityLoc = gl.getUniformLocation(program, 'u_opacity');
    this.uHsMaxLoc = gl.getUniformLocation(program, 'u_hsMax');
    this.uContourLoc = gl.getUniformLocation(program, 'u_contourStrength');

    const quadVerts = new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1,
    ]);
    this.vertexBuffer = gl.createBuffer();
    if (this.isWebGL2) {
      const gl2Ctx = gl as WebGL2RenderingContext;
      this.vao = gl2Ctx.createVertexArray();
      gl2Ctx.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
      if (this.aPosLoc >= 0) {
        gl.enableVertexAttribArray(this.aPosLoc);
        gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);
      }
      gl2Ctx.bindVertexArray(null);
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    }

    this.lutBroadcastTex = this.createLutTexture(
      gl,
      buildLutPixels(buildStops(BROADCAST_STOPS_METERS, this.hsMax))
    );
    this.lutCrameriTex = this.createLutTexture(
      gl,
      buildLutPixels(buildStops(CRAMERI_STOPS_PERCENT, 1.0))
    );
    this.dummyEmptyTex = this.createDummyEmptyTexture(gl);
  }

  private getSphereMetrics(): { cx: number; cy: number; radiusCss: number } {
    const cx = this.cssW * 0.5;
    const cy = this.cssH * 0.5;
    const ratio = this.miniMode ? MINI_BASE_RADIUS_RATIO : BASE_RADIUS_RATIO;
    const baseRadius = Math.max(1, Math.min(this.cssW, this.cssH) * ratio);
    return { cx, cy, radiusCss: baseRadius * this.zoom };
  }

  resize(): void {
    if (this.destroyed) return;
    const nextW = Math.max(1, this.container.clientWidth || 320);
    const nextH = Math.max(1, this.container.clientHeight || 320);
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.max(1, Math.round(nextW * nextDpr));
    const targetH = Math.max(1, Math.round(nextH * nextDpr));

    const sizeChanged =
      this.cssW !== nextW ||
      this.cssH !== nextH ||
      this.pxW !== targetW ||
      this.pxH !== targetH;

    this.cssW = nextW;
    this.cssH = nextH;
    this.dpr = nextDpr;
    this.pxW = targetW;
    this.pxH = targetH;

    for (const c of [this.glCanvas, this.streamCanvas, this.overlayCanvas]) {
      if (c.width !== targetW || c.height !== targetH) {
        c.width = targetW;
        c.height = targetH;
      }
    }

    if (this.streamCtx) {
      this.streamCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    if (this.overlayCtx) {
      this.overlayCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    if (this.gl) {
      this.gl.viewport(0, 0, targetW, targetH);
    }

    if (sizeChanged) {
      this.glDirty = true;
      this.overlayDirty = true;
      if (this.streamlinesEnabled) {
        this.clearStreamCanvas();
        this.seedAllParticles();
      }
      this.renderNow();
    }
  }

  setLimits(hsMax: number, tpMax: number): void {
    if (Number.isFinite(hsMax) && hsMax > 0) this.hsMax = hsMax;
    if (Number.isFinite(tpMax) && tpMax > 0) this.tpMax = tpMax;
    if (this.gl && this.lutBroadcastTex) {
      this.gl.deleteTexture(this.lutBroadcastTex);
      this.lutBroadcastTex = this.createLutTexture(
        this.gl,
        buildLutPixels(buildStops(BROADCAST_STOPS_METERS, this.hsMax))
      );
      this.glDirty = true;
      this.renderNow();
    }
  }

  setGlobalRegion(meta: WaveRegionMeta): void {
    if (isSameRegionMeta(this.globalSlot.meta, meta)) return;

    this.cancelSlotLoading(this.globalSlot);
    if (this.gl) {
      this.clearSlotGlTextures(this.gl, this.globalSlot);
    }

    this.globalSlot.meta = meta;
    this.globalSlot.firstFrameNotified = false;
    this.globalSlot.glTextures = new Array<WebGLTexture | null>(meta.frameCount).fill(null);
    this.globalSlot.bboxVec.set(meta.bbox);

    if (this.globalSlot.frames.length !== meta.frameCount) {
      this.globalSlot.frames = new Array<CpuFrameData | null>(meta.frameCount).fill(null);
    }

    this.syncCachedFramesToGpu(this.globalSlot);
    this.startSlotLoad(this.globalSlot);
    this.glDirty = true;
    this.renderNow();
  }

  setOverlayRegion(meta: WaveRegionMeta | null): void {
    if (!meta) {
      if (!this.overlaySlot.meta) return;
      this.cancelSlotLoading(this.overlaySlot);
      if (this.gl) {
        this.clearSlotGlTextures(this.gl, this.overlaySlot);
      }
      this.overlaySlot.meta = null;
      this.overlaySlot.frames = [];
      this.overlaySlot.glTextures = [];
      this.overlaySlot.loadedCount = 0;
      this.overlaySlot.firstFrameNotified = false;
      this.overlaySlot.bboxVec.fill(0);
      this.emitProgress();
      this.glDirty = true;
      this.renderNow();
      return;
    }

    if (isSameRegionMeta(this.overlaySlot.meta, meta)) {
      this.emitProgress();
      return;
    }

    this.cancelSlotLoading(this.overlaySlot);
    if (this.gl) {
      this.clearSlotGlTextures(this.gl, this.overlaySlot);
    }

    this.overlaySlot.meta = meta;
    this.overlaySlot.firstFrameNotified = false;
    this.overlaySlot.glTextures = new Array<WebGLTexture | null>(meta.frameCount).fill(null);
    this.overlaySlot.bboxVec.set(meta.bbox);

    let frames = this.overlayCpuCache.get(meta.key);
    if (!frames || frames.length !== meta.frameCount) {
      frames = new Array<CpuFrameData | null>(meta.frameCount).fill(null);
      if (this.overlayCpuCache.size >= 2) {
        const oldestKey = this.overlayCpuCache.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== meta.key) {
          this.overlayCpuCache.delete(oldestKey);
        }
      }
      this.overlayCpuCache.set(meta.key, frames);
    }
    this.overlaySlot.frames = frames;

    const activeCount = this.getPrimaryFrameCount();
    if (activeCount > 0) {
      this.currentFrame = clamp(this.currentFrame, 0, activeCount - 1);
    }

    this.syncCachedFramesToGpu(this.overlaySlot);
    this.startSlotLoad(this.overlaySlot);
    this.glDirty = true;
    this.renderNow();
  }

  setRegion(meta: WaveRegionMeta): void {
    if (meta.key === 'global') {
      this.setGlobalRegion(meta);
      this.setOverlayRegion(null);
    } else {
      this.setOverlayRegion(meta);
    }
  }

  setFrame(frameFloat: number): void {
    const primaryCount = this.getPrimaryFrameCount();
    if (primaryCount <= 0) {
      this.currentFrame = Math.max(0, frameFloat);
      return;
    }

    const maxIdx = Math.max(0, primaryCount - 1);
    this.currentFrame = clamp(frameFloat, 0, maxIdx);

    if (this.overlaySlot.meta) {
      const f = this.resolveSlotFrame(this.overlaySlot, this.currentFrame);
      const f0 = Math.floor(f);
      const f1 = Math.min(this.overlaySlot.meta.frameCount - 1, f0 + 1);
      this.prioritizeSlotFrame(this.overlaySlot, f1);
      this.prioritizeSlotFrame(this.overlaySlot, f0);
    }

    if (this.globalSlot.meta) {
      const f = this.resolveSlotFrame(this.globalSlot, this.currentFrame);
      const f0 = Math.floor(f);
      const f1 = Math.min(this.globalSlot.meta.frameCount - 1, f0 + 1);
      this.prioritizeSlotFrame(this.globalSlot, f1);
      this.prioritizeSlotFrame(this.globalSlot, f0);
    }

    this.glDirty = true;
    this.renderGL();
  }

  getFrame(): number {
    return this.currentFrame;
  }

  setOpacity(opacity: number): void {
    this.opacity = clamp(opacity, 0, 1);
    this.glDirty = true;
    this.renderGL();
  }

  getOpacity(): number {
    return this.opacity;
  }

  setPalette(mode: WavePaletteMode): void {
    if (this.palette === mode) return;
    this.palette = mode;
    this.glDirty = true;
    this.renderGL();
  }

  getPalette(): WavePaletteMode {
    return this.palette;
  }

  getLoadProgress(): { loaded: number; total: number } {
    const activeSlot = this.overlaySlot.meta ? this.overlaySlot : this.globalSlot;
    return {
      loaded: activeSlot.loadedCount,
      total: activeSlot.meta?.frameCount ?? 0,
    };
  }

  setView(lon: number, lat: number, zoom?: number): void {
    this.flyAnim = null;
    this.velLon = 0;
    this.velLat = 0;
    this.centerLon = wrapLon180(lon);
    this.centerLat = clamp(lat, MIN_LAT, MAX_LAT);
    if (zoom !== undefined && Number.isFinite(zoom)) {
      this.zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    }
    this.glDirty = true;
    this.overlayDirty = true;
    if (this.streamlinesEnabled) {
      this.clearStreamCanvas();
      this.seedAllParticles();
    }
    this.onViewChangeCb?.(this.getView());
    this.renderNow();
  }

  flyTo(opts: { center: [number, number]; zoom?: number; duration?: number }): void {
    const targetLon = wrapLon180(opts.center[0]);
    const targetLat = clamp(opts.center[1], MIN_LAT, MAX_LAT);
    const targetZoom = clamp(opts.zoom ?? this.zoom, MIN_ZOOM, MAX_ZOOM);
    const durationMs = opts.duration ?? 900;

    this.velLon = 0;
    this.velLat = 0;

    if (durationMs <= 16) {
      this.setView(targetLon, targetLat, targetZoom);
      return;
    }

    this.flyAnim = {
      startLon: this.centerLon,
      startLat: this.centerLat,
      startZoom: this.zoom,
      deltaLon: shortestLonDeltaDeg(this.centerLon, targetLon),
      deltaLat: targetLat - this.centerLat,
      deltaZoom: targetZoom - this.zoom,
      startTime: performance.now(),
      durationMs,
    };

    if (this.streamlinesEnabled) {
      this.clearStreamCanvas();
    }
    this.ensureLoopRunning();
  }

  getView(): { lon: number; lat: number; zoom: number } {
    return { lon: this.centerLon, lat: this.centerLat, zoom: this.zoom };
  }

  setZoom(zoom: number): void {
    this.setView(this.centerLon, this.centerLat, zoom);
  }

  zoomIn(): void {
    this.flyTo({ center: [this.centerLon, this.centerLat], zoom: this.zoom * 1.32, duration: 280 });
  }

  zoomOut(): void {
    this.flyTo({ center: [this.centerLon, this.centerLat], zoom: this.zoom / 1.32, duration: 280 });
  }

  setAutoRotate(degPerSec: number): void {
    this.autoRotateDegPerSec = Number.isFinite(degPerSec) ? degPerSec : 0;
    if (Math.abs(this.autoRotateDegPerSec) > 1e-4) {
      this.ensureLoopRunning();
    }
  }

  setStreamlinesEnabled(enabled: boolean): void {
    if (this.streamlinesEnabled === enabled) return;
    this.streamlinesEnabled = enabled;
    if (enabled) {
      this.clearStreamCanvas();
      this.seedAllParticles();
      this.ensureLoopRunning();
    } else {
      this.clearStreamCanvas();
    }
  }

  setParticlesEnabled(enabled: boolean): void {
    this.setStreamlinesEnabled(enabled);
  }

  isStreamlinesEnabled(): boolean {
    return this.streamlinesEnabled;
  }

  setCorridors(
    corridors: CoastalPeakCorridor[],
    active: boolean,
    unit: UnitSystem = this.unit,
    immediate = false
  ): void {
    this.corridors = active ? corridors : [];
    this.act2Active = active;
    this.unit = unit;

    const targetOpacity = active ? WAVE_OPACITY_ACT2 : WAVE_OPACITY_ACT1;
    const duration = active ? ACT2_FADE_IN_MS : ACT2_FADE_OUT_MS;
    if (immediate || Math.abs(this.opacity - targetOpacity) < 1e-3) {
      this.opacityAnim = null;
      this.opacity = targetOpacity;
      this.glDirty = true;
    } else {
      this.opacityAnim = {
        start: this.opacity,
        target: targetOpacity,
        t0: performance.now(),
        durationMs: duration,
      };
      this.ensureLoopRunning();
    }

    this.overlayDirty = true;
    this.renderNow();
  }

  setUnit(unit: UnitSystem): void {
    if (this.unit === unit) return;
    this.unit = unit;
    if (this.act2Active) {
      this.overlayDirty = true;
      this.renderOverlay();
    }
  }

  setOnSelectCorridor(cb: ((corridor: CoastalPeakCorridor) => void) | null): void {
    this.onSelectCorridorCb = cb ?? undefined;
  }

  isLand(lon: number, lat: number): boolean {
    if (!this.geoAssets) return false;
    const wrapped = wrapLon180(lon);
    const clampedLat = clamp(lat, -89.999, 89.999);
    const x = Math.min(
      LAND_MASK_W - 1,
      Math.max(0, Math.floor(((wrapped + 180) / 360) * LAND_MASK_W))
    );
    const y = Math.min(
      LAND_MASK_H - 1,
      Math.max(0, Math.floor(((90 - clampedLat) / 180) * LAND_MASK_H))
    );
    return this.geoAssets.landMask[y * LAND_MASK_W + x] === 1;
  }

  project(lonLat: [number, number]): { x: number; y: number } | null {
    const lonRad = lonLat[0] * DEG2RAD;
    const latRad = lonLat[1] * DEG2RAD;
    const lon0Rad = this.centerLon * DEG2RAD;
    const lat0Rad = this.centerLat * DEG2RAD;

    const dLon = lonRad - lon0Rad;
    const cLat = Math.cos(latRad);
    const sLat = Math.sin(latRad);
    const cLat0 = Math.cos(lat0Rad);
    const sLat0 = Math.sin(lat0Rad);
    const cosDLon = Math.cos(dLon);

    const rz = sLat0 * sLat + cLat0 * cLat * cosDLon;
    if (rz < 0) return null;

    const rx = cLat * Math.sin(dLon);
    const ry = cLat0 * sLat - sLat0 * cLat * cosDLon;
    const { cx, cy, radiusCss } = this.getSphereMetrics();
    return {
      x: cx + rx * radiusCss,
      y: cy - ry * radiusCss,
    };
  }

  unproject(x: number, y: number): { lon: number; lat: number } | null {
    const { cx, cy, radiusCss } = this.getSphereMetrics();
    const nx = (x - cx) / radiusCss;
    const ny = (cy - y) / radiusCss;
    const r2 = nx * nx + ny * ny;
    if (r2 > 1.0) return null;

    const sz = Math.sqrt(Math.max(0, 1.0 - r2));
    const lat0Rad = this.centerLat * DEG2RAD;
    const sinLat0 = Math.sin(lat0Rad);
    const cosLat0 = Math.cos(lat0Rad);

    const sinLat = clamp(sz * sinLat0 + ny * cosLat0, -1, 1);
    const lat = Math.asin(sinLat) * RAD2DEG;
    const denom = sz * cosLat0 - ny * sinLat0;
    const dLonRad = Math.abs(nx) < 1e-8 && Math.abs(denom) < 1e-8 ? 0 : Math.atan2(nx, denom);
    const lon = wrapLon180(this.centerLon + dLonRad * RAD2DEG);
    return { lon, lat };
  }

  sampleAt(lon: number, lat: number, frameFloat?: number): WaveSample | null {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const wrappedLon = wrapLon180(lon);
    const refFrame = frameFloat ?? this.currentFrame;

    let overlaySample: WaveSample | null = null;
    let feather = 0;
    let inOverlay = false;

    if (this.overlaySlot.meta) {
      const [lonMin, latMin, lonMax, latMax] = this.overlaySlot.meta.bbox;
      if (wrappedLon >= lonMin && wrappedLon <= lonMax && lat >= latMin && lat <= latMax) {
        inOverlay = true;
        const dLon = Math.min(wrappedLon - lonMin, lonMax - wrappedLon);
        const dLat = Math.min(lat - latMin, latMax - lat);
        const minEdge = Math.min(dLon, dLat);
        feather = minEdge <= 0 ? 0 : minEdge >= 2.0 ? 1 : (minEdge / 2.0) * (minEdge / 2.0) * (3 - 2 * (minEdge / 2.0));
        const overlayFrame = this.resolveSlotFrame(this.overlaySlot, refFrame);
        overlaySample = this.sampleSlotAt(this.overlaySlot, wrappedLon, lat, overlayFrame);
      }
    }

    let globalSample: WaveSample | null = null;
    if (this.globalSlot.meta) {
      const [lonMin, latMin, lonMax, latMax] = this.globalSlot.meta.bbox;
      if (wrappedLon >= lonMin && wrappedLon <= lonMax && lat >= latMin && lat <= latMax) {
        const globalFrame = this.resolveSlotFrame(this.globalSlot, refFrame);
        globalSample = this.sampleSlotAt(this.globalSlot, wrappedLon, lat, globalFrame);
      }
    }

    const hasGlobal = Boolean(this.globalSlot.meta);
    const oWeight = inOverlay ? (hasGlobal ? feather : 1.0) : 0.0;

    if (overlaySample?.isOcean && globalSample?.isOcean) {
      return this.blendSamples(globalSample, overlaySample, oWeight);
    }
    if (overlaySample?.isOcean) {
      return !hasGlobal || oWeight > 0.15 ? overlaySample : { hs: 0, tp: 0, dir: 0, isOcean: false };
    }
    if (globalSample?.isOcean) {
      return inOverlay && oWeight >= 0.85 ? { hs: 0, tp: 0, dir: 0, isOcean: false } : globalSample;
    }
    if (overlaySample || globalSample) {
      return { hs: 0, tp: 0, dir: 0, isOcean: false };
    }
    return null;
  }

  getCompositeCanvas(): HTMLCanvasElement {
    this.renderNow();

    if (!this.compositeCanvas) {
      this.compositeCanvas = document.createElement('canvas');
      this.compositeCtx = this.compositeCanvas.getContext('2d');
    }
    const w = Math.max(1, this.pxW);
    const h = Math.max(1, this.pxH);
    if (this.compositeCanvas.width !== w || this.compositeCanvas.height !== h) {
      this.compositeCanvas.width = w;
      this.compositeCanvas.height = h;
    }

    const ctx = this.compositeCtx;
    if (ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (this.glCanvas.width > 0 && this.glCanvas.height > 0) {
        ctx.drawImage(this.glCanvas, 0, 0, w, h);
      }
      if (
        this.streamlinesEnabled &&
        this.streamCanvas.width > 0 &&
        this.streamCanvas.height > 0
      ) {
        ctx.globalAlpha = this.act2Active ? 0.34 : 1.0;
        ctx.drawImage(this.streamCanvas, 0, 0, w, h);
        ctx.globalAlpha = 1.0;
      }
      if (this.overlayCanvas.width > 0 && this.overlayCanvas.height > 0) {
        ctx.drawImage(this.overlayCanvas, 0, 0, w, h);
      }
      ctx.restore();
    }
    return this.compositeCanvas;
  }

  getCanvas(): HTMLCanvasElement {
    return this.getCompositeCanvas();
  }

  renderNow(): void {
    if (this.destroyed) return;
    if (this.glDirty) {
      this.renderGL();
    }
    if (this.overlayDirty) {
      this.renderOverlay();
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindEvents();

    this.cancelSlotLoading(this.globalSlot);
    this.cancelSlotLoading(this.overlaySlot);
    if (this.gl) {
      this.clearSlotGlTextures(this.gl, this.globalSlot);
      this.clearSlotGlTextures(this.gl, this.overlaySlot);
      if (this.lutBroadcastTex) this.gl.deleteTexture(this.lutBroadcastTex);
      if (this.lutCrameriTex) this.gl.deleteTexture(this.lutCrameriTex);
      if (this.dummyEmptyTex) this.gl.deleteTexture(this.dummyEmptyTex);
      if (this.vertexBuffer) this.gl.deleteBuffer(this.vertexBuffer);
      if (this.vao && this.isWebGL2) {
        (this.gl as WebGL2RenderingContext).deleteVertexArray(this.vao);
      }
      if (this.program) this.gl.deleteProgram(this.program);
    }

    this.globalSlot.frames = [];
    this.overlaySlot.frames = [];
    this.overlayCpuCache.clear();
    this.gl = null;
    this.program = null;
    this.vao = null;
    this.vertexBuffer = null;
    this.lutBroadcastTex = null;
    this.lutCrameriTex = null;
    this.dummyEmptyTex = null;

    this.glCanvas.remove();
    this.streamCanvas.remove();
    this.overlayCanvas.remove();
  }

  // ---------------------------------------------------------------------------
  // Event Binding & Interactive Camera Control
  // ---------------------------------------------------------------------------

  private readonly handlePointerDown = (ev: PointerEvent): void => {
    if (this.destroyed || ev.button > 0) return;
    if (!this.miniMode || ev.pointerType === 'mouse') {
      try {
        this.overlayCanvas.setPointerCapture?.(ev.pointerId);
      } catch {
        // Ignore if pointerId is not an active hardware pointer
      }
    }
    this.activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    this.flyAnim = null;
    this.velLon = 0;
    this.velLat = 0;

    if (this.activePointers.size === 1) {
      this.isDragging = true;
      this.dragStartDist = 0;
      this.dragLastTs = performance.now();
      this.overlayCanvas.style.cursor = 'grabbing';
    } else if (this.activePointers.size === 2) {
      const pts = Array.from(this.activePointers.values());
      this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      this.pinchStartZoom = this.zoom;
      this.isDragging = false;
    }
  };

  private readonly handlePointerMove = (ev: PointerEvent): void => {
    if (this.destroyed) return;
    const prev = this.activePointers.get(ev.pointerId);

    if (this.activePointers.size === 2 && prev) {
      this.activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const pts = Array.from(this.activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (this.pinchStartDist > 8 && dist > 8) {
        const nextZoom = clamp(
          this.pinchStartZoom * (dist / this.pinchStartDist),
          MIN_ZOOM,
          MAX_ZOOM
        );
        if (Math.abs(nextZoom - this.zoom) > 1e-4) {
          this.zoom = nextZoom;
          this.glDirty = true;
          this.overlayDirty = true;
          this.clearStreamCanvas();
          this.renderNow();
          this.onViewChangeCb?.(this.getView());
        }
      }
      return;
    }

    if (this.isDragging && prev) {
      const dx = ev.clientX - prev.x;
      const dy = ev.clientY - prev.y;
      this.activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      this.dragStartDist += Math.hypot(dx, dy);

      const { radiusCss } = this.getSphereMetrics();
      const degPerPx = RAD2DEG / Math.max(1, radiusCss);
      const latScale = Math.max(0.32, Math.cos(this.centerLat * DEG2RAD));
      const dLon = (-dx * degPerPx) / latScale;
      const dLat = dy * degPerPx;

      this.centerLon = wrapLon180(this.centerLon + dLon);
      this.centerLat = clamp(this.centerLat + dLat, MIN_LAT, MAX_LAT);

      const now = performance.now();
      const dtFrames = Math.max(0.4, (now - this.dragLastTs) / 16.667);
      this.dragLastTs = now;
      this.velLon = this.velLon * 0.45 + (dLon / dtFrames) * 0.55;
      this.velLat = this.velLat * 0.45 + (dLat / dtFrames) * 0.55;

      this.glDirty = true;
      this.overlayDirty = true;
      if (this.streamlinesEnabled) {
        this.clearStreamCanvas();
      }
      this.renderNow();
      this.onViewChangeCb?.(this.getView());
      this.onHoverCb?.(null);
      return;
    }

    if (this.miniMode) return;
    const rect = this.overlayCanvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;

    if (this.hitTestPill(x, y)) {
      this.overlayCanvas.style.cursor = 'pointer';
      this.onHoverCb?.(null);
      return;
    }

    const geo = this.unproject(x, y);
    if (!geo || this.isLand(geo.lon, geo.lat)) {
      this.overlayCanvas.style.cursor = '';
      this.onHoverCb?.(null);
      return;
    }

    const sample = this.sampleAt(geo.lon, geo.lat);
    if (!sample || !sample.isOcean) {
      this.overlayCanvas.style.cursor = '';
      this.onHoverCb?.(null);
      return;
    }

    this.overlayCanvas.style.cursor = 'crosshair';
    this.onHoverCb?.({ lon: geo.lon, lat: geo.lat, x, y, sample });
  };

  private readonly handlePointerUp = (ev: PointerEvent): void => {
    if (this.destroyed) return;
    const wasDragging = this.isDragging;
    const travel = this.dragStartDist;
    const elapsedSinceMove = performance.now() - this.dragLastTs;

    this.activePointers.delete(ev.pointerId);
    if (this.activePointers.size === 0) {
      this.isDragging = false;
      this.overlayCanvas.style.cursor = '';
    }

    if (wasDragging && travel < 6) {
      this.velLon = 0;
      this.velLat = 0;
      const rect = this.overlayCanvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;

      const pill = this.hitTestPill(x, y);
      if (pill) {
        this.onSelectCorridorCb?.(pill.corridor);
        return;
      }

      if (this.act2Active && this.corridors.length > 0 && this.onSelectCorridorCb) {
        const corridorHit = this.hitTestCorridorLine(x, y);
        if (corridorHit) {
          this.onSelectCorridorCb(corridorHit);
          return;
        }
      }

      const geo = this.unproject(x, y);
      if (geo && !this.isLand(geo.lon, geo.lat)) {
        const sample = this.sampleAt(geo.lon, geo.lat);
        if (sample && sample.isOcean) {
          this.onClickCb?.({ lon: geo.lon, lat: geo.lat, sample });
        }
      }
      return;
    }

    if (elapsedSinceMove > 90) {
      this.velLon = 0;
      this.velLat = 0;
    } else if (Math.hypot(this.velLon, this.velLat) > 0.008) {
      this.ensureLoopRunning();
    }
    if (this.streamlinesEnabled && travel >= 6) {
      this.seedAllParticles();
    }
  };

  private readonly handlePointerLeave = (): void => {
    if (!this.isDragging) {
      this.overlayCanvas.style.cursor = '';
      this.onHoverCb?.(null);
    }
  };

  private readonly handleWheel = (ev: WheelEvent): void => {
    if (this.destroyed || this.miniMode) return;
    ev.preventDefault();
    this.flyAnim = null;

    const factor = Math.exp(-ev.deltaY * 0.0012);
    const nextZoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(nextZoom - this.zoom) < 1e-4) return;

    this.zoom = nextZoom;
    this.glDirty = true;
    this.overlayDirty = true;
    if (this.streamlinesEnabled) {
      this.clearStreamCanvas();
      this.seedAllParticles();
    }
    this.renderNow();
    this.onViewChangeCb?.(this.getView());
  };

  private readonly handleWindowResize = (): void => {
    this.resize();
  };

  private bindEvents(): void {
    this.overlayCanvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    this.overlayCanvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.overlayCanvas.addEventListener('wheel', this.handleWheel, { passive: false });
    window.addEventListener('resize', this.handleWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    }
  }

  private unbindEvents(): void {
    this.overlayCanvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    this.overlayCanvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.overlayCanvas.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('resize', this.handleWindowResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  // ---------------------------------------------------------------------------
  // Unified 60 FPS Animation Loop
  // ---------------------------------------------------------------------------

  private ensureLoopRunning(): void {
    if (this.destroyed || this.rafId !== null) return;
    this.lastTickTs = performance.now();
    this.rafId = requestAnimationFrame(this.loopTick);
  }

  private readonly loopTick = (now: number): void => {
    if (this.destroyed) {
      this.rafId = null;
      return;
    }

    const dtMs = this.lastTickTs > 0 ? clamp(now - this.lastTickTs, 4, 100) : 16.667;
    this.lastTickTs = now;
    const dtFrames = clamp(dtMs / 16.667, 0.25, 3.0);
    let viewMoved = false;

    if (this.flyAnim) {
      const f = this.flyAnim;
      const p = clamp((now - f.startTime) / f.durationMs, 0, 1);
      const e = easeInOutCubic(p);
      this.centerLon = wrapLon180(f.startLon + f.deltaLon * e);
      this.centerLat = clamp(f.startLat + f.deltaLat * e, MIN_LAT, MAX_LAT);
      this.zoom = clamp(f.startZoom + f.deltaZoom * e, MIN_ZOOM, MAX_ZOOM);
      viewMoved = true;
      if (p >= 1) {
        this.flyAnim = null;
        if (this.streamlinesEnabled) {
          this.seedAllParticles();
        }
      }
    } else if (!this.isDragging) {
      if (Math.hypot(this.velLon, this.velLat) > 0.004) {
        this.centerLon = wrapLon180(this.centerLon + this.velLon * dtFrames);
        this.centerLat = clamp(this.centerLat + this.velLat * dtFrames, MIN_LAT, MAX_LAT);
        const damp = Math.pow(INERTIA_DAMPING, dtFrames);
        this.velLon *= damp;
        this.velLat *= damp;
        if (Math.hypot(this.velLon, this.velLat) <= 0.004) {
          this.velLon = 0;
          this.velLat = 0;
          if (this.streamlinesEnabled) {
            this.seedAllParticles();
          }
        }
        viewMoved = true;
      } else if (Math.abs(this.autoRotateDegPerSec) > 1e-4) {
        this.centerLon = wrapLon180(this.centerLon + (this.autoRotateDegPerSec * dtMs) / 1000);
        viewMoved = true;
      }
    }

    if (this.opacityAnim) {
      const a = this.opacityAnim;
      const p = clamp((now - a.t0) / a.durationMs, 0, 1);
      const e = easeInOutCubic(p);
      this.opacity = a.start + (a.target - a.start) * e;
      this.glDirty = true;
      if (p >= 1) {
        this.opacityAnim = null;
      }
    }

    if (viewMoved) {
      this.glDirty = true;
      this.overlayDirty = true;
      this.onViewChangeCb?.(this.getView());
    }

    const isFastGlide = Math.hypot(this.velLon, this.velLat) > 0.08;
    if (this.streamlinesEnabled && isFastGlide) {
      this.clearStreamCanvas();
    }

    this.renderNow();

    if (this.streamlinesEnabled && !this.isDragging && !this.flyAnim && !isFastGlide) {
      this.stepStreamlines(dtFrames);
    }

    const keepRunning =
      this.streamlinesEnabled ||
      this.flyAnim !== null ||
      this.opacityAnim !== null ||
      Math.hypot(this.velLon, this.velLat) > 0.004 ||
      Math.abs(this.autoRotateDegPerSec) > 1e-4;

    if (keepRunning) {
      this.rafId = requestAnimationFrame(this.loopTick);
    } else {
      this.rafId = null;
    }
  };

  // ---------------------------------------------------------------------------
  // WebGL Sphere Rendering
  // ---------------------------------------------------------------------------

  private renderGL(): void {
    const gl = this.gl;
    if (!gl || !this.program) {
      this.glDirty = false;
      return;
    }

    const globalPair = this.resolveSlotTextures(this.globalSlot, this.currentFrame);
    const overlayPair = this.resolveSlotTextures(this.overlaySlot, this.currentFrame);
    const lutTex = this.palette === 'crameri' ? this.lutCrameriTex : this.lutBroadcastTex;
    if (!lutTex) {
      this.glDirty = false;
      return;
    }

    const fallbackTex = this.dummyEmptyTex ?? globalPair?.texA ?? overlayPair?.texA ?? lutTex;
    const { cx, cy, radiusCss } = this.getSphereMetrics();
    const lat0Rad = this.centerLat * DEG2RAD;

    gl.useProgram(this.program);
    gl.disable(gl.BLEND);

    gl.uniform4fv(this.uGlobalBboxLoc, this.globalSlot.bboxVec);
    gl.uniform4fv(this.uOverlayBboxLoc, this.overlaySlot.bboxVec);
    gl.uniform2f(this.uCenterPxLoc, cx * this.dpr, this.pxH - cy * this.dpr);
    gl.uniform1f(this.uRadiusPxLoc, radiusCss * this.dpr);
    gl.uniform1f(this.uViewLonDegLoc, this.centerLon);
    gl.uniform1f(this.uViewSinLatLoc, Math.sin(lat0Rad));
    gl.uniform1f(this.uViewCosLatLoc, Math.cos(lat0Rad));
    gl.uniform1f(this.uGlobalMixLoc, globalPair?.mix ?? 0);
    gl.uniform1f(this.uOverlayMixLoc, overlayPair?.mix ?? 0);
    gl.uniform1f(this.uHasGlobalLoc, globalPair ? 1.0 : 0.0);
    gl.uniform1f(this.uHasOverlayLoc, overlayPair ? 1.0 : 0.0);
    gl.uniform1f(this.uOpacityLoc, this.opacity);
    gl.uniform1f(this.uHsMaxLoc, this.hsMax);
    gl.uniform1f(this.uContourLoc, this.palette === 'broadcast' ? 0.065 : 0.0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, globalPair?.texA ?? fallbackTex);
    gl.uniform1i(this.uGlobalTexALoc, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, globalPair?.texB ?? fallbackTex);
    gl.uniform1i(this.uGlobalTexBLoc, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, overlayPair?.texA ?? fallbackTex);
    gl.uniform1i(this.uOverlayTexALoc, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, overlayPair?.texB ?? fallbackTex);
    gl.uniform1i(this.uOverlayTexBLoc, 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.uniform1i(this.uLutLoc, 4);

    if (this.isWebGL2 && this.vao) {
      const gl2 = gl as WebGL2RenderingContext;
      gl2.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl2.bindVertexArray(null);
    } else if (this.vertexBuffer && this.aPosLoc >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.enableVertexAttribArray(this.aPosLoc);
      gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.activeTexture(gl.TEXTURE0);
    this.glDirty = false;
  }

  // ---------------------------------------------------------------------------
  // 2D Vector Overlay (Graticules, Land, Shorelines, Borders, Act 2 Ribbons)
  // ---------------------------------------------------------------------------

  private renderOverlay(): void {
    const ctx = this.overlayCtx;
    if (!ctx) {
      this.overlayDirty = false;
      return;
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.pxW, this.pxH);
    ctx.restore();

    const { cx, cy, radiusCss } = this.getSphereMetrics();
    const lon0Rad = this.centerLon * DEG2RAD;
    const lat0Rad = this.centerLat * DEG2RAD;
    const cl0 = Math.cos(lon0Rad);
    const sl0 = Math.sin(lon0Rad);
    const cp0 = Math.cos(lat0Rad);
    const sp0 = Math.sin(lat0Rad);

    // 1. Clip to sphere disk for graticules, land, coastlines, borders & ribbons
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radiusCss, 0, TAU);
    ctx.clip();

    this.drawGraticules(ctx, cx, cy, radiusCss, lon0Rad, cp0, sp0);

    if (this.geoAssets) {
      this.drawLandAndShorelines(ctx, this.geoAssets, cx, cy, radiusCss, cl0, sl0, cp0, sp0);
      this.drawBorders(ctx, this.geoAssets.borders, cx, cy, radiusCss, cl0, sl0, cp0, sp0);
    }

    if (this.act2Active && this.corridors.length > 0) {
      this.drawCorridorRibbons(ctx, cx, cy, radiusCss, cl0, sl0, cp0, sp0);
    }

    ctx.restore();

    // 2. Render Act 2 non-overlapping callout pills above sphere edge
    this.placedPills = [];
    if (this.act2Active && this.corridors.length > 0) {
      this.drawCorridorPills(ctx, cx, cy, radiusCss, cl0, sl0, cp0, sp0);
    }

    this.overlayDirty = false;
  }

  /**
   * Clips a unit-sphere segment against rz >= 0 onto canvas.
   * Returns 0 = hidden, 1 = visible & path remains open, 2 = visible & path closed at horizon.
   */
  private traceHorizonClippedEdge(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    R: number,
    rx0: number,
    ry0: number,
    rz0: number,
    rx1: number,
    ry1: number,
    rz1: number,
    drawing: boolean
  ): 0 | 1 | 2 {
    if (rz0 >= 0 && rz1 >= 0) {
      if (!drawing) {
        ctx.moveTo(cx + rx0 * R, cy - ry0 * R);
      }
      ctx.lineTo(cx + rx1 * R, cy - ry1 * R);
      return 1;
    }
    if (rz0 >= 0 && rz1 < 0) {
      const t = rz0 / (rz0 - rz1);
      let hx = rx0 + (rx1 - rx0) * t;
      let hy = ry0 + (ry1 - ry0) * t;
      const len = Math.hypot(hx, hy) || 1;
      hx /= len;
      hy /= len;
      if (!drawing) {
        ctx.moveTo(cx + rx0 * R, cy - ry0 * R);
      }
      ctx.lineTo(cx + hx * R, cy - hy * R);
      return 2;
    }
    if (rz0 < 0 && rz1 >= 0) {
      const t = rz0 / (rz0 - rz1);
      let hx = rx0 + (rx1 - rx0) * t;
      let hy = ry0 + (ry1 - ry0) * t;
      const len = Math.hypot(hx, hy) || 1;
      hx /= len;
      hy /= len;
      ctx.moveTo(cx + hx * R, cy - hy * R);
      ctx.lineTo(cx + rx1 * R, cy - ry1 * R);
      return 1;
    }
    return 0;
  }

  private drawGraticules(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    R: number,
    lon0Rad: number,
    cp0: number,
    sp0: number
  ): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 179, 209, 0.11)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();

    // Meridians every 15 deg from -180 to +165
    for (let lonDeg = -180; lonDeg < 180; lonDeg += 15) {
      const dLon = lonDeg * DEG2RAD - lon0Rad;
      const sinD = Math.sin(dLon);
      const cosD = Math.cos(dLon);
      let drawing = false;
      let prevRx = 0;
      let prevRy = 0;
      let prevRz = -1;

      for (let latDeg = -80; latDeg <= 80; latDeg += 4) {
        const lat = latDeg * DEG2RAD;
        const cLat = Math.cos(lat);
        const sLat = Math.sin(lat);
        const rx = cLat * sinD;
        const ry = cp0 * sLat - sp0 * cLat * cosD;
        const rz = sp0 * sLat + cp0 * cLat * cosD;
        if (latDeg > -80) {
          drawing =
            this.traceHorizonClippedEdge(
              ctx,
              cx,
              cy,
              R,
              prevRx,
              prevRy,
              prevRz,
              rx,
              ry,
              rz,
              drawing
            ) === 1;
        }
        prevRx = rx;
        prevRy = ry;
        prevRz = rz;
      }
    }

    // Parallels every 15 deg from -75 to +75
    for (let latDeg = -75; latDeg <= 75; latDeg += 15) {
      const lat = latDeg * DEG2RAD;
      const cLat = Math.cos(lat);
      const sLat = Math.sin(lat);
      let drawing = false;
      let prevRx = 0;
      let prevRy = 0;
      let prevRz = -1;

      for (let lonDeg = -180; lonDeg <= 180; lonDeg += 4) {
        const dLon = lonDeg * DEG2RAD - lon0Rad;
        const rx = cLat * Math.sin(dLon);
        const cosD = Math.cos(dLon);
        const ry = cp0 * sLat - sp0 * cLat * cosD;
        const rz = sp0 * sLat + cp0 * cLat * cosD;
        if (lonDeg > -180) {
          drawing =
            this.traceHorizonClippedEdge(
              ctx,
              cx,
              cy,
              R,
              prevRx,
              prevRy,
              prevRz,
              rx,
              ry,
              rz,
              drawing
            ) === 1;
        }
        prevRx = rx;
        prevRy = ry;
        prevRz = rz;
      }
    }

    ctx.stroke();
    ctx.restore();
  }

  private drawLandAndShorelines(
    ctx: CanvasRenderingContext2D,
    assets: GeoAssets,
    cx: number,
    cy: number,
    R: number,
    cl0: number,
    sl0: number,
    cp0: number,
    sp0: number
  ): void {
    const viewX = cp0 * cl0;
    const viewY = cp0 * sl0;
    const viewZ = sp0;

    // Step A: Fill crisp land polygons (#0D141D) with exact spherical horizon stitching
    ctx.save();
    ctx.fillStyle = '#0D141D';

    // Keep track of visible polygons so shoreline stroke skips culled polygons
    const visiblePolys: PrebuiltPolygon[] = [];

    for (let fi = 0; fi < assets.polygons.length; fi++) {
      const poly = assets.polygons[fi];

      // Fast spherical cone cull against back hemisphere
      const brx = -sl0 * poly.centerX + cl0 * poly.centerY;
      const bt = cl0 * poly.centerX + sl0 * poly.centerY;
      const bry = cp0 * poly.centerZ - sp0 * bt;
      const brz = viewX * poly.centerX + viewY * poly.centerY + viewZ * poly.centerZ;
      if (brz < -poly.sinRadius - 0.002) continue;

      if (poly.chordRadius < 1.99) {
        const cPx = cx + brx * R;
        const cPy = cy - bry * R;
        const margin = poly.chordRadius * R + 4;
        if (
          cPx + margin < 0 ||
          cPx - margin > this.cssW ||
          cPy + margin < 0 ||
          cPy - margin > this.cssH
        ) {
          continue;
        }
      }

      let hasAnyVisibleRing = false;
      ctx.beginPath();

      for (let ri = 0; ri < poly.rings.length; ri++) {
        const ring = poly.rings[ri];
        const n = ring.count;
        const xyz = ring.xyz;
        const rx = this.scratchRx;
        const ry = this.scratchRy;
        const rz = this.scratchRz;

        let anyFront = false;
        let firstBack = -1;
        for (let i = 0; i < n; i++) {
          const o = i * 3;
          const wx = xyz[o];
          const wy = xyz[o + 1];
          const wz = xyz[o + 2];
          rx[i] = -sl0 * wx + cl0 * wy;
          const t = cl0 * wx + sl0 * wy;
          ry[i] = cp0 * wz - sp0 * t;
          const zVal = sp0 * wz + cp0 * t;
          rz[i] = zVal;
          if (zVal >= 0) anyFront = true;
          else if (firstBack === -1) firstBack = i;
        }

        if (!anyFront) continue;
        hasAnyVisibleRing = true;

        if (firstBack === -1) {
          // Wholly on visible hemisphere
          ctx.moveTo(cx + rx[0] * R, cy - ry[0] * R);
          for (let i = 1; i < n; i++) {
            ctx.lineTo(cx + rx[i] * R, cy - ry[i] * R);
          }
          ctx.closePath();
          continue;
        }

        // Ring crosses horizon rz = 0: extract segments & stitch along horizon rim r = 1.0
        const segs: HorizonSegment[] = [];
        let curPts: number[] | null = null;
        let curInAngle = 0;

        for (let step = 0; step < n; step++) {
          const i0 = (firstBack + step) % n;
          const i1 = (i0 + 1) % n;
          const z0 = rz[i0];
          const z1 = rz[i1];

          if (z0 < 0 && z1 >= 0) {
            const t = z0 / (z0 - z1);
            let hx = rx[i0] + (rx[i1] - rx[i0]) * t;
            let hy = ry[i0] + (ry[i1] - ry[i0]) * t;
            const len = Math.hypot(hx, hy) || 1;
            hx /= len;
            hy /= len;
            curInAngle = (Math.atan2(-hy, hx) + TAU) % TAU;
            curPts = [cx + hx * R, cy - hy * R, cx + rx[i1] * R, cy - ry[i1] * R];
          } else if (z0 >= 0 && z1 >= 0 && curPts) {
            curPts.push(cx + rx[i1] * R, cy - ry[i1] * R);
          } else if (z0 >= 0 && z1 < 0 && curPts) {
            const t = z0 / (z0 - z1);
            let hx = rx[i0] + (rx[i1] - rx[i0]) * t;
            let hy = ry[i0] + (ry[i1] - ry[i0]) * t;
            const len = Math.hypot(hx, hy) || 1;
            hx /= len;
            hy /= len;
            curPts.push(cx + hx * R, cy - hy * R);
            const outAngle = (Math.atan2(-hy, hx) + TAU) % TAU;
            const isTangentSpike =
              curPts.length <= 6 &&
              Math.abs(outAngle - curInAngle) < 1e-7;
            if (!isTangentSpike) {
              segs.push({ inAngle: curInAngle, outAngle, points: curPts });
            }
            curPts = null;
          }
        }

        if (segs.length === 0) continue;

        const events: HorizonEvent[] = [];
        for (let s = 0; s < segs.length; s++) {
          events.push({ angle: segs[s].inAngle, type: 'in', segIdx: s });
          events.push({ angle: segs[s].outAngle, type: 'out', segIdx: s });
        }
        events.sort(
          (a, b) => a.angle - b.angle || (a.type === b.type ? 0 : a.type === 'in' ? -1 : 1)
        );

        const nextSegAfterOut = new Int32Array(segs.length).fill(-1);
        const evLen = events.length;
        const dir = ring.dir;
        for (let k = 0; k < evLen; k++) {
          if (events[k].type === 'out') {
            const neighbor = events[(k + dir + evLen) % evLen];
            if (neighbor.type === 'in') {
              nextSegAfterOut[events[k].segIdx] = neighbor.segIdx;
            }
          }
        }

        const visited = new Uint8Array(segs.length);
        for (let start = 0; start < segs.length; start++) {
          if (visited[start]) continue;
          let curIdx = start;
          let guard = 0;
          const firstSeg = segs[curIdx];
          ctx.moveTo(firstSeg.points[0], firstSeg.points[1]);

          while (!visited[curIdx] && guard <= segs.length) {
            visited[curIdx] = 1;
            guard++;
            const seg = segs[curIdx];
            const pts = seg.points;
            for (let p = 2; p < pts.length; p += 2) {
              ctx.lineTo(pts[p], pts[p + 1]);
            }

            const nextIdx = nextSegAfterOut[curIdx];
            if (nextIdx < 0) break;
            const nextSeg = segs[nextIdx];
            ctx.arc(cx, cy, R, seg.outAngle, nextSeg.inAngle, dir < 0);
            curIdx = nextIdx;
          }
          ctx.closePath();
        }
      }

      if (hasAnyVisibleRing) {
        ctx.fill('nonzero');
        visiblePolys.push(poly);
      }
    }
    ctx.restore();

    // Step B: Hairline vector shorelines (#7FA3C4 at 0.62 alpha), clipped to rz >= 0
    ctx.save();
    ctx.strokeStyle = 'rgba(127, 163, 196, 0.62)';
    ctx.lineWidth = 0.9;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();

    for (let fi = 0; fi < visiblePolys.length; fi++) {
      const poly = visiblePolys[fi];
      for (let ri = 0; ri < poly.rings.length; ri++) {
        const ring = poly.rings[ri];
        const n = ring.count;
        const xyz = ring.xyz;
        const seam = ring.seamEdges;
        const rx = this.scratchRx;
        const ry = this.scratchRy;
        const rz = this.scratchRz;

        for (let i = 0; i < n; i++) {
          const o = i * 3;
          const wx = xyz[o];
          const wy = xyz[o + 1];
          const wz = xyz[o + 2];
          rx[i] = -sl0 * wx + cl0 * wy;
          const t = cl0 * wx + sl0 * wy;
          ry[i] = cp0 * wz - sp0 * t;
          rz[i] = sp0 * wz + cp0 * t;
        }

        let drawing = false;
        for (let i = 0; i < n; i++) {
          if (seam[i]) {
            drawing = false;
            continue;
          }
          const j = (i + 1) % n;
          drawing =
            this.traceHorizonClippedEdge(
              ctx,
              cx,
              cy,
              R,
              rx[i],
              ry[i],
              rz[i],
              rx[j],
              ry[j],
              rz[j],
              drawing
            ) === 1;
        }
      }
    }

    ctx.stroke();
    ctx.restore();
  }

  private drawBorders(
    ctx: CanvasRenderingContext2D,
    borders: PrebuiltLine[],
    cx: number,
    cy: number,
    R: number,
    cl0: number,
    sl0: number,
    cp0: number,
    sp0: number
  ): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(45, 63, 84, 0.85)'; // #2D3F54
    ctx.lineWidth = 0.75;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();

    const viewX = cp0 * cl0;
    const viewY = cp0 * sl0;
    const viewZ = sp0;

    for (let li = 0; li < borders.length; li++) {
      const line = borders[li];
      const brx = -sl0 * line.centerX + cl0 * line.centerY;
      const bt = cl0 * line.centerX + sl0 * line.centerY;
      const bry = cp0 * line.centerZ - sp0 * bt;
      const brz = viewX * line.centerX + viewY * line.centerY + viewZ * line.centerZ;
      if (brz < -line.sinRadius - 0.002) continue;

      if (line.chordRadius < 1.99) {
        const cPx = cx + brx * R;
        const cPy = cy - bry * R;
        const margin = line.chordRadius * R + 4;
        if (
          cPx + margin < 0 ||
          cPx - margin > this.cssW ||
          cPy + margin < 0 ||
          cPy - margin > this.cssH
        ) {
          continue;
        }
      }

      const n = line.count;
      const xyz = line.xyz;
      const rx = this.scratchRx;
      const ry = this.scratchRy;
      const rz = this.scratchRz;

      let anyFront = false;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        const wx = xyz[o];
        const wy = xyz[o + 1];
        const wz = xyz[o + 2];
        rx[i] = -sl0 * wx + cl0 * wy;
        const t = cl0 * wx + sl0 * wy;
        ry[i] = cp0 * wz - sp0 * t;
        const zVal = sp0 * wz + cp0 * t;
        rz[i] = zVal;
        if (zVal >= 0) anyFront = true;
      }
      if (!anyFront) continue;

      let drawing = false;
      for (let i = 0; i < n - 1; i++) {
        drawing =
          this.traceHorizonClippedEdge(
            ctx,
            cx,
            cy,
            R,
            rx[i],
            ry[i],
            rz[i],
            rx[i + 1],
            ry[i + 1],
            rz[i + 1],
            drawing
          ) === 1;
      }
    }

    ctx.stroke();
    ctx.restore();
  }

  private projectPointWithMatrix(
    lonDeg: number,
    latDeg: number,
    cl0: number,
    sl0: number,
    cp0: number,
    sp0: number
  ): { rx: number; ry: number; rz: number } {
    const lon = lonDeg * DEG2RAD;
    const lat = latDeg * DEG2RAD;
    const cLat = Math.cos(lat);
    const wx = cLat * Math.cos(lon);
    const wy = cLat * Math.sin(lon);
    const wz = Math.sin(lat);

    const rx = -sl0 * wx + cl0 * wy;
    const t = cl0 * wx + sl0 * wy;
    const ry = cp0 * wz - sp0 * t;
    const rz = sp0 * wz + cp0 * t;
    return { rx, ry, rz };
  }

  private drawCorridorRibbons(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    R: number,
    cl0: number,
    sl0: number,
    cp0: number,
    sp0: number
  ): void {
    for (const corridor of this.corridors) {
      const segList =
        Array.isArray(corridor.segments) && corridor.segments.length > 0
          ? corridor.segments
          : [corridor.coordinates];
      const bmkg = classifyWaveBmkg(corridor.peakHs);

      for (const coords of segList) {
        if (coords.length < 2) continue;
        const pts = coords.map((pt) =>
          this.projectPointWithMatrix(pt[0], pt[1], cl0, sl0, cp0, sp0)
        );

        const traceVisiblePath = () => {
          ctx.beginPath();
          let hasSeg = false;
          let drawing = false;
          for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i];
            const b = pts[i + 1];
            const res = this.traceHorizonClippedEdge(
              ctx,
              cx,
              cy,
              R,
              a.rx,
              a.ry,
              a.rz,
              b.rx,
              b.ry,
              b.rz,
              drawing
            );
            drawing = res === 1;
            if (res !== 0) hasSeg = true;
          }
          return hasSeg;
        };

        if (!traceVisiblePath()) continue;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Outer luminous glow ribbon
        ctx.strokeStyle = bmkg.color;
        ctx.globalAlpha = 0.34;
        ctx.shadowColor = bmkg.color;
        ctx.shadowBlur = 12;
        ctx.lineWidth = 10;
        ctx.stroke();

        // Crisp neon offshore contour
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 0.96;
        ctx.lineWidth = 2.8;
        ctx.stroke();

        // Inner bright filament
        ctx.strokeStyle = 'rgba(245, 251, 255, 0.55)';
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.05;
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawCorridorPills(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    R: number,
    cl0: number,
    sl0: number,
    cp0: number,
    sp0: number
  ): void {
    const margin = 12;
    const occupied: RectBox[] = [];
    const sorted = [...this.corridors].sort((a, b) => b.peakHs - a.peakHs);

    for (const corridor of sorted) {
      const anchor3 = this.projectPointWithMatrix(
        corridor.labelAnchor[0],
        corridor.labelAnchor[1],
        cl0,
        sl0,
        cp0,
        sp0
      );
      if (anchor3.rz < 0.08) continue;

      const ax = cx + anchor3.rx * R;
      const ay = cy - anchor3.ry * R;
      if (
        ax < margin ||
        ax > this.cssW - margin ||
        ay < margin ||
        ay > this.cssH - margin
      ) {
        continue;
      }

      const bmkg = classifyWaveBmkg(corridor.peakHs);
      const shortName =
        corridor.shortName ||
        (corridor as CoastalPeakCorridor & { short?: string }).short ||
        corridor.name;
      const rangeText = formatWaveRange(corridor.rangeMinHs, corridor.rangeMaxHs, this.unit);

      ctx.save();
      ctx.font = `700 10.5px ${FONT_SANS}`;
      const wName = ctx.measureText(shortName).width;
      ctx.font = `600 10.5px ${FONT_MONO}`;
      const wRange = ctx.measureText(rangeText).width;
      const pw = Math.ceil(Math.max(wName, wRange) + 20);
      const ph = 34;

      const offset = corridor.labelOffset ?? [0, 0];
      const offsetScale = clamp(this.zoom / 2.2, 0.45, 1.0);
      const baseX = clamp(
        Math.round(ax + offset[0] * offsetScale - pw * 0.5),
        margin,
        Math.max(margin, this.cssW - margin - pw)
      );
      const baseY = clamp(
        Math.round(ay + offset[1] * offsetScale - ph * 0.5),
        margin,
        Math.max(margin, this.cssH - margin - ph)
      );

      const candidates: Array<[number, number]> = [
        [0, 0],
        [0, -(ph + 8)],
        [0, ph + 8],
        [-(pw * 0.6), -(ph + 8)],
        [pw * 0.6, ph + 8],
        [0, -2 * (ph + 8)],
        [0, 2 * (ph + 8)],
      ];

      let chosen: RectBox | null = null;
      for (const [dx, dy] of candidates) {
        const test: RectBox = {
          x: clamp(Math.round(baseX + dx), margin, Math.max(margin, this.cssW - margin - pw)),
          y: clamp(Math.round(baseY + dy), margin, Math.max(margin, this.cssH - margin - ph)),
          w: pw,
          h: ph,
        };
        if (!occupied.some((o) => boxesOverlap(test, o, 6))) {
          chosen = test;
          break;
        }
      }

      if (!chosen) {
        ctx.restore();
        continue;
      }
      occupied.push(chosen);
      this.placedPills.push({ box: chosen, corridor });

      // Leader line & coastal anchor dot
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(225, 246, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.moveTo(ax, ay);
      ctx.lineTo(chosen.x + chosen.w * 0.5, chosen.y + chosen.h * 0.5);
      ctx.stroke();

      ctx.fillStyle = bmkg.color;
      ctx.strokeStyle = '#060A11';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ax, ay, 3.6, 0, TAU);
      ctx.fill();
      ctx.stroke();

      // Pill body
      ctx.fillStyle = 'rgba(13, 20, 29, 0.92)';
      ctx.strokeStyle = bmkg.color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(chosen.x, chosen.y, chosen.w, chosen.h, 6);
      ctx.fill();
      ctx.stroke();

      // Left severity bar
      ctx.fillStyle = bmkg.color;
      ctx.beginPath();
      ctx.roundRect(chosen.x, chosen.y, 3.5, chosen.h, [6, 0, 0, 6]);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `700 10.5px ${FONT_SANS}`;
      ctx.fillStyle = '#F3F6FA';
      ctx.fillText(shortName, chosen.x + 9, chosen.y + 5);

      ctx.font = `600 10.5px ${FONT_MONO}`;
      ctx.fillStyle = '#CFE4F7';
      ctx.fillText(rangeText, chosen.x + 9, chosen.y + 18);
      ctx.restore();
    }
  }

  private hitTestPill(x: number, y: number): PlacedPill | null {
    for (let i = this.placedPills.length - 1; i >= 0; i--) {
      const item = this.placedPills[i];
      const b = item.box;
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        return item;
      }
    }
    return null;
  }

  private hitTestCorridorLine(x: number, y: number): CoastalPeakCorridor | null {
    let best: CoastalPeakCorridor | null = null;
    let bestDistSq = 18 * 18;
    for (const corridor of this.corridors) {
      const segList =
        Array.isArray(corridor.segments) && corridor.segments.length > 0
          ? corridor.segments
          : [corridor.coordinates];
      for (const coords of segList) {
        for (let i = 0; i < coords.length - 1; i++) {
          const a = this.project(coords[i]);
          const b = this.project(coords[i + 1]);
          if (!a || !b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const lenSq = dx * dx + dy * dy;
          const t = lenSq > 1e-4 ? clamp(((x - a.x) * dx + (y - a.y) * dy) / lenSq, 0, 1) : 0;
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          const d2 = (x - px) * (x - px) + (y - py) * (y - py);
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            best = corridor;
          }
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Flowing Geographic-Space Wave Streamlines
  // ---------------------------------------------------------------------------

  private clearStreamCanvas(): void {
    const ctx = this.streamCtx;
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.pxW, this.pxH);
    ctx.restore();
  }

  private spawnParticle(idx: number, randomizeInitialAge = false): void {
    const { cx, cy, radiusCss } = this.getSphereMetrics();
    const minX = Math.max(0, cx - radiusCss);
    const maxX = Math.min(this.cssW, cx + radiusCss);
    const minY = Math.max(0, cy - radiusCss);
    const maxY = Math.min(this.cssH, cy + radiusCss);
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);

    let chosenLon = this.centerLon;
    let chosenLat = this.centerLat;

    for (let attempt = 0; attempt < 6; attempt++) {
      const sx = minX + Math.random() * spanX;
      const sy = minY + Math.random() * spanY;
      const geo = this.unproject(sx, sy);
      if (!geo) continue;
      if (this.isLand(geo.lon, geo.lat)) continue;
      const sample = this.sampleAt(geo.lon, geo.lat);
      if (sample && sample.isOcean) {
        chosenLon = geo.lon;
        chosenLat = geo.lat;
        break;
      }
    }

    this.pLon[idx] = chosenLon;
    this.pLat[idx] = chosenLat;
    const life = 46 + Math.random() * 62;
    this.pMaxAge[idx] = life;
    this.pAge[idx] = randomizeInitialAge ? Math.random() * life * 0.85 : 0;
  }

  private seedAllParticles(): void {
    for (let i = 0; i < this.particleCount; i++) {
      this.spawnParticle(i, true);
    }
    this.particlesSeeded = true;
  }

  private stepStreamlines(dtScale: number): void {
    const ctx = this.streamCtx;
    if (!ctx) return;

    const { cx, cy, radiusCss } = this.getSphereMetrics();
    if (radiusCss < 8) return;

    if (!this.particlesSeeded) {
      this.seedAllParticles();
    }

    // Smooth destination-out trail decay (retains 0.90 alpha per frame)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radiusCss, 0, TAU);
    ctx.clip();

    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(0, 0, 0, ${STREAM_DECAY_ALPHA})`;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = this.act2Active ? 0.34 : 1.0;
    ctx.strokeStyle = STREAM_STROKE_STYLE;
    ctx.lineWidth = this.miniMode ? 1.25 : 1.3;
    ctx.lineCap = 'round';
    ctx.beginPath();

    const lon0Rad = this.centerLon * DEG2RAD;
    const lat0Rad = this.centerLat * DEG2RAD;
    const cl0 = Math.cos(lon0Rad);
    const sl0 = Math.sin(lon0Rad);
    const cp0 = Math.cos(lat0Rad);
    const sp0 = Math.sin(lat0Rad);

    for (let i = 0; i < this.particleCount; i++) {
      if (this.pAge[i] >= this.pMaxAge[i]) {
        this.spawnParticle(i, false);
        continue;
      }

      const lon = this.pLon[i];
      const lat = this.pLat[i];
      if (this.isLand(lon, lat)) {
        this.spawnParticle(i, false);
        continue;
      }

      const sample = this.sampleAt(lon, lat);
      if (!sample || !sample.isOcean) {
        this.spawnParticle(i, false);
        continue;
      }

      const p0 = this.projectPointWithMatrix(lon, lat, cl0, sl0, cp0, sp0);
      if (p0.rz <= 0.025) {
        this.spawnParticle(i, false);
        continue;
      }

      const x0 = cx + p0.rx * radiusCss;
      const y0 = cy - p0.ry * radiusCss;
      if (x0 < -12 || x0 > this.cssW + 12 || y0 < -12 || y0 > this.cssH + 12) {
        this.spawnParticle(i, false);
        continue;
      }

      // Open-Meteo / NOAA wave direction is "coming FROM"; propagate toward (dir + 180 deg)
      const propRad = ((sample.dir + 180) % 360) * DEG2RAD;
      const speedPx = clamp(0.45 + sample.hs * 0.3, 0.45, 2.35) * dtScale;
      const dThetaRad = speedPx / radiusCss;
      const cosLat = Math.max(0.22, Math.cos(lat * DEG2RAD));

      const nextLat = clamp(lat + dThetaRad * Math.cos(propRad) * RAD2DEG, -82, 82);
      const nextLon = wrapLon180(lon + ((dThetaRad * Math.sin(propRad)) / cosLat) * RAD2DEG);

      const p1 = this.projectPointWithMatrix(nextLon, nextLat, cl0, sl0, cp0, sp0);
      if (p1.rz <= 0.02) {
        this.spawnParticle(i, false);
        continue;
      }

      const x1 = cx + p1.rx * radiusCss;
      const y1 = cy - p1.ry * radiusCss;

      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);

      this.pLon[i] = nextLon;
      this.pLat[i] = nextLat;
      this.pAge[i] += dtScale;
    }

    ctx.stroke();
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // CPU Wave Buffer Sampling & Slot Progressive PNG Loader
  // ---------------------------------------------------------------------------

  private getPrimaryFrameCount(): number {
    return this.overlaySlot.meta?.frameCount ?? this.globalSlot.meta?.frameCount ?? 0;
  }

  private resolveSlotFrame(slot: RegionSlotState, refFrame: number): number {
    const meta = slot.meta;
    if (!meta || meta.frameCount <= 1) return 0;
    const primaryCount = this.getPrimaryFrameCount();
    if (primaryCount > 1 && meta.frameCount !== primaryCount) {
      const frac = clamp(refFrame / (primaryCount - 1), 0, 1);
      return frac * (meta.frameCount - 1);
    }
    return clamp(refFrame, 0, meta.frameCount - 1);
  }

  private resolveSlotTextures(
    slot: RegionSlotState,
    refFrame: number
  ): { texA: WebGLTexture; texB: WebGLTexture; mix: number } | null {
    const meta = slot.meta;
    if (!meta || meta.frameCount <= 0) return null;

    const fClamped = this.resolveSlotFrame(slot, refFrame);
    const f0 = Math.floor(fClamped);
    const f1 = Math.min(meta.frameCount - 1, f0 + 1);
    const mixVal = fClamped - f0;

    let texA = slot.glTextures[f0];
    let texB = slot.glTextures[f1];
    let effectiveMix = mixVal;

    if (!texA && !texB) {
      const fallbackIdx = this.findNearestTextureIndex(slot.glTextures, f0);
      if (fallbackIdx < 0) return null;
      texA = slot.glTextures[fallbackIdx];
      texB = texA;
      effectiveMix = 0;
    } else if (!texA && texB) {
      texA = texB;
      effectiveMix = 0;
    } else if (texA && !texB) {
      texB = texA;
      effectiveMix = 0;
    }

    if (!texA || !texB) return null;
    return { texA, texB, mix: effectiveMix };
  }

  private blendSamples(a: WaveSample, b: WaveSample, weightB: number): WaveSample {
    const t = clamp(weightB, 0, 1);
    const hs = a.hs * (1 - t) + b.hs * t;
    const tp = a.tp * (1 - t) + b.tp * t;
    const radA = a.dir * DEG2RAD;
    const radB = b.dir * DEG2RAD;
    const cosMix = (1 - t) * Math.cos(radA) + t * Math.cos(radB);
    const sinMix = (1 - t) * Math.sin(radA) + t * Math.sin(radB);
    const dir =
      Math.hypot(cosMix, sinMix) > 1e-5
        ? ((Math.atan2(sinMix, cosMix) * RAD2DEG) + 360) % 360
        : a.dir;
    return { hs, tp, dir, isOcean: true };
  }

  private sampleSlotAt(
    slot: RegionSlotState,
    lon: number,
    lat: number,
    slotFrame: number
  ): WaveSample | null {
    const meta = slot.meta;
    if (!meta || slot.frames.length === 0) return null;

    const [lonMin, latMin, lonMax, latMax] = meta.bbox;
    const f0 = Math.floor(slotFrame);
    const f1 = Math.min(meta.frameCount - 1, f0 + 1);
    const alphaT = slotFrame - f0;

    const frameA = slot.frames[f0] ?? this.findNearestCpuFrame(slot.frames, f0);
    if (!frameA) return null;
    const frameB = slot.frames[f1] ?? frameA;

    const u = (lon - lonMin) / (lonMax - lonMin);
    const v = (latMax - lat) / (latMax - latMin);

    const sampleA = this.sampleSingleFrame(frameA, u, v);
    if (!sampleA) return null;
    if (!sampleA.isOcean) {
      return { hs: 0, tp: 0, dir: 0, isOcean: false };
    }

    if (frameB === frameA || alphaT <= 1e-4) {
      return sampleA;
    }

    const sampleB = this.sampleSingleFrame(frameB, u, v);
    if (!sampleB || !sampleB.isOcean) {
      return sampleA;
    }

    return this.blendSamples(sampleA, sampleB, alphaT);
  }

  private sampleSingleFrame(frame: CpuFrameData, u: number, v: number): WaveSample | null {
    const { width, height, rgba } = frame;
    if (width <= 1 || height <= 1) return null;

    const px = clamp(u * (width - 1), 0, width - 1);
    const py = clamp(v * (height - 1), 0, height - 1);
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = px - x0;
    const fy = py - y0;

    const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    const indices = [
      (y0 * width + x0) * 4,
      (y0 * width + x1) * 4,
      (y1 * width + x0) * 4,
      (y1 * width + x1) * 4,
    ];

    let oceanWeight = 0;
    let hsSum = 0;
    let tpSum = 0;
    let dirWeight = 0;
    let dirCos = 0;
    let dirSin = 0;

    for (let k = 0; k < 4; k++) {
      const idx = indices[k];
      const w = weights[k];
      if (rgba[idx + 3] < 128) continue;

      oceanWeight += w;
      hsSum += w * (rgba[idx] / 255) * this.hsMax;
      tpSum += w * (rgba[idx + 1] / 255) * this.tpMax;

      const bVal = rgba[idx + 2];
      if (bVal < 255) {
        const rad = ((bVal / 254) * 360) * DEG2RAD;
        dirWeight += w;
        dirCos += w * Math.cos(rad);
        dirSin += w * Math.sin(rad);
      }
    }

    if (oceanWeight < 0.25) {
      return { hs: 0, tp: 0, dir: 0, isOcean: false };
    }

    const hs = hsSum / oceanWeight;
    const tp = tpSum / oceanWeight;
    const dir =
      dirWeight > 1e-4 && Math.hypot(dirCos, dirSin) > 1e-5
        ? ((Math.atan2(dirSin, dirCos) * RAD2DEG) + 360) % 360
        : 0;

    return { hs, tp, dir, isOcean: true };
  }

  private findNearestCpuFrame(
    frames: (CpuFrameData | null)[],
    centerIdx: number
  ): CpuFrameData | null {
    for (let d = 1; d < frames.length; d++) {
      const right = centerIdx + d;
      if (right < frames.length && frames[right]) return frames[right];
      const left = centerIdx - d;
      if (left >= 0 && frames[left]) return frames[left];
    }
    return null;
  }

  private findNearestTextureIndex(
    textures: (WebGLTexture | null)[],
    centerIdx: number
  ): number {
    for (let d = 1; d < textures.length; d++) {
      const right = centerIdx + d;
      if (right < textures.length && textures[right]) return right;
      const left = centerIdx - d;
      if (left >= 0 && textures[left]) return left;
    }
    return -1;
  }

  private syncCachedFramesToGpu(slot: RegionSlotState): void {
    if (!slot.meta) return;
    const frames = slot.frames;
    const wrapS = this.shouldWrapHorizontally(slot);

    let count = 0;
    for (let i = 0; i < frames.length; i++) {
      const cpu = frames[i];
      if (cpu) {
        count++;
        if (this.gl && !slot.glTextures[i]) {
          slot.glTextures[i] = this.createFrameTextureFromRgba(this.gl, cpu, wrapS);
        }
      }
    }
    slot.loadedCount = count;
    this.emitProgress();
    if (frames[0] && !slot.firstFrameNotified) {
      slot.firstFrameNotified = true;
      this.onFirstFrameCb?.();
    }
  }

  private emitProgress(): void {
    const progress = this.getLoadProgress();
    this.onProgressCb?.(progress.loaded, progress.total);
  }

  private shouldWrapHorizontally(slot: RegionSlotState): boolean {
    if (!this.isWebGL2 || slot.kind !== 'global' || !slot.meta) return false;
    return slot.meta.bbox[2] - slot.meta.bbox[0] >= 359.5;
  }

  private startSlotLoad(slot: RegionSlotState): void {
    const meta = slot.meta;
    if (!meta) return;

    slot.loadAbort = new AbortController();
    const signal = slot.loadAbort.signal;
    const regionKey = meta.key;

    const queue: number[] = [];
    const firstLimit = Math.min(PRIORITY_FRAME_COUNT, meta.frameCount);
    for (let i = 0; i < firstLimit; i++) {
      if (!slot.frames[i]) queue.push(i);
    }
    for (let i = firstLimit; i < meta.frameCount; i++) {
      if (!slot.frames[i]) queue.push(i);
    }

    slot.pendingQueue = queue;
    slot.loadedCount = slot.frames.reduce((acc, item) => acc + (item ? 1 : 0), 0);
    this.emitProgress();

    if (queue.length === 0) return;

    const pump = () => {
      if (signal.aborted || slot.meta?.key !== regionKey) return;
      while (slot.activeLoads < SLOT_LOAD_CONCURRENCY && slot.pendingQueue.length > 0) {
        const frameIdx = slot.pendingQueue.shift();
        if (frameIdx === undefined) break;
        if (slot.frames[frameIdx]) continue;
        slot.activeLoads++;
        void this.loadSingleFrame(slot, meta, frameIdx, signal)
          .catch(() => undefined)
          .finally(() => {
            slot.activeLoads--;
            pump();
          });
      }
    };

    pump();
  }

  private prioritizeSlotFrame(slot: RegionSlotState, frameIdx: number): void {
    if (!slot.meta) return;
    if (frameIdx < 0 || frameIdx >= slot.meta.frameCount) return;
    const pos = slot.pendingQueue.indexOf(frameIdx);
    if (pos > 0) {
      slot.pendingQueue.splice(pos, 1);
      slot.pendingQueue.unshift(frameIdx);
    }
  }

  private async loadSingleFrame(
    slot: RegionSlotState,
    meta: WaveRegionMeta,
    index: number,
    signal: AbortSignal
  ): Promise<void> {
    const url = formatFrameUrl(meta, index);
    const resp = await fetch(url, { signal });
    if (!resp.ok) return;
    const blob = await resp.blob();
    if (signal.aborted || slot.meta?.key !== meta.key) return;

    const bitmap = await this.decodeBlob(blob);
    try {
      if (signal.aborted || slot.meta?.key !== meta.key) return;
      const rgba = this.extractRgba(bitmap, bitmap.width, bitmap.height);
      slot.frames[index] = {
        width: bitmap.width,
        height: bitmap.height,
        rgba,
      };

      if (this.gl && !slot.glTextures[index]) {
        const wrapS = this.shouldWrapHorizontally(slot);
        slot.glTextures[index] = this.createFrameTextureFromSource(this.gl, bitmap, wrapS);
      }

      slot.loadedCount = slot.frames.reduce((acc, item) => acc + (item ? 1 : 0), 0);
      this.emitProgress();

      if (index === 0 && !slot.firstFrameNotified) {
        slot.firstFrameNotified = true;
        this.onFirstFrameCb?.();
      }
      this.glDirty = true;
      this.renderGL();
    } finally {
      if ('close' in bitmap && typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  }

  private async decodeBlob(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(blob, {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        });
      } catch {
        return await createImageBitmap(blob);
      }
    }

    const objUrl = URL.createObjectURL(blob);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Gagal memuat gambar frame gelombang.'));
        img.src = objUrl;
      });
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  private extractRgba(
    source: ImageBitmap | HTMLImageElement,
    width: number,
    height: number
  ): Uint8ClampedArray {
    if (!this.decodeCanvas) {
      this.decodeCanvas = document.createElement('canvas');
      this.decodeCtx = this.decodeCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.decodeCanvas || !this.decodeCtx) {
      return new Uint8ClampedArray(width * height * 4);
    }
    if (this.decodeCanvas.width !== width) this.decodeCanvas.width = width;
    if (this.decodeCanvas.height !== height) this.decodeCanvas.height = height;
    this.decodeCtx.clearRect(0, 0, width, height);
    this.decodeCtx.drawImage(source, 0, 0, width, height);
    return new Uint8ClampedArray(this.decodeCtx.getImageData(0, 0, width, height).data);
  }

  private createLutTexture(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    pixels: Uint8Array
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return tex;
  }

  private createDummyEmptyTexture(
    gl: WebGLRenderingContext | WebGL2RenderingContext
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(4)
    );
    return tex;
  }

  private createFrameTextureFromSource(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    source: ImageBitmap | HTMLImageElement,
    wrapHorizontal: boolean
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      wrapHorizontal ? gl.REPEAT : gl.CLAMP_TO_EDGE
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  private createFrameTextureFromRgba(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    frame: CpuFrameData,
    wrapHorizontal: boolean
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      wrapHorizontal ? gl.REPEAT : gl.CLAMP_TO_EDGE
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const bytes = new Uint8Array(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.byteLength);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      frame.width,
      frame.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      bytes
    );
    return tex;
  }

  private clearSlotGlTextures(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    slot: RegionSlotState
  ): void {
    for (const tex of slot.glTextures) {
      if (tex) gl.deleteTexture(tex);
    }
    slot.glTextures = [];
  }

  private cancelSlotLoading(slot: RegionSlotState): void {
    slot.loadAbort?.abort();
    slot.loadAbort = null;
    slot.pendingQueue = [];
    slot.activeLoads = 0;
  }
}

export async function mountMiniGlobePreview(
  container: HTMLElement,
  opts?: { onReady?: () => void }
): Promise<OrthographicGlobe> {
  let readyFired = false;
  const globe = new OrthographicGlobe({
    container,
    miniMode: true,
    autoRotateDegPerSec: 2.2,
    initialCenter: [110.0, -3.0],
    initialZoom: 1.45,
    onFirstFrame() {
      if (!readyFired) {
        readyFired = true;
        opts?.onReady?.();
      }
    },
  });

  globe.setStreamlinesEnabled(true);

  try {
    const resp = await fetch('/data/waves/manifest.json');
    if (resp.ok) {
      const manifest = (await resp.json()) as WaveManifest;
      globe.setLimits(manifest.hsMax, manifest.tpMax);
      const globalKey = manifest.globalRegion || 'global';
      const globalMeta = manifest.regions[globalKey];
      if (globalMeta) {
        globe.setGlobalRegion(globalMeta);
      }
      const indoMeta = manifest.regions.indonesia;
      if (indoMeta) {
        globe.setOverlayRegion(indoMeta);
      }
    }
  } catch {
    // Keep interactive base globe visible if manifest fetch fails momentarily
  }

  return globe;
}
