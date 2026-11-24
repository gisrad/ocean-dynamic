import maplibregl from 'maplibre-gl';
import {
  classifyRobRisk,
  classifyWaveBmkg,
  DOM_IDS,
  formatWaveRange,
  type CoastalPeakCorridor,
  type UnitSystem,
} from './ocean-shared';
import type { ParticleFlowController } from './particle-flow';
import type { WaveWebGLLayer } from './wave-layer';

export interface CoastalAct2Options {
  map: maplibregl.Map;
  waveLayer: WaveWebGLLayer;
  particleFlow?: ParticleFlowController | null;
  sourceId?: string;
  glowLayerId?: string;
  coreLayerId?: string;
  onAct2Change?: (active: boolean) => void;
  onSelectCorridor?: (corridor: CoastalPeakCorridor) => void;
}

export interface StoryModeOptions {
  frameCount: number;
  corridors: CoastalPeakCorridor[];
  getUnit: () => UnitSystem;
  setFrame: (frameFloat: number) => void;
  onFrame?: () => void;
  onAct2Start?: () => void;
  onComplete?: () => void;
  onCancel?: () => void;
}

export interface CoastalAct2Controller {
  activate(corridors: CoastalPeakCorridor[], unit: UnitSystem): void;
  deactivate(immediate?: boolean): void;
  updateUnit(unit: UnitSystem): void;
  isActive(): boolean;
  startStoryMode(opts: StoryModeOptions): () => void;
  destroy(): void;
}

interface MarkerEntry {
  corridor: CoastalPeakCorridor;
  marker: maplibregl.Marker;
  wrapper: HTMLElement;
  card: HTMLButtonElement;
  rangeEl: HTMLElement;
}

interface HudRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const WAVE_OPACITY_ACT1 = 0.92;
const WAVE_OPACITY_ACT2 = 0.22;
const ACT2_FADE_IN_MS = 600;
const ACT2_FADE_OUT_MS = 500;
const CALLOUT_STAGGER_MS = 140;

const STORY_PHASE1_MS = 12000;
const STORY_PAUSE_MS = 500;
const STORY_PHASE2_MS = 7500;
const STORY_TOTAL_MS = STORY_PHASE1_MS + STORY_PAUSE_MS + STORY_PHASE2_MS;

const STYLE_ELEMENT_ID = 'coastal-callout-styles';

function ensureCalloutStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
@keyframes coastalCalloutIn {
  from { opacity: 0; transform: translateY(6px) scale(0.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.coastal-callout-wrap {
  pointer-events: none;
}
.coastal-callout-wrap .coastal-callout {
  display: inline-flex;
  flex-direction: column;
  gap: 3px;
  min-width: 108px;
  max-width: 204px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-left: 2px solid var(--callout-color, #18A89E);
  background: rgba(7, 12, 22, 0.88);
  color: #F3F6FA;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(8px);
  pointer-events: auto;
  cursor: pointer;
  text-align: left;
  font-family: "Overused Grotesk", var(--font-sans, system-ui, sans-serif);
  opacity: 0;
  animation: coastalCalloutIn 240ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
}
.coastal-callout-wrap .coastal-callout:hover {
  border-color: var(--callout-color, #18A89E);
  background: rgba(11, 18, 32, 0.96);
}
.coastal-callout-wrap .coastal-callout-name {
  font-size: 11px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.01em;
  color: #F3F6FA;
  white-space: nowrap;
}
.coastal-callout-wrap .coastal-callout-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: nowrap;
}
.coastal-callout-wrap .coastal-callout-range {
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  color: #D2DCE8;
  white-space: nowrap;
}
.coastal-callout-wrap .coastal-callout-rob {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  white-space: nowrap;
}
.coastal-callout-wrap .coastal-callout-rob-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}
.coastal-callout-wrap .coastal-callout-rob[data-rob="waspada"] {
  color: #FCD34D;
}
.coastal-callout-wrap .coastal-callout-rob[data-rob="waspada"] .coastal-callout-rob-dot {
  background: #F5A623;
  box-shadow: 0 0 6px rgba(245, 166, 35, 0.65);
}
.coastal-callout-wrap .coastal-callout-rob[data-rob="siaga"] {
  color: #FCA5A5;
}
.coastal-callout-wrap .coastal-callout-rob[data-rob="siaga"] .coastal-callout-rob-dot {
  background: #EF4444;
  box-shadow: 0 0 6px rgba(239, 68, 68, 0.72);
}
`;
  document.head.appendChild(style);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function createCoastalAct2Controller(
  options: CoastalAct2Options
): CoastalAct2Controller {
  const {
    map,
    waveLayer,
    particleFlow = null,
    sourceId = 'coastal-corridors',
    glowLayerId = 'coastal-glow',
    coreLayerId = 'coastal-core',
    onAct2Change,
    onSelectCorridor,
  } = options;

  let active = false;
  let opacityRafId: number | null = null;
  let staggerTimers: number[] = [];
  let markerEntries: MarkerEntry[] = [];
  let activeStoryCancel: (() => void) | null = null;

  ensureCalloutStyles();

  const stopOpacityAnim = (): void => {
    if (opacityRafId !== null) {
      cancelAnimationFrame(opacityRafId);
      opacityRafId = null;
    }
  };

  const animateWaveOpacity = (target: number, durationMs: number, immediate = false): void => {
    stopOpacityAnim();
    const startOpacity = waveLayer.getOpacity();
    if (immediate || durationMs <= 0 || Math.abs(target - startOpacity) < 1e-3) {
      waveLayer.setOpacity(target);
      return;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - t0) / durationMs);
      const eased = easeInOutCubic(progress);
      waveLayer.setOpacity(startOpacity + (target - startOpacity) * eased);
      if (progress < 1) {
        opacityRafId = requestAnimationFrame(step);
      } else {
        opacityRafId = null;
      }
    };
    opacityRafId = requestAnimationFrame(step);
  };

  const clearMarkers = (): void => {
    for (const timerId of staggerTimers) {
      window.clearTimeout(timerId);
    }
    staggerTimers = [];
    for (const entry of markerEntries) {
      entry.marker.remove();
    }
    markerEntries = [];
  };

  const setCorridorVisibility = (visible: boolean): void => {
    const val = visible ? 'visible' : 'none';
    if (map.getLayer(glowLayerId)) {
      map.setLayoutProperty(glowLayerId, 'visibility', val);
    }
    if (map.getLayer(coreLayerId)) {
      map.setLayoutProperty(coreLayerId, 'visibility', val);
    }
  };

  const updateGeoJsonSource = (corridors: CoastalPeakCorridor[]): void => {
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;

    source.setData({
      type: 'FeatureCollection',
      features: corridors.map((corridor) => {
        const bmkg = classifyWaveBmkg(corridor.peakHs);
        const segs =
          Array.isArray(corridor.segments) && corridor.segments.length > 0
            ? corridor.segments
            : [corridor.coordinates];
        return {
          type: 'Feature',
          properties: {
            id: corridor.id,
            shortName:
              corridor.shortName ||
              (corridor as CoastalPeakCorridor & { short?: string }).short ||
              corridor.name,
            peakHs: corridor.peakHs,
            robRisk: corridor.robRisk,
            color: bmkg.color,
          },
          geometry:
            segs.length > 1
              ? { type: 'MultiLineString', coordinates: segs }
              : { type: 'LineString', coordinates: segs[0] ?? corridor.coordinates },
        };
      }),
    });

    if (map.getLayer(glowLayerId)) {
      map.setPaintProperty(glowLayerId, 'line-width', 14);
      map.setPaintProperty(glowLayerId, 'line-blur', 8);
      map.setPaintProperty(glowLayerId, 'line-opacity', 0.82);
      map.setPaintProperty(glowLayerId, 'line-color', ['get', 'color']);
    }
    if (map.getLayer(coreLayerId)) {
      map.setPaintProperty(coreLayerId, 'line-width', 2.6);
      map.setPaintProperty(coreLayerId, 'line-color', ['get', 'color']);
    }
  };

  const readVisibleHudRects = (): HudRect[] => {
    const container = map.getContainer();
    const mapRect = container.getBoundingClientRect();
    const ids = [DOM_IDS.broadcastCard, DOM_IDS.clockCard, DOM_IDS.waveDock, 'cursor-telemetry'];
    const rects: HudRect[] = [];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      rects.push({
        left: r.left - mapRect.left - 4,
        top: r.top - mapRect.top - 4,
        right: r.right - mapRect.left + 4,
        bottom: r.bottom - mapRect.top + 4,
      });
    }
    return rects;
  };

  const syncMarkerVisibility = (): void => {
    if (!active || markerEntries.length === 0) return;
    const container = map.getContainer();
    const vw = container.clientWidth;
    const vh = container.clientHeight;
    if (vw <= 0 || vh <= 0) return;

    const hudRects = readVisibleHudRects();
    const centerLng = map.getCenter().lng;

    for (const entry of markerEntries) {
      const anchor = entry.corridor.labelAnchor;
      const offset = entry.corridor.labelOffset ?? [0, 0];
      const wrappedLng = anchor[0] + Math.round((centerLng - anchor[0]) / 360) * 360;
      const pt = map.project([wrappedLng, anchor[1]]);
      const px = pt.x + offset[0];
      const py = pt.y + offset[1];

      const inViewport =
        Number.isFinite(px) &&
        Number.isFinite(py) &&
        px >= 16 &&
        px <= vw - 16 &&
        py >= 56 &&
        py <= vh - 20;

      const behindHud =
        inViewport &&
        hudRects.some(
          (rect) =>
            px >= rect.left &&
            px <= rect.right &&
            py >= rect.top &&
            py <= rect.bottom
        );

      const visible = inViewport && !behindHud;
      entry.wrapper.style.visibility = visible ? '' : 'hidden';
      entry.card.style.pointerEvents = visible ? 'auto' : 'none';
    }
  };

  map.on('move', syncMarkerVisibility);
  map.on('moveend', syncMarkerVisibility);
  map.on('resize', syncMarkerVisibility);

  const createCalloutMarker = (corridor: CoastalPeakCorridor, unit: UnitSystem): MarkerEntry => {
    const bmkg = classifyWaveBmkg(corridor.peakHs);
    const shortLabel =
      corridor.shortName ||
      (corridor as CoastalPeakCorridor & { short?: string }).short ||
      corridor.name;

    const wrapper = document.createElement('div');
    wrapper.className = 'coastal-callout-wrap';

    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'coastal-callout';
    card.style.setProperty('--callout-color', bmkg.color);
    card.setAttribute(
      'aria-label',
      `${corridor.name}: ${formatWaveRange(corridor.rangeMinHs, corridor.rangeMaxHs, unit)}`
    );

    const nameEl = document.createElement('span');
    nameEl.className = 'coastal-callout-name';
    nameEl.textContent = shortLabel;

    const rowEl = document.createElement('span');
    rowEl.className = 'coastal-callout-row';

    const rangeEl = document.createElement('span');
    rangeEl.className = 'coastal-callout-range';
    rangeEl.textContent = formatWaveRange(corridor.rangeMinHs, corridor.rangeMaxHs, unit);
    rowEl.appendChild(rangeEl);

    if (corridor.robRisk !== 'rendah') {
      const robInfo = classifyRobRisk(corridor.totalCoastalSurgeM);
      const robEl = document.createElement('span');
      robEl.className = 'coastal-callout-rob';
      robEl.dataset.rob = corridor.robRisk;

      const dotEl = document.createElement('span');
      dotEl.className = 'coastal-callout-rob-dot';
      dotEl.setAttribute('aria-hidden', 'true');

      const txtEl = document.createElement('span');
      txtEl.textContent =
        corridor.robRisk === 'siaga'
          ? 'Siaga Rob'
          : robInfo.risk === 'waspada'
            ? 'Waspada Rob'
            : 'Rob';

      robEl.appendChild(dotEl);
      robEl.appendChild(txtEl);
      rowEl.appendChild(robEl);
    }

    card.appendChild(nameEl);
    card.appendChild(rowEl);

    card.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onSelectCorridor?.(corridor);
    });

    wrapper.appendChild(card);

    const marker = new maplibregl.Marker({
      element: wrapper,
      anchor: 'center',
      offset: corridor.labelOffset ?? [0, 0],
    })
      .setLngLat(corridor.labelAnchor)
      .addTo(map);

    return { corridor, marker, wrapper, card, rangeEl };
  };

  const activate = (corridors: CoastalPeakCorridor[], unit: UnitSystem): void => {
    clearMarkers();
    active = true;
    particleFlow?.setAct2Dimmed(true);
    animateWaveOpacity(WAVE_OPACITY_ACT2, ACT2_FADE_IN_MS);

    updateGeoJsonSource(corridors);
    setCorridorVisibility(true);

    corridors.forEach((corridor, idx) => {
      const timerId = window.setTimeout(() => {
        if (!active) return;
        const entry = createCalloutMarker(corridor, unit);
        markerEntries.push(entry);
        syncMarkerVisibility();
      }, idx * CALLOUT_STAGGER_MS);
      staggerTimers.push(timerId);
    });

    onAct2Change?.(true);
  };

  const deactivate = (immediate = false): void => {
    clearMarkers();
    active = false;
    particleFlow?.setAct2Dimmed(false);
    setCorridorVisibility(false);
    animateWaveOpacity(WAVE_OPACITY_ACT1, ACT2_FADE_OUT_MS, immediate);
    onAct2Change?.(false);
  };

  const updateUnit = (unit: UnitSystem): void => {
    for (const entry of markerEntries) {
      entry.rangeEl.textContent = formatWaveRange(
        entry.corridor.rangeMinHs,
        entry.corridor.rangeMaxHs,
        unit
      );
    }
  };

  const startStoryMode = (opts: StoryModeOptions): (() => void) => {
    if (activeStoryCancel) {
      activeStoryCancel();
      activeStoryCancel = null;
    }

    let cancelled = false;
    let storyRafId: number | null = null;
    let act2Triggered = false;

    const totalFrames = Math.max(1, opts.frameCount - 1);
    deactivate(true);
    opts.setFrame(0);
    opts.onFrame?.();

    const startTime = performance.now();

    const step = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;

      if (elapsed < STORY_PHASE1_MS) {
        const progress = elapsed / STORY_PHASE1_MS;
        opts.setFrame(progress * totalFrames);
        opts.onFrame?.();
        storyRafId = requestAnimationFrame(step);
        return;
      }

      if (elapsed < STORY_PHASE1_MS + STORY_PAUSE_MS) {
        opts.setFrame(totalFrames);
        opts.onFrame?.();
        storyRafId = requestAnimationFrame(step);
        return;
      }

      if (!act2Triggered) {
        act2Triggered = true;
        opts.setFrame(totalFrames);
        activate(opts.corridors, opts.getUnit());
        opts.onAct2Start?.();
      }

      if (elapsed < STORY_TOTAL_MS) {
        opts.onFrame?.();
        storyRafId = requestAnimationFrame(step);
        return;
      }

      opts.onFrame?.();
      activeStoryCancel = null;
      opts.onComplete?.();
    };

    storyRafId = requestAnimationFrame(step);

    const cancel = (): void => {
      if (cancelled) return;
      cancelled = true;
      if (storyRafId !== null) {
        cancelAnimationFrame(storyRafId);
        storyRafId = null;
      }
      activeStoryCancel = null;
      opts.onCancel?.();
    };

    activeStoryCancel = cancel;
    return cancel;
  };

  return {
    activate,
    deactivate,
    updateUnit,
    isActive: () => active,
    startStoryMode,
    destroy(): void {
      if (activeStoryCancel) {
        activeStoryCancel();
        activeStoryCancel = null;
      }
      map.off('move', syncMarkerVisibility);
      map.off('moveend', syncMarkerVisibility);
      map.off('resize', syncMarkerVisibility);
      stopOpacityAnim();
      clearMarkers();
    },
  };
}
