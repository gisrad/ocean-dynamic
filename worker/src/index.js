// Worker publik ocean.transbulent.id: proksi data R2/aset (/data/*), proksi titik Open-Meteo (/api/point),
// status kesegaran ingest (/api/health, /api/status), webhook internal (/api/internal/notify), dan cron 6-jam (scheduled).
import {
  describeIngest,
  publicRun,
  recordIngestFailure,
  sourceFailure,
  withIngestLease,
} from './lib/sentinel-ingest.js';
import { SOCIAL_CORNER_HTML } from './lib/social-corner.js';

const WAVE_STALE_SECONDS = 12 * 3600;
const SST_STALE_SECONDS = 48 * 3600;
const POINT_CACHE_SECONDS = 3 * 3600;
const OPEN_METEO_TIMEOUT_MS = 12000;
const MAX_NOTIFY_BODY_BYTES = 65536;
const FRAME_COUNT = 56;
const STEP_HOURS = 3;
const D1_BATCH_CHUNK = 40;
const SCHEDULED_REGIONS = ['indonesia', 'global', 'us-west-coast'];
const ATTRIBUTION = 'Open-Meteo Marine (NCEP GFS-Wave & ECMWF WAM)';
const ALLOWED_HOURLY_VARS = [
  'wave_height',
  'wave_period',
  'wave_direction',
  'swell_wave_height',
  'swell_wave_period',
  'swell_wave_direction',
  'wind_wave_height',
  'sea_level_height_msl',
];

const BMKG_LABELS = {
  tenang: 'Tenang',
  rendah: 'Rendah',
  sedang: 'Sedang',
  tinggi: 'Tinggi',
  'sangat-tinggi': 'Sangat Tinggi',
  ekstrem: 'Ekstrem',
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com/beacon.min.js/",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tiles.openfreemap.org https://gibs.earthdata.nasa.gov",
  "connect-src 'self' https://tiles.openfreemap.org https://gibs.earthdata.nasa.gov",
  "font-src 'self' https://tiles.openfreemap.org",
  "worker-src 'self' blob:",
  "child-src blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function securityHeaders(headers) {
  headers.set('Content-Security-Policy', CSP);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  return headers;
}

function json(body, status = 200, cacheSeconds = 0, extraHeaders = null) {
  const headers = securityHeaders(new Headers({ 'content-type': 'application/json; charset=utf-8' }));
  headers.set('Cache-Control', cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store');
  headers.set('X-Robots-Tag', 'noindex');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function maybeHead(request, response) {
  if (request.method !== 'HEAD') return response;
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function timingSafeEqualStr(a, b) {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(a ?? ''))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(b ?? ''))),
  ]);
  const ua = new Uint8Array(da);
  const ub = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) {
    diff |= ua[i] ^ ub[i];
  }
  return diff === 0;
}

export function snapCoord(raw, min, max) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  const snapped = Math.round(num * 10) / 10;
  return Object.is(snapped, -0) ? 0 : snapped;
}

function dataCacheControl(pathname) {
  if (pathname.endsWith('.geojson')) {
    return 'public, max-age=604800, immutable';
  }
  if (pathname.endsWith('.png') && pathname.includes('/frames/')) {
    return 'public, max-age=604800, immutable';
  }
  if (pathname.endsWith('.json')) {
    return 'public, max-age=300';
  }
  if (pathname.endsWith('.png') || pathname.endsWith('.webp')) {
    return 'public, max-age=3600';
  }
  return 'public, max-age=300';
}

function dataContentType(pathname, fallback = 'application/octet-stream') {
  if (pathname.endsWith('.png')) return 'image/png';
  if (pathname.endsWith('.json')) return 'application/json; charset=utf-8';
  if (pathname.endsWith('.geojson')) return 'application/geo+json; charset=utf-8';
  if (pathname.endsWith('.webp')) return 'image/webp';
  return fallback;
}

function getDefaultCache() {
  return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
}

function queueBackground(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(promise);
    return null;
  }
  return promise;
}

async function purgeDataCache(extraPaths = [], origin = null) {
  const cache = getDefaultCache();
  if (!cache) return;

  const purgePaths = new Set([
    '/data/waves/manifest.json',
    '/data/sst/index.json',
    ...SCHEDULED_REGIONS.map((region) => `/data/waves/${region}/coastal-peaks.json`),
    ...extraPaths,
  ]);

  const origins = new Set([
    'https://ocean.transbulent.id',
    'https://cache.ocean-transbulent.internal',
  ]);
  if (origin) origins.add(origin);

  const cacheUrls = [];
  for (const o of origins) {
    for (const p of purgePaths) {
      cacheUrls.push(`${o}${p}`);
    }
  }

  await Promise.allSettled(cacheUrls.map((u) => cache.delete(new Request(u, { method: 'GET' }))));
}

