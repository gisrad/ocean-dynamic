import maplibregl from 'maplibre-gl';
import type { WavePaletteMode, WaveRegionMeta } from './ocean-shared';
import { ensureLandMask, isLandPointSync } from './land-mask';

export interface WaveSample {
  hs: number;
  tp: number;
  dir: number;
  isOcean: boolean;
}

export interface WaveLoadProgress {
  loaded: number;
  total: number;
}

export interface WaveLayerOptions {
  hsMax?: number;
  tpMax?: number;
  onProgress?: (loaded: number, total: number) => void;
  onFirstFrame?: () => void;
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

const DEFAULT_HS_MAX = 12.0;
const DEFAULT_TP_MAX = 25.0;
const SLOT_LOAD_CONCURRENCY = 3;
const PRIORITY_FRAME_COUNT = 9;
const WORLD_OFFSETS = [-1, 0, 1] as const;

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

function wrapLon180(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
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
  const clamped = Math.max(0, Math.min(1, lin));
  const s = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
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
    const f = span > 1e-6 ? Math.max(0, Math.min(1, (t - lo.t) / span)) : 0;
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
    return { t: Math.max(0, Math.min(1, val / divisor)), r, g, b };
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

const VERT_SRC_GL2 = `#version 300 es
precision highp float;
in vec2 a_pos;
in float a_worldOffset;
uniform mat4 u_matrix;
out vec2 v_mercPos;
void main() {
  gl_Position = u_matrix * vec4(a_pos.x + a_worldOffset, a_pos.y, 0.0, 1.0);
  v_mercPos = a_pos;
}`;

const FRAG_SRC_GL2 = `#version 300 es
precision highp float;
in vec2 v_mercPos;
uniform sampler2D u_globalTexA;
uniform sampler2D u_globalTexB;
uniform sampler2D u_overlayTexA;
uniform sampler2D u_overlayTexB;
uniform sampler2D u_lut;
uniform vec4 u_globalBbox;
uniform vec4 u_overlayBbox;
uniform float u_globalMix;
uniform float u_overlayMix;
uniform float u_hasGlobal;
uniform float u_hasOverlay;
uniform float u_opacity;
uniform float u_hsMax;
uniform float u_contourStrength;
out vec4 fragColor;

void main() {
  float rawLon = v_mercPos.x * 360.0 - 180.0;
  float lonDeg = mod(rawLon + 180.0, 360.0) - 180.0;
  float latRad = atan(sinh(3.14159265359 * (1.0 - 2.0 * v_mercPos.y)));
  float latDeg = latRad * 57.2957795131;

  float gHs = 0.0;
  float gAlpha = 0.0;
  if (u_hasGlobal > 0.5) {
    float ug = (lonDeg - u_globalBbox.x) / max(1e-5, u_globalBbox.z - u_globalBbox.x);
    float vg = (u_globalBbox.w - latDeg) / max(1e-5, u_globalBbox.w - u_globalBbox.y);
    if (ug >= 0.0 && ug <= 1.0 && vg >= 0.0 && vg <= 1.0) {
      vec4 gA = texture(u_globalTexA, vec2(ug, vg));
      vec4 gB = texture(u_globalTexB, vec2(ug, vg));
      float gMask = mix(gA.a, gB.a, u_globalMix);
      if (gMask >= 0.15) {
        float wA = gA.a * (1.0 - u_globalMix);
        float wB = gB.a * u_globalMix;
        float wSum = max(wA + wB, 1e-4);
        gHs = clamp((gA.r * wA + gB.r * wB) / wSum, 0.0, 1.0);
        gAlpha = smoothstep(0.15, 0.65, gMask);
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
  } else {
    discard;
  }

  if (edgeAlpha < 0.004) discard;

  vec4 lut = texture(u_lut, vec2(hsNorm, 0.5));
  float hsMeters = hsNorm * u_hsMax;
  if (u_contourStrength > 0.0 && hsMeters > 0.25) {
    float f = abs(fract(hsMeters * 2.0) - 0.5);
    float fw = max(fwidth(hsMeters * 2.0), 0.02);
    float contour = 1.0 - smoothstep(0.0, fw * 1.15, f);
    lut.rgb *= (1.0 - u_contourStrength * contour);
  }

  float outAlpha = clamp(lut.a * u_opacity * edgeAlpha, 0.0, 1.0);
  fragColor = vec4(lut.rgb * outAlpha, outAlpha);
}`;

const VERT_SRC_GL1 = `
precision highp float;
attribute vec2 a_pos;
attribute float a_worldOffset;
uniform mat4 u_matrix;
varying vec2 v_mercPos;
void main() {
  gl_Position = u_matrix * vec4(a_pos.x + a_worldOffset, a_pos.y, 0.0, 1.0);
  v_mercPos = a_pos;
}`;

const FRAG_SRC_GL1 = `
precision highp float;
varying vec2 v_mercPos;
uniform sampler2D u_globalTexA;
uniform sampler2D u_globalTexB;
uniform sampler2D u_overlayTexA;
uniform sampler2D u_overlayTexB;
uniform sampler2D u_lut;
uniform vec4 u_globalBbox;
uniform vec4 u_overlayBbox;
uniform float u_globalMix;
uniform float u_overlayMix;
uniform float u_hasGlobal;
uniform float u_hasOverlay;
uniform float u_opacity;
uniform float u_hsMax;
uniform float u_contourStrength;

void main() {
  float rawLon = v_mercPos.x * 360.0 - 180.0;
  float lonDeg = mod(rawLon + 180.0, 360.0) - 180.0;
  float expVal = exp(3.14159265359 * (1.0 - 2.0 * v_mercPos.y));
  float sinhVal = 0.5 * (expVal - 1.0 / expVal);
  float latRad = atan(sinhVal);
  float latDeg = latRad * 57.2957795131;

  float gHs = 0.0;
  float gAlpha = 0.0;
  if (u_hasGlobal > 0.5) {
    float ug = (lonDeg - u_globalBbox.x) / max(1e-5, u_globalBbox.z - u_globalBbox.x);
    float vg = (u_globalBbox.w - latDeg) / max(1e-5, u_globalBbox.w - u_globalBbox.y);
    if (ug >= 0.0 && ug <= 1.0 && vg >= 0.0 && vg <= 1.0) {
      vec4 gA = texture2D(u_globalTexA, vec2(ug, vg));
      vec4 gB = texture2D(u_globalTexB, vec2(ug, vg));
      float gMask = mix(gA.a, gB.a, u_globalMix);
      if (gMask >= 0.15) {
        float wA = gA.a * (1.0 - u_globalMix);
        float wB = gB.a * u_globalMix;
        float wSum = max(wA + wB, 1e-4);
        gHs = clamp((gA.r * wA + gB.r * wB) / wSum, 0.0, 1.0);
        gAlpha = smoothstep(0.15, 0.65, gMask);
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
  } else {
    discard;
  }

  if (edgeAlpha < 0.004) discard;

  vec4 lut = texture2D(u_lut, vec2(hsNorm, 0.5));
  float hsMeters = hsNorm * u_hsMax;
  if (u_contourStrength > 0.0 && hsMeters > 0.25) {
    float f = abs(fract(hsMeters * 2.0) - 0.5);
    float contour = 1.0 - smoothstep(0.0, 0.045, f);
    lut.rgb *= (1.0 - u_contourStrength * contour);
  }

  float outAlpha = clamp(lut.a * u_opacity * edgeAlpha, 0.0, 1.0);
  gl_FragColor = vec4(lut.rgb * outAlpha, outAlpha);
}`;

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Gagal membuat shader WebGL untuk lapisan gelombang.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Kompilasi shader gelombang gagal: ${info}`);
  }
  return shader;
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

export class WaveWebGLLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'ocean-wave-raster';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private isWebGL2 = false;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private aPosLoc = -1;
  private aWorldOffsetLoc = -1;

  private uMatrixLoc: WebGLUniformLocation | null = null;
  private uGlobalTexALoc: WebGLUniformLocation | null = null;
  private uGlobalTexBLoc: WebGLUniformLocation | null = null;
  private uOverlayTexALoc: WebGLUniformLocation | null = null;
  private uOverlayTexBLoc: WebGLUniformLocation | null = null;
  private uLutLoc: WebGLUniformLocation | null = null;
  private uGlobalBboxLoc: WebGLUniformLocation | null = null;
  private uOverlayBboxLoc: WebGLUniformLocation | null = null;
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

  private currentFrame = 0;
  private opacity = 0.92;
  private palette: WavePaletteMode = 'broadcast';
  private hsMax: number;
  private tpMax: number;

  // 3 world copies * 6 vertices * 3 floats (x, y, worldOffset) = 54 floats
  private quadVertices = new Float32Array(WORLD_OFFSETS.length * 6 * 3);
  private vertexCount = WORLD_OFFSETS.length * 6;
  private hasQuadGeometry = false;

  private decodeCanvas: HTMLCanvasElement | null = null;
  private decodeCtx: CanvasRenderingContext2D | null = null;

  private onProgressCb?: (loaded: number, total: number) => void;
  private onFirstFrameCb?: () => void;

  constructor(options: WaveLayerOptions = {}) {
    this.hsMax = options.hsMax ?? DEFAULT_HS_MAX;
    this.tpMax = options.tpMax ?? DEFAULT_TP_MAX;
    this.onProgressCb = options.onProgress;
    this.onFirstFrameCb = options.onFirstFrame;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;
    void ensureLandMask().then((mask) => {
      if (mask) this.map?.triggerRepaint();
    });
    this.isWebGL2 =
      typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

    const vertSrc = this.isWebGL2 ? VERT_SRC_GL2 : VERT_SRC_GL1;
    const fragSrc = this.isWebGL2 ? FRAG_SRC_GL2 : FRAG_SRC_GL1;

    const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Gagal membuat program WebGL gelombang.');
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || 'Unknown link error';
      gl.deleteProgram(program);
      throw new Error(`Tautan shader gelombang gagal: ${info}`);
    }

    this.program = program;
    this.aPosLoc = gl.getAttribLocation(program, 'a_pos');
    this.aWorldOffsetLoc = gl.getAttribLocation(program, 'a_worldOffset');
    this.uMatrixLoc = gl.getUniformLocation(program, 'u_matrix');
    this.uGlobalTexALoc = gl.getUniformLocation(program, 'u_globalTexA');
    this.uGlobalTexBLoc = gl.getUniformLocation(program, 'u_globalTexB');
    this.uOverlayTexALoc = gl.getUniformLocation(program, 'u_overlayTexA');
    this.uOverlayTexBLoc = gl.getUniformLocation(program, 'u_overlayTexB');
    this.uLutLoc = gl.getUniformLocation(program, 'u_lut');
    this.uGlobalBboxLoc = gl.getUniformLocation(program, 'u_globalBbox');
    this.uOverlayBboxLoc = gl.getUniformLocation(program, 'u_overlayBbox');
    this.uGlobalMixLoc = gl.getUniformLocation(program, 'u_globalMix');
    this.uOverlayMixLoc = gl.getUniformLocation(program, 'u_overlayMix');
    this.uHasGlobalLoc = gl.getUniformLocation(program, 'u_hasGlobal');
    this.uHasOverlayLoc = gl.getUniformLocation(program, 'u_hasOverlay');
    this.uOpacityLoc = gl.getUniformLocation(program, 'u_opacity');
    this.uHsMaxLoc = gl.getUniformLocation(program, 'u_hsMax');
    this.uContourLoc = gl.getUniformLocation(program, 'u_contourStrength');

    this.vertexBuffer = gl.createBuffer();
    if (this.isWebGL2) {
      const gl2 = gl as WebGL2RenderingContext;
      this.vao = gl2.createVertexArray();
      gl2.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.quadVertices, gl.DYNAMIC_DRAW);
      if (this.aPosLoc >= 0) {
        gl.enableVertexAttribArray(this.aPosLoc);
        gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 12, 0);
      }
      if (this.aWorldOffsetLoc >= 0) {
        gl.enableVertexAttribArray(this.aWorldOffsetLoc);
        gl.vertexAttribPointer(this.aWorldOffsetLoc, 1, gl.FLOAT, false, 12, 8);
      }
      gl2.bindVertexArray(null);
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.quadVertices, gl.DYNAMIC_DRAW);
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

    this.updateQuadGeometry();
    this.syncCachedFramesToGpu(this.globalSlot);
    this.syncCachedFramesToGpu(this.overlaySlot);
  }

  onRemove(_map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.cancelSlotLoading(this.globalSlot);
    this.cancelSlotLoading(this.overlaySlot);
    this.clearSlotGlTextures(gl, this.globalSlot);
    this.clearSlotGlTextures(gl, this.overlaySlot);

    if (this.lutBroadcastTex) gl.deleteTexture(this.lutBroadcastTex);
    if (this.lutCrameriTex) gl.deleteTexture(this.lutCrameriTex);
    if (this.dummyEmptyTex) gl.deleteTexture(this.dummyEmptyTex);
    if (this.vertexBuffer) gl.deleteBuffer(this.vertexBuffer);
    if (this.vao && this.isWebGL2) {
      (gl as WebGL2RenderingContext).deleteVertexArray(this.vao);
    }
    if (this.program) gl.deleteProgram(this.program);

    this.lutBroadcastTex = null;
    this.lutCrameriTex = null;
    this.dummyEmptyTex = null;
    this.vertexBuffer = null;
    this.vao = null;
    this.program = null;
    this.gl = null;
    this.map = null;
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
      this.map?.triggerRepaint();
    }
  }

  setGlobalRegion(meta: WaveRegionMeta): void {
    if (isSameRegionMeta(this.globalSlot.meta, meta)) {
      return;
    }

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

    this.updateQuadGeometry();
    this.syncCachedFramesToGpu(this.globalSlot);
    this.startSlotLoad(this.globalSlot);
    this.map?.triggerRepaint();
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
      this.updateQuadGeometry();
      this.emitProgress();
      this.map?.triggerRepaint();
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
      this.currentFrame = Math.max(0, Math.min(this.currentFrame, activeCount - 1));
    }

    this.updateQuadGeometry();
    this.syncCachedFramesToGpu(this.overlaySlot);
    this.startSlotLoad(this.overlaySlot);
    this.map?.triggerRepaint();
  }

  /**
   * Backward-compatible wrapper routing 'global' to base global layer
   * and regional grids to the feathered high-resolution overlay.
   */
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
    this.currentFrame = Math.max(0, Math.min(maxIdx, frameFloat));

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

    this.map?.triggerRepaint();
  }

  setOpacity(opacity: number): void {
    this.opacity = Math.max(0, Math.min(1, opacity));
    this.map?.triggerRepaint();
  }

  getOpacity(): number {
    return this.opacity;
  }

  setPalette(mode: WavePaletteMode): void {
    if (this.palette === mode) return;
    this.palette = mode;
    this.map?.triggerRepaint();
  }

  getPalette(): WavePaletteMode {
    return this.palette;
  }

  getLoadProgress(): WaveLoadProgress {
    const activeSlot = this.overlaySlot.meta ? this.overlaySlot : this.globalSlot;
    return {
      loaded: activeSlot.loadedCount,
      total: activeSlot.meta?.frameCount ?? 0,
    };
  }

  sampleAt(lon: number, lat: number, frameFloat?: number): WaveSample | null {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    const wrappedLon = wrapLon180(lon);
    if (isLandPointSync(wrappedLon, lat)) {
      return { hs: 0, tp: 0, dir: 0, isOcean: false };
    }
    const refFrame = frameFloat ?? this.currentFrame;

    if (this.overlaySlot.meta) {
      const [lonMin, latMin, lonMax, latMax] = this.overlaySlot.meta.bbox;
      if (
        wrappedLon >= lonMin &&
        wrappedLon <= lonMax &&
        lat >= latMin &&
        lat <= latMax
      ) {
        const overlayFrame = this.resolveSlotFrame(this.overlaySlot, refFrame);
        const overlaySample = this.sampleSlotAt(
          this.overlaySlot,
          wrappedLon,
          lat,
          overlayFrame
        );
        if (overlaySample) {
          return overlaySample;
        }
      }
    }

    if (this.globalSlot.meta) {
      const [lonMin, latMin, lonMax, latMax] = this.globalSlot.meta.bbox;
      if (
        wrappedLon >= lonMin &&
        wrappedLon <= lonMax &&
        lat >= latMin &&
        lat <= latMax
      ) {
        const globalFrame = this.resolveSlotFrame(this.globalSlot, refFrame);
        return this.sampleSlotAt(this.globalSlot, wrappedLon, lat, globalFrame);
      }
    }

    return null;
  }

  render(
    gl: WebGLRenderingContext | WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    if (!this.program || !this.hasQuadGeometry || this.opacity <= 0.002) return;

    const globalPair = this.resolveSlotTextures(this.globalSlot, this.currentFrame);
    const overlayPair = this.resolveSlotTextures(this.overlaySlot, this.currentFrame);
    if (!globalPair && !overlayPair) return;

    const lutTex = this.palette === 'crameri' ? this.lutCrameriTex : this.lutBroadcastTex;
    if (!lutTex) return;

    const optAny = options as unknown as {
      defaultProjectionData?: { mainMatrix?: ArrayLike<number> };
      modelViewProjectionMatrix?: ArrayLike<number>;
    };
    const rawMatrix =
      optAny?.defaultProjectionData?.mainMatrix ??
      optAny?.modelViewProjectionMatrix ??
      (options as unknown as ArrayLike<number>);
    if (!rawMatrix) return;

    const matrix = rawMatrix instanceof Float32Array ? rawMatrix : new Float32Array(rawMatrix);
    const fallbackTex = this.dummyEmptyTex ?? globalPair?.texA ?? overlayPair?.texA ?? lutTex;

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.uniformMatrix4fv(this.uMatrixLoc, false, matrix);
    gl.uniform4fv(this.uGlobalBboxLoc, this.globalSlot.bboxVec);
    gl.uniform4fv(this.uOverlayBboxLoc, this.overlaySlot.bboxVec);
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
      gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
      gl2.bindVertexArray(null);
    } else if (this.vertexBuffer && this.aPosLoc >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.enableVertexAttribArray(this.aPosLoc);
      gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 12, 0);
      if (this.aWorldOffsetLoc >= 0) {
        gl.enableVertexAttribArray(this.aWorldOffsetLoc);
        gl.vertexAttribPointer(this.aWorldOffsetLoc, 1, gl.FLOAT, false, 12, 8);
      }
      gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
    }

    gl.activeTexture(gl.TEXTURE0);
  }

  destroy(): void {
    this.cancelSlotLoading(this.globalSlot);
    this.cancelSlotLoading(this.overlaySlot);
    if (this.gl) {
      this.clearSlotGlTextures(this.gl, this.globalSlot);
      this.clearSlotGlTextures(this.gl, this.overlaySlot);
    }
    this.globalSlot.frames = [];
    this.overlaySlot.frames = [];
    this.overlayCpuCache.clear();
  }

  private getPrimaryFrameCount(): number {
    return this.overlaySlot.meta?.frameCount ?? this.globalSlot.meta?.frameCount ?? 0;
  }

  private resolveSlotFrame(slot: RegionSlotState, refFrame: number): number {
    const meta = slot.meta;
    if (!meta || meta.frameCount <= 1) return 0;
    const primaryCount = this.getPrimaryFrameCount();
    if (primaryCount > 1 && meta.frameCount !== primaryCount) {
      const frac = Math.max(0, Math.min(1, refFrame / (primaryCount - 1)));
      return frac * (meta.frameCount - 1);
    }
    return Math.max(0, Math.min(meta.frameCount - 1, refFrame));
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

    const hs = sampleA.hs * (1 - alphaT) + sampleB.hs * alphaT;
    const tp = sampleA.tp * (1 - alphaT) + sampleB.tp * alphaT;
    const radA = (sampleA.dir * Math.PI) / 180;
    const radB = (sampleB.dir * Math.PI) / 180;
    const cosMix = (1 - alphaT) * Math.cos(radA) + alphaT * Math.cos(radB);
    const sinMix = (1 - alphaT) * Math.sin(radA) + alphaT * Math.sin(radB);
    const dir =
      Math.hypot(cosMix, sinMix) > 1e-5
        ? ((Math.atan2(sinMix, cosMix) * 180) / Math.PI + 360) % 360
        : sampleA.dir;

    return {
      hs,
      tp,
      dir,
      isOcean: true,
    };
  }

  private sampleSingleFrame(frame: CpuFrameData, u: number, v: number): WaveSample | null {
    const { width, height, rgba } = frame;
    if (width <= 1 || height <= 1) return null;

    const px = Math.max(0, Math.min(width - 1, u * (width - 1)));
    const py = Math.max(0, Math.min(height - 1, v * (height - 1)));
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = px - x0;
    const fy = py - y0;

    const weights = [
      (1 - fx) * (1 - fy),
      fx * (1 - fy),
      (1 - fx) * fy,
      fx * fy,
    ];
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
      const alpha = rgba[idx + 3];
      if (alpha < 128) continue;

      oceanWeight += w;
      hsSum += w * (rgba[idx] / 255) * this.hsMax;
      tpSum += w * (rgba[idx + 1] / 255) * this.tpMax;

      const bVal = rgba[idx + 2];
      if (bVal < 255) {
        const deg = (bVal / 254) * 360;
        const rad = (deg * Math.PI) / 180;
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
        ? ((Math.atan2(dirSin, dirCos) * 180) / Math.PI + 360) % 360
        : 0;

    return {
      hs,
      tp,
      dir,
      isOcean: true,
    };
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

  private updateQuadGeometry(): void {
    const g = this.globalSlot.meta?.bbox;
    const o = this.overlaySlot.meta?.bbox;
    if (!g && !o) {
      this.hasQuadGeometry = false;
      return;
    }

    const lonMin = g && o ? Math.min(g[0], o[0]) : (g ?? o)![0];
    const latMin = Math.max(-85, g && o ? Math.min(g[1], o[1]) : (g ?? o)![1]);
    const lonMax = g && o ? Math.max(g[2], o[2]) : (g ?? o)![2];
    const latMax = Math.min(85, g && o ? Math.max(g[3], o[3]) : (g ?? o)![3]);

    const nw = maplibregl.MercatorCoordinate.fromLngLat([lonMin, latMax]);
    const se = maplibregl.MercatorCoordinate.fromLngLat([lonMax, latMin]);
    const isFullLon = lonMin <= -179.999 && lonMax >= 179.999;
    const x0 = isFullLon ? 0.0 : nw.x;
    const y0 = nw.y;
    const x1 = isFullLon ? 1.0 : se.x;
    const y1 = se.y;

    let cursor = 0;
    for (const offset of WORLD_OFFSETS) {
      this.quadVertices[cursor++] = x0;
      this.quadVertices[cursor++] = y0;
      this.quadVertices[cursor++] = offset;

      this.quadVertices[cursor++] = x1;
      this.quadVertices[cursor++] = y0;
      this.quadVertices[cursor++] = offset;

      this.quadVertices[cursor++] = x0;
      this.quadVertices[cursor++] = y1;
      this.quadVertices[cursor++] = offset;

      this.quadVertices[cursor++] = x0;
      this.quadVertices[cursor++] = y1;
      this.quadVertices[cursor++] = offset;

      this.quadVertices[cursor++] = x1;
      this.quadVertices[cursor++] = y0;
      this.quadVertices[cursor++] = offset;

      this.quadVertices[cursor++] = x1;
      this.quadVertices[cursor++] = y1;
      this.quadVertices[cursor++] = offset;
    }

    this.hasQuadGeometry = true;
    this.uploadGeometryToGpu();
  }

  private uploadGeometryToGpu(): void {
    if (!this.gl || !this.vertexBuffer) return;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.vertexBuffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this.quadVertices, this.gl.DYNAMIC_DRAW);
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
      this.map?.triggerRepaint();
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
