import type maplibregl from 'maplibre-gl';
import type { WaveSample } from './wave-layer';

export interface ParticleFlowController extends maplibregl.CustomLayerInterface {
  setEnabled(enabled: boolean): void;
  setAct2Dimmed(dimmed: boolean): void;
  isEnabled(): boolean;
  resize(): void;
  destroy(): void;
}

const PARTICLE_COUNT = 1100;
const TRAIL_FADE_ALPHA = 0.088;
const ACT2_ALPHA = 0.24;

const VERT_PARTICLE = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_pos * 0.5 + 0.5;
}
`;

const FRAG_PARTICLE = `
precision mediump float;
uniform sampler2D u_trailTex;
uniform float u_alpha;
varying vec2 v_uv;
void main() {
  vec4 c = texture2D(u_trailTex, v_uv);
  gl_FragColor = vec4(c.rgb * u_alpha, c.a * u_alpha);
}
`;

function clamp(val: number, lo: number, hi: number): number {
  return val < lo ? lo : val > hi ? hi : val;
}

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * Vector-masked MapLibre WebGL CustomLayer for flowing wave streamlines.
 * Inserted right BEFORE `ocean-land-fill` so natural land polygons cleanly clip
 * shorelines without any particle crossing over continents, islands, or UI cards.
 */
export function createParticleFlow(
  map: maplibregl.Map,
  sampleFn: (lon: number, lat: number) => WaveSample | null
): ParticleFlowController {
  const trailCanvas = document.createElement('canvas');
  const ctx = trailCanvas.getContext('2d');

  const px = new Float32Array(PARTICLE_COUNT);
  const py = new Float32Array(PARTICLE_COUNT);
  const age = new Float32Array(PARTICLE_COUNT);
  const maxAge = new Float32Array(PARTICLE_COUNT);

  let widthCss = 1;
  let heightCss = 1;
  let dpr = 1;
  let enabled = false;
  let act2Dimmed = false;
  let mapMoving = false;
  let lastTs = 0;
  let destroyed = false;

  let glRef: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vbo: WebGLBuffer | null = null;
  let tex: WebGLTexture | null = null;
  let aPosLoc = -1;
  let uTexLoc: WebGLUniformLocation | null = null;
  let uAlphaLoc: WebGLUniformLocation | null = null;

  const isOceanScreen = (cx: number, cy: number): WaveSample | null => {
    if (cx < 0 || cx > widthCss || cy < 0 || cy > heightCss) return null;
    const lngLat = map.unproject([cx, cy]);
    const sample = sampleFn(lngLat.lng, lngLat.lat);
    if (!sample || !sample.isOcean) return null;
    return sample;
  };

  const spawnParticle = (idx: number, randomizeInitialAge = false): void => {
    const w = Math.max(1, widthCss);
    const h = Math.max(1, heightCss);
    let chosenX = -9999;
    let chosenY = -9999;

    for (let attempt = 0; attempt < 9; attempt++) {
      const cx = Math.random() * w;
      const cy = Math.random() * h;
      if (isOceanScreen(cx, cy)) {
        chosenX = cx;
        chosenY = cy;
        break;
      }
    }

    px[idx] = chosenX;
    py[idx] = chosenY;
    const life = 46 + Math.random() * 68;
    maxAge[idx] = life;
    age[idx] = randomizeInitialAge ? Math.random() * life * 0.85 : 0;
  };

  const seedAll = (): void => {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      spawnParticle(i, true);
    }
  };

  const clearCanvas = (): void => {
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, trailCanvas.width, trailCanvas.height);
    ctx.restore();
  };

  const resize = (): void => {
    const container = map.getContainer();
    const nextW = Math.max(1, container.clientWidth || window.innerWidth);
    const nextH = Math.max(1, container.clientHeight || window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    widthCss = nextW;
    heightCss = nextH;

    const targetW = Math.round(nextW * dpr);
    const targetH = Math.round(nextH * dpr);
    if (trailCanvas.width !== targetW || trailCanvas.height !== targetH) {
      trailCanvas.width = targetW;
      trailCanvas.height = targetH;
    }
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    seedAll();
  };

  const stepTrails = (now: number): void => {
    if (!ctx || widthCss <= 1 || heightCss <= 1) return;

    const dtMs = lastTs > 0 ? Math.min(50, Math.max(8, now - lastTs)) : 16.667;
    lastTs = now;
    const dtScale = dtMs / 16.667;
    const bearingRad = (map.getBearing() * Math.PI) / 180;

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(0, 0, 0, ${TRAIL_FADE_ALPHA})`;
    ctx.fillRect(0, 0, widthCss, heightCss);
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';

    // Bucket trails into calm (cool mist) vs energetic (luminous bioluminescent cyan)
    const calmSegments: number[] = [];
    const surgeSegments: number[] = [];

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const x = px[i];
      const y = py[i];

      if (age[i] >= maxAge[i] || x < 0 || x > widthCss || y < 0 || y > heightCss) {
        spawnParticle(i, false);
        continue;
      }

      const sample = isOceanScreen(x, y);
      if (!sample) {
        spawnParticle(i, false);
        continue;
      }

      const propDeg = (sample.dir + 180) % 360;
      const screenRad = (propDeg * Math.PI) / 180 - bearingRad;
      const speed = clamp(0.45 + sample.hs * 0.32, 0.45, 2.45) * dtScale;
      const vx = Math.sin(screenRad) * speed;
      const vy = -Math.cos(screenRad) * speed;

      const midX = x + vx * 0.5;
      const midY = y + vy * 0.5;
      const nx = x + vx;
      const ny = y + vy;

      if (!isOceanScreen(midX, midY) || !isOceanScreen(nx, ny)) {
        spawnParticle(i, false);
        continue;
      }

      if (sample.hs >= 2.2) {
        surgeSegments.push(x, y, nx, ny);
      } else {
        calmSegments.push(x, y, nx, ny);
      }

      px[i] = nx;
      py[i] = ny;
      age[i] += dtScale;
    }

    if (calmSegments.length > 0) {
      ctx.strokeStyle = 'rgba(218, 244, 255, 0.62)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < calmSegments.length; i += 4) {
        ctx.moveTo(calmSegments[i], calmSegments[i + 1]);
        ctx.lineTo(calmSegments[i + 2], calmSegments[i + 3]);
      }
      ctx.stroke();
    }

    if (surgeSegments.length > 0) {
      ctx.strokeStyle = 'rgba(130, 255, 232, 0.82)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < surgeSegments.length; i += 4) {
        ctx.moveTo(surgeSegments[i], surgeSegments[i + 1]);
        ctx.lineTo(surgeSegments[i + 2], surgeSegments[i + 3]);
      }
      ctx.stroke();
    }

    ctx.restore();
  };

  const onMoveStart = (): void => {
    mapMoving = true;
    clearCanvas();
  };

  const onMoveEnd = (): void => {
    mapMoving = false;
    lastTs = 0;
    if (enabled && !destroyed) {
      seedAll();
      map.triggerRepaint();
    }
  };

  const onResize = (): void => {
    resize();
    if (enabled && !destroyed) map.triggerRepaint();
  };

  map.on('movestart', onMoveStart);
  map.on('moveend', onMoveEnd);
  map.on('resize', onResize);

  resize();

  const layer: ParticleFlowController = {
    id: 'ocean-particle-flow',
    type: 'custom',
    renderingMode: '2d',

    onAdd(_map, gl): void {
      glRef = gl;
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_PARTICLE);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_PARTICLE);
      if (!vs || !fs) return;
      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return;
      }
      program = prog;
      aPosLoc = gl.getAttribLocation(prog, 'a_pos');
      uTexLoc = gl.getUniformLocation(prog, 'u_trailTex');
      uAlphaLoc = gl.getUniformLocation(prog, 'u_alpha');

      vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );

      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    },

    render(gl): void {
      if (destroyed || !enabled || mapMoving || !program || !vbo || !tex) return;

      stepTrails(performance.now());

      gl.useProgram(program);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, trailCanvas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

      gl.uniform1i(uTexLoc, 0);
      gl.uniform1f(uAlphaLoc, act2Dimmed ? ACT2_ALPHA : 1.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.enableVertexAttribArray(aPosLoc);
      gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      map.triggerRepaint();
    },

    onRemove(_map, gl): void {
      if (program) gl.deleteProgram(program);
      if (vbo) gl.deleteBuffer(vbo);
      if (tex) gl.deleteTexture(tex);
      program = null;
      vbo = null;
      tex = null;
      glRef = null;
    },

    setEnabled(next: boolean): void {
      if (destroyed) return;
      enabled = next;
      lastTs = 0;
      if (enabled) {
        resize();
        map.triggerRepaint();
      } else {
        clearCanvas();
        map.triggerRepaint();
      }
    },

    setAct2Dimmed(dimmed: boolean): void {
      act2Dimmed = dimmed;
      map.triggerRepaint();
    },

    isEnabled(): boolean {
      return enabled;
    },

    resize,

    destroy(): void {
      destroyed = true;
      clearCanvas();
      map.off('movestart', onMoveStart);
      map.off('moveend', onMoveEnd);
      map.off('resize', onResize);
      if (glRef) {
        this.onRemove?.(map, glRef);
      }
    },
  };

  return layer;
}