async function handleData(request, url, env, ctx) {
  const rawKey = url.pathname.slice('/data/'.length);
  let key;
  try {
    key = decodeURIComponent(rawKey);
  } catch {
    return maybeHead(request, json({ error: 'Jalur data tidak valid.' }, 400));
  }
  if (!key || key.startsWith('/') || key.includes('..') || key.includes('\\') || /[\x00-\x1f]/.test(key)) {
    return maybeHead(request, json({ error: 'Kunci data tidak valid.' }, 400));
  }

  const cache = getDefaultCache();
  const bypassEdgeCache = Boolean(url.search) || /no-cache|no-store/i.test(request.headers.get('Cache-Control') || '');
  const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: 'GET' });

  if (cache && !bypassEdgeCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hit = cached.clone();
      const headers = securityHeaders(new Headers(hit.headers));
      headers.set('Content-Type', dataContentType(url.pathname, headers.get('content-type') || 'application/octet-stream'));
      headers.set('Cache-Control', dataCacheControl(url.pathname));
      return new Response(request.method === 'HEAD' ? null : hit.body, {
        status: hit.status,
        statusText: hit.statusText,
        headers,
      });
    }
  }

  if (env.OCEAN_R2 && typeof env.OCEAN_R2.get === 'function') {
    const obj = await env.OCEAN_R2.get(key);
    if (obj) {
      const headers = securityHeaders(new Headers());
      headers.set('Content-Type', dataContentType(url.pathname, obj.httpMetadata?.contentType || 'application/octet-stream'));
      headers.set('Cache-Control', dataCacheControl(url.pathname));
      if (obj.httpEtag) headers.set('ETag', obj.httpEtag);
      if (request.method === 'HEAD') {
        if (obj.body && typeof obj.body.cancel === 'function') {
          await obj.body.cancel().catch(() => {});
        }
        return new Response(null, { status: 200, headers });
      }
      const resp = new Response(obj.body, { status: 200, headers });
      if (cache && !bypassEdgeCache) {
        const pending = queueBackground(ctx, cache.put(cacheKey, resp.clone()));
        if (pending) await pending;
      }
      return resp;
    }
  }

  if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return maybeHead(request, json({ error: 'Data tidak ditemukan.' }, 404));
  }

  const assetRes = await env.ASSETS.fetch(request);
  const headers = securityHeaders(new Headers(assetRes.headers));
  if (assetRes.ok) {
    headers.set('Cache-Control', dataCacheControl(url.pathname));
    if (
      url.pathname.endsWith('.png') ||
      url.pathname.endsWith('.json') ||
      url.pathname.endsWith('.geojson') ||
      url.pathname.endsWith('.webp') ||
      !headers.get('content-type')
    ) {
      headers.set('Content-Type', dataContentType(url.pathname, headers.get('content-type') || 'application/octet-stream'));
    }
  } else {
    headers.set('Cache-Control', 'no-store');
  }

  const out = new Response(request.method === 'HEAD' ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });

  if (cache && !bypassEdgeCache && request.method === 'GET' && out.status === 200) {
    const pending = queueBackground(ctx, cache.put(cacheKey, out.clone()));
    if (pending) await pending;
  }

  return out;
}

function cleanHourlySeries(rawHourly) {
  if (!rawHourly || typeof rawHourly !== 'object' || !Array.isArray(rawHourly.time)) {
    return null;
  }
  const cleaned = {
    time: rawHourly.time.map((t) => String(t)),
  };
  for (const [key, val] of Object.entries(rawHourly)) {
    if (key === 'time' || !Array.isArray(val)) continue;
    const isAllowed = ALLOWED_HOURLY_VARS.some((prefix) => key === prefix || key.startsWith(`${prefix}_`));
    if (!isAllowed) continue;
    cleaned[key] = val.map((item) => {
      if (item === null || item === undefined) return null;
      const num = Number(item);
      return Number.isFinite(num) ? num : null;
    });
  }
  return cleaned;
}

async function handlePoint(request, url, env, ctx) {
  const sLat = snapCoord(url.searchParams.get('lat'), -80, 80);
  const sLon = snapCoord(url.searchParams.get('lon'), -180, 180);
  if (sLat === null || sLon === null) {
    return maybeHead(
      request,
      json({ error: 'Koordinat tidak valid. Gunakan lat (-80..80) dan lon (-180..180).' }, 400)
    );
  }

  const cache = getDefaultCache();
  const cacheKey = new Request(
    `https://cache.ocean-transbulent.internal/api/point?lat=${sLat.toFixed(1)}&lon=${sLon.toFixed(1)}`,
    { method: 'GET' }
  );

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hit = cached.clone();
      const headers = securityHeaders(new Headers(hit.headers));
      return new Response(request.method === 'HEAD' ? null : hit.body, {
        status: hit.status,
        statusText: hit.statusText,
        headers,
      });
    }
  }

  const upstreamUrl =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${sLat}&longitude=${sLon}` +
    '&hourly=wave_height,wave_period,wave_direction,swell_wave_height,swell_wave_period,swell_wave_direction,wind_wave_height,sea_level_height_msl' +
    '&models=best_match,ncep_gfswave025,ecmwf_wam025&forecast_days=16&timezone=auto';

  const fetcher = typeof env.__FETCH === 'function' ? env.__FETCH : fetch;
  let upstreamRes;
  try {
    upstreamRes = await fetcher(upstreamUrl, {
      signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return maybeHead(
      request,
      json(
        { error: isTimeout ? 'Batas waktu permintaan ke Open-Meteo terlampaui.' : 'Gagal terhubung ke Open-Meteo Marine.' },
        isTimeout ? 504 : 502
      )
    );
  }

  if (!upstreamRes.ok) {
    return maybeHead(
      request,
      json({ error: 'Layanan Open-Meteo Marine mengembalikan galat.', upstream_status: upstreamRes.status }, 502)
    );
  }

  let raw;
  try {
    raw = await upstreamRes.json();
  } catch {
    return maybeHead(request, json({ error: 'Respons JSON Open-Meteo tidak dapat dibaca.' }, 502));
  }

  if (raw?.error) {
    return maybeHead(request, json({ error: 'Permintaan data titik ditolak penyedia hulu.' }, 502));
  }

  const hourly = cleanHourlySeries(raw?.hourly);
  if (!hourly) {
    return maybeHead(request, json({ error: 'Struktur deret waktu Open-Meteo tidak valid.' }, 502));
  }

  const payload = {
    lat: sLat,
    lon: sLon,
    timezone: typeof raw.timezone === 'string' ? raw.timezone : 'UTC',
    timezone_abbreviation: typeof raw.timezone_abbreviation === 'string' ? raw.timezone_abbreviation : 'UTC',
    hourly,
    attribution: ATTRIBUTION,
  };
  if (raw.hourly_units && typeof raw.hourly_units === 'object') {
    payload.hourly_units = raw.hourly_units;
  }

  const resp = json(payload, 200, POINT_CACHE_SECONDS);
  if (cache && request.method === 'GET') {
    const pending = queueBackground(ctx, cache.put(cacheKey, resp.clone()));
    if (pending) await pending;
  }
  return maybeHead(request, resp);
}

async function readMetaJson(env, key) {
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key=?').bind(key).first();
  if (!row || typeof row.value !== 'string') return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

function extractSummaryCount(summary) {
  if (!summary || typeof summary !== 'object') return 1;
  for (const field of ['frames', 'frame_count', 'regions', 'region_count', 'corridors', 'count', 'total']) {
    const n = Number(summary[field]);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 1;
}

function sumMatchingSources(sources, keys) {
  let total = 0;
  let matched = false;
  for (const k of keys) {
    const v = sources[k];
    if (Number.isFinite(v)) {
      total += v;
      matched = true;
    }
  }
  return matched ? total : null;
}

function normalizeRun(run, fallbackFeed) {
  if (!run || typeof run !== 'object') return null;
  const feed = run.feed || fallbackFeed;
  if (run.sources && typeof run.sources === 'object') {
    const nextSources = { ...run.sources };
    if (nextSources.wave === undefined) {
      const waveAliasSum = sumMatchingSources(nextSources, ['open-meteo', 'pac-ioos-ww3']);
      if (waveAliasSum !== null) {
        nextSources.wave = waveAliasSum;
      } else if (feed === 'wave') {
        nextSources.wave = run.ok === false
          ? (run.code === 'timeout' ? 'timeout' : 'upstream_error')
          : extractSummaryCount(run.summary || run);
      }
    }
    if (nextSources.sst === undefined) {
      const sstAliasSum = sumMatchingSources(nextSources, ['noaa-oisst-v2.1']);
      if (sstAliasSum !== null) {
        nextSources.sst = sstAliasSum;
      } else if (feed === 'sst') {
        nextSources.sst = run.ok === false
          ? (run.code === 'timeout' ? 'timeout' : 'upstream_error')
          : extractSummaryCount(run.summary || run);
      }
    }
    return { ...run, sources: nextSources };
  }
  if (!feed) return run;
  const count = run.ok === false
    ? (run.code === 'timeout' ? 'timeout' : 'upstream_error')
    : extractSummaryCount(run.summary || run);
  return { ...run, sources: { [feed]: count } };
}

function resolveFeedState(feedHealth, feedKey, defaultState = 'unavailable') {
  if (!feedHealth) return defaultState;
  const sourceState = feedHealth.sources?.[feedKey] || 'unavailable';
  if (feedHealth.state === 'stale' && sourceState === 'ok') return 'stale';
  return sourceState;
}

async function handleHealth(request, env) {
  if (!env.DB) {
    return maybeHead(
      request,
      json({ ok: true, state: 'static-fallback', feeds: { wave: 'bundled', sst: 'bundled' } }, 200, 60)
    );
  }

  const [lastWaveRaw, lastSstRaw, lastAttemptRaw] = await Promise.all([
    readMetaJson(env, 'last_wave_ingest'),
    readMetaJson(env, 'last_sst_ingest'),
    readMetaJson(env, 'last_attempt'),
  ]);

  if (!lastWaveRaw && !lastSstRaw && !lastAttemptRaw) {
    return maybeHead(
      request,
      json({ ok: true, state: 'static-fallback', feeds: { wave: 'bundled', sst: 'bundled' } }, 200, 60)
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const lastWave = normalizeRun(lastWaveRaw, 'wave');
  const lastSst = normalizeRun(lastSstRaw, 'sst');
  const lastAttempt = normalizeRun(lastAttemptRaw, lastAttemptRaw?.feed);

  const attemptIsSst = Boolean(
    lastAttempt && (lastAttempt.feed === 'sst' || (lastAttempt.sources?.sst !== undefined && lastAttempt.sources?.wave === undefined))
  );
  const attemptIsWave = Boolean(
    lastAttempt && (
      lastAttempt.feed === 'wave' ||
      lastAttempt.sources?.wave !== undefined ||
      (lastAttempt.ok === false && !attemptIsSst)
    )
  );

  const waveAttempt = attemptIsWave ? lastAttempt : lastWave;
  const sstAttempt = attemptIsSst ? lastAttempt : lastSst;

  const waveHealth = describeIngest(lastWave, waveAttempt, ['wave'], WAVE_STALE_SECONDS + 1, now);
  const sstHealth = lastSst || sstAttempt
    ? describeIngest(lastSst, sstAttempt, ['sst'], SST_STALE_SECONDS + 1, now)
    : null;

  let state = waveHealth.state;
  if (waveHealth.state === 'unavailable' && sstHealth && sstHealth.state === 'ready') {
    state = 'partial';
  } else if (waveHealth.state === 'ready' && sstHealth && sstHealth.state !== 'ready') {
    state = 'partial';
  }

  const feeds = {
    wave: resolveFeedState(waveHealth, 'wave', 'unavailable'),
    sst: sstHealth ? resolveFeedState(sstHealth, 'sst', 'unavailable') : 'bundled',
  };

  const ok = state === 'ready' || state === 'partial';
  const checkedAt = Math.max(waveHealth.checked_at ?? 0, sstHealth?.checked_at ?? 0) || null;
  const lastGoodAt = Math.max(waveHealth.last_good_at ?? 0, sstHealth?.last_good_at ?? 0) || null;

  return maybeHead(
    request,
    json(
      {
        ok,
        state,
        feeds,
        health: {
          state,
          checked_at: checkedAt,
          last_good_at: lastGoodAt,
          last_check_failed: Boolean(waveHealth.last_check_failed || sstHealth?.last_check_failed),
          sources: {
            wave: waveHealth.sources.wave,
            sst: sstHealth ? sstHealth.sources.sst : 'bundled',
          },
        },
        last_wave_ingest: publicRun(lastWave, ['wave']),
        last_sst_ingest: publicRun(lastSst, ['sst']),
        last_attempt: publicRun(lastAttempt, ['wave', 'sst']),
      },
      200,
      state === 'unavailable' ? 0 : 60
    )
  );
}

async function runD1Statements(db, stmts) {
  if (!db || stmts.length === 0) return;
  if (typeof db.batch === 'function') {
    for (let i = 0; i < stmts.length; i += D1_BATCH_CHUNK) {
      await db.batch(stmts.slice(i, i + D1_BATCH_CHUNK));
    }
    return;
  }
  for (const stmt of stmts) {
    await stmt.run();
  }
}

async function handleNotify(request, url, env) {
  if (typeof env.OCEAN_INGEST_TOKEN !== 'string' || !env.OCEAN_INGEST_TOKEN) {
    return json({ error: 'Token ingest belum dikonfigurasi.' }, 503);
  }

  const authHeader = request.headers.get('Authorization') || '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const suppliedToken = bearerMatch ? bearerMatch[1] : '';
  if (!suppliedToken || !(await timingSafeEqualStr(suppliedToken, env.OCEAN_INGEST_TOKEN))) {
    return json({ error: 'Otorisasi tidak valid.' }, 401);
  }

  let body;
  try {
    const rawText = await request.text();
    if (encoder.encode(rawText).byteLength > MAX_NOTIFY_BODY_BYTES) {
      return json({ error: 'Payload notifikasi terlalu besar.' }, 413);
    }
    body = JSON.parse(rawText);
  } catch {
    return json({ error: 'Payload JSON tidak valid.' }, 400);
  }

  const feed = body?.feed;
  const runId = typeof body?.runId === 'string' ? body.runId.trim() : '';
  if ((feed !== 'wave' && feed !== 'sst') || !runId || runId.length > 128) {
    return json({ error: 'Bidang feed (wave|sst) dan runId wajib valid.' }, 400);
  }

  const ok = body.ok === undefined ? true : Boolean(body.ok);
  const summary = body.summary && typeof body.summary === 'object' && !Array.isArray(body.summary)
    ? body.summary
    : null;
  const now = Math.floor(Date.now() / 1000);
  const count = extractSummaryCount(summary);
  const sourceVal = ok ? count : (summary?.code === 'timeout' ? 'timeout' : 'upstream_error');

  const attemptPayload = {
    at: now,
    ok,
    feed,
    runId,
    total: count,
    sources: { [feed]: sourceVal },
  };
  const runPayload = {
    ...attemptPayload,
    summary: summary ?? undefined,
  };

  const extraPurgePaths = [];
  if (env.DB) {
    const metaKey = feed === 'wave' ? 'last_wave_ingest' : 'last_sst_ingest';
    const summaryJson = summary ? JSON.stringify(summary) : null;
    const stmts = [
      env.DB.prepare(
        'INSERT INTO ingest_runs (feed, run_id, ok, summary_json, created_at) VALUES (?, ?, ?, ?, ?)'
      ).bind(feed, runId, ok ? 1 : 0, summaryJson, now),
      env.DB.prepare(
        "INSERT INTO meta (key,value) VALUES ('last_attempt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).bind(JSON.stringify(attemptPayload)),
    ];
    if (ok) {
      stmts.push(
        env.DB.prepare(
          'INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
        ).bind(metaKey, JSON.stringify(runPayload))
      );
      if (Array.isArray(summary?.coastal_summaries)) {
        for (const item of summary.coastal_summaries) {
          if (typeof item?.region !== 'string' || typeof item?.corridor_id !== 'string') continue;
          extraPurgePaths.push(`/data/waves/${item.region}/coastal-peaks.json`);
          const peakHs = Number.isFinite(Number(item.peak_hs)) ? Number(item.peak_hs) : null;
          const robRisk = typeof item.rob_risk === 'string' ? item.rob_risk : null;
          stmts.push(
            env.DB.prepare(
              `INSERT INTO coastal_summaries (region, corridor_id, peak_hs, rob_risk, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(region, corridor_id) DO UPDATE SET
                 peak_hs=excluded.peak_hs,
                 rob_risk=excluded.rob_risk,
                 updated_at=excluded.updated_at`
            ).bind(item.region, item.corridor_id, peakHs, robRisk, now)
          );
        }
      }
    }
    await runD1Statements(env.DB, stmts);
  }

  await purgeDataCache(extraPurgePaths, url.origin);
  return json({ ok: true }, 200);
}

function roundTo(val, decimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function classifyBmkg(hs) {
  if (hs < 0.5) return 'tenang';
  if (hs < 1.25) return 'rendah';
  if (hs < 2.5) return 'sedang';
  if (hs < 4.0) return 'tinggi';
  if (hs < 6.0) return 'sangat-tinggi';
  return 'ekstrem';
}

function classifyRobRisk(totalSurgeM) {
  if (totalSurgeM >= 1.35) return 'siaga';
  if (totalSurgeM >= 0.90) return 'waspada';
  return 'rendah';
}

function toUtcIso(tsStr) {
  const clean = String(tsStr ?? '').trim();
  if (!clean) return '';
  if (clean.endsWith('Z')) {
    return clean.length === 20 ? clean : clean.replace(/Z$/, ':00Z');
  }
  if (clean.length === 16) return `${clean}:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(clean)) return `${clean}Z`;
  const parsed = Date.parse(clean);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return `${clean}Z`;
}

async function readR2Json(obj) {
  if (!obj) return null;
  if (typeof obj.json === 'function') {
    return await obj.json();
  }
  if (typeof obj.text === 'function') {
    return JSON.parse(await obj.text());
  }
  if (typeof obj.body === 'string') {
    return JSON.parse(obj.body);
  }
  if (obj.body instanceof Uint8Array || obj.body instanceof ArrayBuffer) {
    return JSON.parse(decoder.decode(obj.body));
  }
  if (obj.body && typeof obj.body.getReader === 'function') {
    return await new Response(obj.body).json();
  }
  return null;
}

function extractCorridorSamplePoints(corridor) {
  if (Array.isArray(corridor?.samplePoints) && corridor.samplePoints.length > 0) {
    const pts = corridor.samplePoints
      .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
      .map((p) => [Number(p[0]), Number(p[1])]);
    if (pts.length > 0) return pts;
  }
  if (Array.isArray(corridor?.samplePoint) && corridor.samplePoint.length >= 2) {
    const lon = Number(corridor.samplePoint[0]);
    const lat = Number(corridor.samplePoint[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return [[lon, lat]];
  }
  if (Array.isArray(corridor?.coordinates) && corridor.coordinates.length > 0) {
    const mid = corridor.coordinates[Math.floor(corridor.coordinates.length / 2)];
    if (Array.isArray(mid) && mid.length >= 2) {
      const lon = Number(mid[0]);
      const lat = Number(mid[1]);
      if (Number.isFinite(lon) && Number.isFinite(lat)) return [[lon, lat]];
    }
  }
  return [];
}

function toFiniteArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((v) => {
    if (v === null || v === undefined) return Number.NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : Number.NaN;
  });
}

function recalculateRegionPeaks(existing, records, corridorSlices, nowUnix) {
  const updatedCorridors = [];

  for (const corridor of existing.corridors) {
    const slice = corridorSlices.find((s) => s.id === corridor.id);
    if (!slice || slice.end <= slice.start) {
      updatedCorridors.push(corridor);
      continue;
    }

    const ptRecords = records.slice(slice.start, slice.end);
    const times = ptRecords.find((r) => Array.isArray(r?.hourly?.time) && r.hourly.time.length > 0)?.hourly?.time;
    if (!times || times.length === 0) {
      updatedCorridors.push(corridor);
      continue;
    }

    const stepIndices = [];
    if (times.length >= 6) {
      const limit = Math.min(times.length, FRAME_COUNT * STEP_HOURS);
      for (let h = 0; h < limit; h += STEP_HOURS) {
        stepIndices.push(h);
      }
    } else {
      for (let h = 0; h < times.length; h++) {
        stepIndices.push(h);
      }
    }

    const seriesList = ptRecords.map((rec) => ({
      hs: toFiniteArray(rec?.hourly?.wave_height),
      tp: toFiniteArray(rec?.hourly?.wave_period),
      dir: toFiniteArray(rec?.hourly?.wave_direction),
      seaLevel: toFiniteArray(rec?.hourly?.sea_level_height_msl),
    }));

    let bestStep = -1;
    let bestHour = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let s = 0; s < stepIndices.length; s++) {
      const h = stepIndices[s];
      let stepMax = Number.NEGATIVE_INFINITY;
      let stepSum = 0;
      let stepCount = 0;
      for (const pt of seriesList) {
        const val = pt.hs[h];
        if (Number.isFinite(val)) {
          if (val > stepMax) stepMax = val;
          stepSum += val;
          stepCount += 1;
        }
      }
      if (stepCount > 0) {
        const score = stepMax + 1e-4 * (stepSum / stepCount);
        if (score > bestScore) {
          bestScore = score;
          bestStep = s;
          bestHour = h;
        }
      }
    }

    if (bestStep < 0 || bestHour < 0) {
      updatedCorridors.push(corridor);
      continue;
    }

    let rangeMin = Number.POSITIVE_INFINITY;
    let rangeMax = Number.NEGATIVE_INFINITY;
    let peakPtIdx = 0;

    for (let p = 0; p < seriesList.length; p++) {
      const val = seriesList[p].hs[bestHour];
      if (!Number.isFinite(val)) continue;
      if (val < rangeMin) rangeMin = val;
      if (val > rangeMax) {
        rangeMax = val;
        peakPtIdx = p;
      }
    }

    const rangeMinHs = roundTo(rangeMin, 2);
    const rangeMaxHs = roundTo(rangeMax, 2);
    const peakHs = rangeMaxHs;
    const hmax = roundTo(1.86 * peakHs, 2);

    const tpVal = seriesList[peakPtIdx].tp[bestHour];
    const dirVal = seriesList[peakPtIdx].dir[bestHour];
    const peakTp = Number.isFinite(tpVal) ? roundTo(tpVal, 1) : (corridor.peakTp ?? 0);
    const peakDirDeg = Number.isFinite(dirVal)
      ? roundTo(((dirVal % 360) + 360) % 360, 1)
      : (corridor.peakDirDeg ?? 0);
    const peakTimeIso = toUtcIso(times[bestHour]);
    const bmkgKey = classifyBmkg(peakHs);
    const bmkgLabel = BMKG_LABELS[bmkgKey] || 'Sedang';

    let slMax = Number.NEGATIVE_INFINITY;
    let slSum = 0;
    let slCount = 0;
    for (const pt of seriesList) {
      for (const sl of pt.seaLevel) {
        if (Number.isFinite(sl)) {
          if (sl > slMax) slMax = sl;
          slSum += sl;
          slCount += 1;
        }
      }
    }

    const peakSeaLevel = slCount > 0 ? slMax : 0;
    const meanSeaLevel7d = slCount > 0 ? slSum / slCount : 0;
    const tideAnomalyM = roundTo(Math.max(0, peakSeaLevel - meanSeaLevel7d), 2);
    const waveSetupM = roundTo(0.15 * peakHs, 2);
    const totalCoastalSurgeM = roundTo(tideAnomalyM + waveSetupM, 2);
    const robRisk = classifyRobRisk(totalCoastalSurgeM);

    updatedCorridors.push({
      ...corridor,
      samplePoint: slice.points[peakPtIdx] ?? corridor.samplePoint,
      peakHs,
      rangeMinHs,
      rangeMaxHs,
      hmax,
      peakTp,
      peakDirDeg,
      peakTimeIso,
      peakFrameIndex: bestStep,
      bmkgKey,
      bmkgLabel,
      peakSeaLevelM: roundTo(peakSeaLevel, 2),
      tideAnomalyM,
      waveSetupM,
      totalCoastalSurgeM,
      robRisk,
    });
  }

  let topWave = updatedCorridors[0];
  let topRob = updatedCorridors[0];
  for (const c of updatedCorridors) {
    if (
      (c.peakHs ?? 0) > (topWave.peakHs ?? 0) ||
      ((c.peakHs ?? 0) === (topWave.peakHs ?? 0) && (c.rangeMinHs ?? 0) > (topWave.rangeMinHs ?? 0))
    ) {
      topWave = c;
    }
    if ((c.totalCoastalSurgeM ?? 0) > (topRob.totalCoastalSurgeM ?? 0)) {
      topRob = c;
    }
  }

  const shortLabel = topWave.short || topWave.shortName || topWave.name;
  const bmkgLabel = topWave.bmkgLabel || BMKG_LABELS[topWave.bmkgKey] || 'Sedang';
  const hsId = Number(topWave.peakHs ?? 0).toFixed(1).replace('.', ',');
  const hmaxId = Number(topWave.hmax ?? 0).toFixed(1).replace('.', ',');
  const title = `GELOMBANG ${bmkgLabel.toUpperCase()} Â· ${String(shortLabel).toUpperCase()}`;
  const subtitle = `Puncak ${hsId} m (Hmax ~${hmaxId} m) Â· ${topWave.name}`;
  const summaryText =
    `Gelombang puncak ${hsId} m ` +
    `(Hmax ~${hmaxId} m, kategori ${bmkgLabel}) ` +
    `mengarah ke ${topWave.name} pada ${topWave.peakTimeIso}.`;

  return {
    ...existing,
    generatedAt: new Date(nowUnix * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    headline: {
      ...(existing.headline || {}),
      title,
      subtitle,
      summary: summaryText,
      peakCorridorId: topWave.id,
      peakCorridorName: topWave.name,
      topCorridorId: topWave.id,
      topCorridorName: topWave.name,
      topCorridorShort: shortLabel,
      peakHs: topWave.peakHs,
      hmax: topWave.hmax,
      peakTimeIso: topWave.peakTimeIso,
      peakFrameIndex: topWave.peakFrameIndex,
      bmkgKey: topWave.bmkgKey,
      bmkgLabel,
      topRobCorridorId: topRob.id,
      maxCoastalSurgeM: topRob.totalCoastalSurgeM,
      robRisk: topRob.robRisk,
      text: summaryText,
    },
    corridors: updatedCorridors,
  };
}

async function fetchRegionOpenMeteoBatch(regionId, existing, fetcher) {
  const allCoords = [];
  const corridorSlices = [];
  for (const corridor of existing.corridors) {
    const pts = extractCorridorSamplePoints(corridor);
    const start = allCoords.length;
    allCoords.push(...pts);
    corridorSlices.push({ id: corridor.id, start, end: allCoords.length, points: pts });
  }
  if (allCoords.length === 0) {
    return { skipped: true, regionId };
  }

  const latitudes = allCoords.map(([, lat]) => Number(lat.toFixed(5))).join(',');
  const longitudes = allCoords.map(([lon]) => Number(lon.toFixed(5))).join(',');
  const upstreamUrl =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${latitudes}&longitude=${longitudes}` +
    '&hourly=wave_height,wave_period,wave_direction,sea_level_height_msl&forecast_days=7&timezone=UTC';

  const res = await fetcher(upstreamUrl, {
    signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const err = new Error(`Open-Meteo HTTP ${res.status} for ${regionId}`);
    err.status = res.status;
    throw err;
  }
  const raw = await res.json();
  if (raw?.error) {
    throw new Error(`Open-Meteo error for ${regionId}: ${raw.reason || 'unknown'}`);
  }
  const records = Array.isArray(raw) ? raw : [raw];
  if (records.length < allCoords.length) {
    throw new Error(`Incomplete Open-Meteo batch for ${regionId}: ${records.length}/${allCoords.length}`);
  }
  return { skipped: false, regionId, existing, records, corridorSlices };
}

async function ingestWavesScheduled(env) {
  if (!env?.DB) return;
  if (!env.OCEAN_R2 || typeof env.OCEAN_R2.get !== 'function' || typeof env.OCEAN_R2.put !== 'function') {
    return;
  }

  const fetcher = typeof env.__FETCH === 'function' ? env.__FETCH : fetch;
  const now = Math.floor(Date.now() / 1000);
  const runId = `cron-${new Date(now * 1000).toISOString().slice(0, 13).replace(/[-:]/g, '')}Z`;

  try {
    const seededEntries = [];
    for (const regionId of SCHEDULED_REGIONS) {
      const r2Key = `waves/${regionId}/coastal-peaks.json`;
      const obj = await env.OCEAN_R2.get(r2Key);
      if (!obj) continue;
      let existing;
      try {
        existing = await readR2Json(obj);
      } catch (parseErr) {
        console.error(`Invalid JSON in ${r2Key}:`, parseErr);
        continue;
      }
      if (!existing || !Array.isArray(existing.corridors) || existing.corridors.length === 0) {
        continue;
      }
      seededEntries.push({ regionId, r2Key, existing });
    }

    if (seededEntries.length === 0) {
      return;
    }

    const batchResults = await Promise.allSettled(
      seededEntries.map((entry) => fetchRegionOpenMeteoBatch(entry.regionId, entry.existing, fetcher))
    );

    const updatedRegions = [];
    const coastalSummaries = [];
    let firstFailureCode = null;
    let failedCount = 0;

    for (let i = 0; i < seededEntries.length; i++) {
      const entry = seededEntries[i];
      const settled = batchResults[i];
      if (settled.status !== 'fulfilled') {
        failedCount += 1;
        const code = sourceFailure(settled.reason);
        if (!firstFailureCode || code === 'timeout') firstFailureCode = code;
        console.error(`Scheduled wave fetch failed (${entry.regionId}):`, settled.reason);
        continue;
      }
      const resVal = settled.value;
      if (resVal.skipped) continue;

      const updatedPeaks = recalculateRegionPeaks(resVal.existing, resVal.records, resVal.corridorSlices, now);
      await env.OCEAN_R2.put(entry.r2Key, JSON.stringify(updatedPeaks, null, 2), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });

      updatedRegions.push(entry.regionId);
      for (const corr of updatedPeaks.corridors) {
        coastalSummaries.push({
          region: entry.regionId,
          corridor_id: corr.id,
          peak_hs: Number.isFinite(Number(corr.peakHs)) ? Number(corr.peakHs) : null,
          rob_risk: typeof corr.robRisk === 'string' ? corr.robRisk : null,
        });
      }
    }

    if (updatedRegions.length === 0) {
      if (failedCount > 0) {
        await recordIngestFailure(env.DB, firstFailureCode || 'upstream_error').catch((e) => console.error(e));
        await runD1Statements(env.DB, [
          env.DB.prepare(
            'INSERT INTO ingest_runs (feed, run_id, ok, summary_json, created_at) VALUES (?, ?, ?, ?, ?)'
          ).bind('wave', runId, 0, JSON.stringify({ code: firstFailureCode || 'upstream_error' }), now),
        ]).catch((e) => console.error(e));
      }
      return;
    }

    const allOk = failedCount === 0;
    const summary = {
      source: 'open-meteo',
      regions: updatedRegions.length,
      corridors: coastalSummaries.length,
      coastal_summaries: coastalSummaries,
      ...(allOk ? {} : { code: firstFailureCode || 'upstream_error', failed_regions: failedCount }),
    };

    const waveSources = {
      wave: updatedRegions.length,
      'open-meteo': updatedRegions.length,
    };

    const lastWavePayload = {
      at: now,
      ok: true,
      feed: 'wave',
      runId,
      total: updatedRegions.length,
      sources: waveSources,
      summary,
    };

    const attemptPayload = allOk
      ? {
          at: now,
          ok: true,
          feed: 'wave',
          runId,
          total: updatedRegions.length,
          sources: waveSources,
        }
      : {
          at: now,
          ok: false,
          feed: 'wave',
          runId,
          code: firstFailureCode || 'upstream_error',
          total: updatedRegions.length,
          sources: { wave: firstFailureCode || 'upstream_error' },
        };

    const stmts = [
      env.DB.prepare(
        'INSERT INTO ingest_runs (feed, run_id, ok, summary_json, created_at) VALUES (?, ?, ?, ?, ?)'
      ).bind('wave', runId, allOk ? 1 : 0, JSON.stringify(summary), now),
      env.DB.prepare(
        "INSERT INTO meta (key,value) VALUES ('last_wave_ingest',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).bind(JSON.stringify(lastWavePayload)),
      env.DB.prepare(
        "INSERT INTO meta (key,value) VALUES ('last_attempt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).bind(JSON.stringify(attemptPayload)),
    ];

    for (const item of coastalSummaries) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO coastal_summaries (region, corridor_id, peak_hs, rob_risk, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(region, corridor_id) DO UPDATE SET
             peak_hs=excluded.peak_hs,
             rob_risk=excluded.rob_risk,
             updated_at=excluded.updated_at`
        ).bind(item.region, item.corridor_id, item.peak_hs, item.rob_risk, now)
      );
    }

    await runD1Statements(env.DB, stmts);
    await purgeDataCache(updatedRegions.map((r) => `/data/waves/${r}/coastal-peaks.json`));
  } catch (err) {
    console.error('Scheduled ocean ingest failed:', err);
    await recordIngestFailure(env.DB, sourceFailure(err)).catch((e) => console.error(e));
  }
}

async function injectSocialCorner(response) {
  if (typeof HTMLRewriter === 'function') {
    return new HTMLRewriter()
      .on('body', {
        element(el) {
          el.append(SOCIAL_CORNER_HTML, { html: true });
        },
      })
      .transform(response);
  }

  const html = await response.text();
  const bodyCloseIdx = html.search(/<\/body>/i);
  const updated =
    bodyCloseIdx >= 0
      ? `${html.slice(0, bodyCloseIdx)}${SOCIAL_CORNER_HTML}${html.slice(bodyCloseIdx)}`
      : `${html}${SOCIAL_CORNER_HTML}`;
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(updated, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env = {}, ctx = undefined) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      return new Response(null, {
        status: 308,
        headers: securityHeaders(new Headers({ Location: url.toString() })),
      });
    }

    const isNotifyPost = request.method === 'POST' && url.pathname === '/api/internal/notify';
    if (request.method !== 'GET' && request.method !== 'HEAD' && !isNotifyPost) {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: securityHeaders(new Headers({ Allow: 'GET, HEAD' })),
      });
    }

    try {
      if (url.pathname.startsWith('/data/')) {
        return await handleData(request, url, env, ctx);
      }
      if (url.pathname === '/api/point') {
        return await handlePoint(request, url, env, ctx);
      }
      if (url.pathname === '/api/health' || url.pathname === '/api/status') {
        return await handleHealth(request, env);
      }
      if (url.pathname === '/api/internal/notify') {
        if (request.method !== 'POST') {
          return new Response('Method Not Allowed', {
            status: 405,
            headers: securityHeaders(new Headers({ Allow: 'POST' })),
          });
        }
        return await handleNotify(request, url, env);
      }
      if (url.pathname.startsWith('/api/')) {
        return maybeHead(request, json({ error: 'not found' }, 404));
      }
    } catch (err) {
      console.error(err);
      return maybeHead(request, json({ error: 'server error' }, 500));
    }

    if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      return maybeHead(request, json({ error: 'Aset statis tidak tersedia.' }, 503));
    }

    const res = await env.ASSETS.fetch(request);
    const headers = securityHeaders(new Headers(res.headers));
    const out = new Response(request.method === 'HEAD' ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    const ct = headers.get('content-type') || '';
    if (request.method === 'GET' && ct.includes('text/html') && res.status !== 204 && res.status !== 304) {
      return await injectSocialCorner(out);
    }
    return out;
  },

  async scheduled(_event, env = {}, ctx = undefined) {
    if (!env?.DB) return;
    const job = withIngestLease(env.DB, () => ingestWavesScheduled(env));
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(job);
      return;
    }
    await job;
  },
};
