import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker, { CSP } from '../src/index.js';
import { SOCIAL_CORNER_HTML } from '../src/lib/social-corner.js';

async function createSqliteDb(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  sql.exec(schema);

  function prepare(query, params = []) {
    return {
      bind: (...args) => prepare(query, args),
      first: async () => (sql.prepare(query).get(...params) ?? null),
      all: async () => ({ results: sql.prepare(query).all(...params) }),
      run: async () => ({ meta: { changes: sql.prepare(query).run(...params).changes } }),
    };
  }

  return {
    sql,
    DB: {
      prepare,
      batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
    },
    seedMeta(key, value) {
      sql.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
    },
  };
}

function installCache(t) {
  const original = globalThis.caches;
  const store = new Map();
  const deletedKeys = [];
  const matchedKeys = [];

  globalThis.caches = {
    default: {
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        matchedKeys.push(key);
        const hit = store.get(key);
        return hit ? hit.clone() : undefined;
      },
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        store.set(key, res.clone());
      },
      async delete(req) {
        const key = typeof req === 'string' ? req : req.url;
        deletedKeys.push(key);
        return store.delete(key);
      },
    },
  };
  t.after(() => {
    globalThis.caches = original;
  });
  return { store, deletedKeys, matchedKeys };
}

function assertSecurityHeaders(res) {
  const csp = res.headers.get('Content-Security-Policy');
  assert.equal(csp, CSP);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self' 'unsafe-inline' https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\//);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /img-src 'self' data: blob: https:\/\/tiles\.openfreemap\.org https:\/\/gibs\.earthdata\.nasa\.gov/);
  assert.match(csp, /connect-src 'self' https:\/\/tiles\.openfreemap\.org https:\/\/gibs\.earthdata\.nasa\.gov/);
  assert.match(csp, /font-src 'self' https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /child-src blob:/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('Permissions-Policy'), 'geolocation=(), camera=(), microphone=()');
  assert.equal(res.headers.get('Strict-Transport-Security'), 'max-age=31536000');
}

function createAssetsStub(handler) {
  return {
    async fetch(request) {
      return handler(request);
    },
  };
}

test('HTTP requests redirect 308 to HTTPS preserving host, path, and query', async () => {
  const res = await worker.fetch(
    new Request('http://ocean.transbulent.id/api/point?lat=-8.2&lon=110.3'),
    {}
  );
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('Location'), 'https://ocean.transbulent.id/api/point?lat=-8.2&lon=110.3');
  assertSecurityHeaders(res);

  const rootRes = await worker.fetch(new Request('http://ocean.transbulent.id/gelombang/'), {});
  assert.equal(rootRes.status, 308);
  assert.equal(rootRes.headers.get('Location'), 'https://ocean.transbulent.id/gelombang/');
  assertSecurityHeaders(rootRes);
});

test('Disallowed HTTP methods return 405 with Allow: GET, HEAD; GET /api/internal/notify returns 405', async () => {
  for (const [method, path] of [
    ['POST', '/'],
    ['POST', '/api/point?lat=-8&lon=110'],
    ['PUT', '/api/health'],
    ['DELETE', '/data/waves/manifest.json'],
    ['PATCH', '/api/status'],
    ['OPTIONS', '/api/point'],
  ]) {
    const res = await worker.fetch(new Request(`https://ocean.transbulent.id${path}`, { method }), {});
    assert.equal(res.status, 405, `Expected 405 for ${method} ${path}`);
    assert.equal(res.headers.get('Allow'), 'GET, HEAD');
    assertSecurityHeaders(res);
  }

  const notifyGet = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', { method: 'GET' }),
    { OCEAN_INGEST_TOKEN: 'secret-token' }
  );
  assert.equal(notifyGet.status, 405);
  assert.equal(notifyGet.headers.get('Allow'), 'POST');
  assertSecurityHeaders(notifyGet);

  const headHealth = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/health', { method: 'HEAD' }),
    {}
  );
  assert.equal(headHealth.status, 200);
  assert.equal(await headHealth.text(), '');
  assertSecurityHeaders(headHealth);
});

test('CSP headers and SOCIAL_CORNER_HTML are applied on HTML assets while non-HTML assets remain unmodified', async (t) => {
  const env = {
    ASSETS: createAssetsStub(async (req) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/app.js') {
        return new Response('console.log("ocean");', {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        });
      }
      return new Response('<!doctype html><html lang="id"><body><main>Peta Gelombang</main></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }),
  };

  const htmlRes = await worker.fetch(new Request('https://ocean.transbulent.id/'), env);
  assert.equal(htmlRes.status, 200);
  assertSecurityHeaders(htmlRes);
  const html = await htmlRes.text();
  assert.ok(html.includes(SOCIAL_CORNER_HTML.trim()), 'Expected SOCIAL_CORNER_HTML injected into HTML');
  assert.match(html, /class="tb-social-corner"/);
  assert.ok(html.indexOf('tb-social-corner') < html.indexOf('</body>'));

  const jsRes = await worker.fetch(new Request('https://ocean.transbulent.id/app.js'), env);
  assert.equal(jsRes.status, 200);
  assertSecurityHeaders(jsRes);
  assert.equal(await jsRes.text(), 'console.log("ocean");');

  // Verify native Cloudflare HTMLRewriter branch when HTMLRewriter global is present
  const originalRewriter = globalThis.HTMLRewriter;
  let rewriterInvoked = false;
  globalThis.HTMLRewriter = class MockHTMLRewriter {
    on(selector, handlers) {
      assert.equal(selector, 'body');
      this.handlers = handlers;
      return this;
    }
    async transform(res) {
      rewriterInvoked = true;
      let appended = '';
      this.handlers.element({
        append(chunk, opts) {
          assert.equal(opts.html, true);
          appended = chunk;
        },
      });
      const text = await res.text();
      return new Response(text.replace('</body>', `${appended}</body>`), {
        status: res.status,
        headers: res.headers,
      });
    }
  };
  t.after(() => {
    globalThis.HTMLRewriter = originalRewriter;
  });

  const edgeHtmlRes = await worker.fetch(new Request('https://ocean.transbulent.id/'), env);
  assert.equal(rewriterInvoked, true);
  assertSecurityHeaders(edgeHtmlRes);
  assert.match(await edgeHtmlRes.text(), /tb-social-corner/);
});

test('/data/* serves R2 hits with proper Content-Type and Cache-Control and falls back transparently to ASSETS', async () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2]);
  const r2Calls = [];
  const assetCalls = [];

  const envWithR2 = {
    OCEAN_R2: {
      async get(key) {
        r2Calls.push(key);
        if (key === 'waves/frames/2026112400/000.png') {
          return {
            body: pngBytes,
            httpEtag: '"r2-png-etag"',
            httpMetadata: { contentType: 'image/png' },
          };
        }
        if (key === 'waves/manifest.json') {
          return {
            body: JSON.stringify({ run_id: '2026112400', frames: 40 }),
            httpMetadata: { contentType: 'application/json' },
          };
        }
        return null;
      },
    },
    ASSETS: createAssetsStub(async (req) => {
      const { pathname } = new URL(req.url);
      assetCalls.push(pathname);
      if (pathname === '/data/sst/index.json') {
        return new Response(JSON.stringify({ regions: ['selatan-jawa'] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (pathname === '/data/frames/2026112400/001.png') {
        return new Response(pngBytes, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }),
  };

  // 1. R2 frame PNG hit -> immutable 7d cache
  const r2Png = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/waves/frames/2026112400/000.png'),
    envWithR2
  );
  assert.equal(r2Png.status, 200);
  assert.equal(r2Png.headers.get('Content-Type'), 'image/png');
  assert.equal(r2Png.headers.get('Cache-Control'), 'public, max-age=604800, immutable');
  assert.equal(r2Png.headers.get('ETag'), '"r2-png-etag"');
  assertSecurityHeaders(r2Png);
  assert.deepEqual(new Uint8Array(await r2Png.arrayBuffer()), pngBytes);
  assert.equal(assetCalls.length, 0);

  // 2. R2 JSON hit -> 5m cache + UTF-8 json content-type
  const r2Json = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/waves/manifest.json'),
    envWithR2
  );
  assert.equal(r2Json.status, 200);
  assert.equal(r2Json.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(r2Json.headers.get('Cache-Control'), 'public, max-age=300');
  assertSecurityHeaders(r2Json);
  assert.deepEqual(await r2Json.json(), { run_id: '2026112400', frames: 40 });

  // 3. R2 miss -> fallback to ASSETS
  const fallbackJson = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/sst/index.json'),
    envWithR2
  );
  assert.equal(fallbackJson.status, 200);
  assert.equal(fallbackJson.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(fallbackJson.headers.get('Cache-Control'), 'public, max-age=300');
  assertSecurityHeaders(fallbackJson);
  assert.deepEqual(await fallbackJson.json(), { regions: ['selatan-jawa'] });

  // 4. R2 unbound -> fallback to ASSETS for frame PNG
  const envNoR2 = { ASSETS: envWithR2.ASSETS };
  const fallbackPng = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/frames/2026112400/001.png'),
    envNoR2
  );
  assert.equal(fallbackPng.status, 200);
  assert.equal(fallbackPng.headers.get('Content-Type'), 'image/png');
  assert.equal(fallbackPng.headers.get('Cache-Control'), 'public, max-age=604800, immutable');
  assertSecurityHeaders(fallbackPng);

  // 5. Missing file in both R2 & ASSETS -> 404 with no-store
  const missing = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/missing.json'),
    envWithR2
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('Cache-Control'), 'no-store');
  assertSecurityHeaders(missing);

  // 6. Traversal / invalid keys -> 400
  for (const badPath of ['/data/', '/data/waves/..%2fsecret.json', '/data/waves%5csecret.json']) {
    const badData = await worker.fetch(
      new Request(`https://ocean.transbulent.id${badPath}`),
      envWithR2
    );
    assert.equal(badData.status, 400, `Expected 400 for ${badPath}`);
    assertSecurityHeaders(badData);
  }
});

test('/api/point rejects invalid coordinates with 400, snaps valid coordinates to 0.1 deg, proxies Open-Meteo, and caches 3h', async (t) => {
  const { matchedKeys } = installCache(t);
  let upstreamCalls = [];

  const env = {
    __FETCH: async (url, init) => {
      upstreamCalls.push({ url, init });
      return new Response(
        JSON.stringify({
          latitude: -8.2,
          longitude: 110.4,
          timezone: 'Asia/Jakarta',
          timezone_abbreviation: 'WIB',
          hourly_units: {
            wave_height_best_match: 'm',
            sea_level_height_msl_best_match: 'm',
          },
          hourly: {
            time: ['2026-11-24T00:00', '2026-11-24T01:00'],
            wave_height_best_match: [2.4, 2.6],
            wave_height_ncep_gfswave025: [2.3, 2.5],
            wave_height_ecmwf_wam025: [2.5, 2.7],
            wave_period_best_match: [12.5, 13.0],
            wave_direction_best_match: [195, 198],
            swell_wave_height_best_match: [2.1, 2.2],
            swell_wave_period_best_match: [14.0, 14.2],
            swell_wave_direction_best_match: [200, 202],
            wind_wave_height_best_match: [0.8, 0.9],
            sea_level_height_msl_best_match: [0.42, 0.55],
            unexpected_field: [999, 999],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  };

  // Invalid coordinate cases
  for (const query of [
    '',
    '?lat=&lon=110',
    '?lat=abc&lon=110',
    '?lat=Infinity&lon=110',
    '?lat=-80.1&lon=110',
    '?lat=80.1&lon=110',
    '?lat=-8&lon=-180.1',
    '?lat=-8&lon=180.1',
  ]) {
    const bad = await worker.fetch(new Request(`https://ocean.transbulent.id/api/point${query}`), env);
    assert.equal(bad.status, 400, `Expected 400 for query ${query}`);
    assert.equal(bad.headers.get('Cache-Control'), 'no-store');
    assertSecurityHeaders(bad);
  }
  assert.equal(upstreamCalls.length, 0);

  // Valid coordinate -> snaps (-8.24, 110.36) -> (-8.2, 110.4)
  const waitUntilJobs = [];
  const res1 = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/point?lat=-8.24&lon=110.36'),
    env,
    { waitUntil: (p) => waitUntilJobs.push(p) }
  );
  await Promise.all(waitUntilJobs);

  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('Cache-Control'), 'public, max-age=10800');
  assertSecurityHeaders(res1);

  assert.equal(upstreamCalls.length, 1);
  const calledUrl = new URL(upstreamCalls[0].url);
  assert.equal(calledUrl.origin, 'https://marine-api.open-meteo.com');
  assert.equal(calledUrl.pathname, '/v1/marine');
  assert.equal(calledUrl.searchParams.get('latitude'), '-8.2');
  assert.equal(calledUrl.searchParams.get('longitude'), '110.4');
  assert.equal(calledUrl.searchParams.get('models'), 'best_match,ncep_gfswave025,ecmwf_wam025');
  assert.equal(calledUrl.searchParams.get('forecast_days'), '16');
  assert.equal(calledUrl.searchParams.get('timezone'), 'auto');
  assert.match(calledUrl.searchParams.get('hourly') || '', /sea_level_height_msl/);
  assert.ok(upstreamCalls[0].init.signal instanceof AbortSignal);

  const body1 = await res1.json();
  assert.equal(body1.lat, -8.2);
  assert.equal(body1.lon, 110.4);
  assert.equal(body1.timezone, 'Asia/Jakarta');
  assert.equal(body1.timezone_abbreviation, 'WIB');
  assert.equal(body1.attribution, 'Open-Meteo Marine (NCEP GFS-Wave & ECMWF WAM)');
  assert.deepEqual(body1.hourly.time, ['2026-11-24T00:00', '2026-11-24T01:00']);
  assert.deepEqual(body1.hourly.wave_height_best_match, [2.4, 2.6]);
  assert.deepEqual(body1.hourly.sea_level_height_msl_best_match, [0.42, 0.55]);
  assert.equal(body1.hourly.unexpected_field, undefined);

  // Second request snapping to the same 0.1 deg cell hits caches.default
  const res2 = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/point?lat=-8.21&lon=110.44'),
    env
  );
  assert.equal(res2.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.ok(
    matchedKeys.includes('https://cache.ocean-transbulent.internal/api/point?lat=-8.2&lon=110.4')
  );
  const body2 = await res2.json();
  assert.equal(body2.lat, -8.2);
  assert.equal(body2.lon, 110.4);

  // Upstream failure returns 502 without caching
  const errEnv = {
    __FETCH: async () => new Response('upstream failure', { status: 503 }),
  };
  const errRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/point?lat=-7.5&lon=106.5'),
    errEnv
  );
  assert.equal(errRes.status, 502);
  assert.equal(errRes.headers.get('Cache-Control'), 'no-store');
  assertSecurityHeaders(errRes);
});

test('/api/health and /api/status support static-fallback and D1-backed modes', async (t) => {
  // 1. Unbound DB -> static-fallback
  for (const path of ['/api/health', '/api/status']) {
    const res = await worker.fetch(new Request(`https://ocean.transbulent.id${path}`), {});
    assert.equal(res.status, 200);
    assertSecurityHeaders(res);
    assert.deepEqual(await res.json(), {
      ok: true,
      state: 'static-fallback',
      feeds: { wave: 'bundled', sst: 'bundled' },
    });
  }

  // 2. Bound empty D1 -> static-fallback
  const db = await createSqliteDb(t);
  const emptyRes = await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB });
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(await emptyRes.json(), {
    ok: true,
    state: 'static-fallback',
    feeds: { wave: 'bundled', sst: 'bundled' },
  });

  // 3. Fresh D1 rows -> ready
  const now = Math.floor(Date.now() / 1000);
  db.seedMeta('last_wave_ingest', { at: now - 1800, ok: true, feed: 'wave', total: 40, sources: { wave: 40 } });
  db.seedMeta('last_sst_ingest', { at: now - 7200, ok: true, feed: 'sst', total: 10, sources: { sst: 10 } });
  db.seedMeta('last_attempt', { at: now - 1800, ok: true, feed: 'wave', total: 40, sources: { wave: 40 } });

  const readyRes = await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB });
  assert.equal(readyRes.status, 200);
  assertSecurityHeaders(readyRes);
  const readyBody = await readyRes.json();
  assert.equal(readyBody.ok, true);
  assert.equal(readyBody.state, 'ready');
  assert.deepEqual(readyBody.feeds, { wave: 'ok', sst: 'ok' });
  assert.equal(readyBody.health.state, 'ready');
  assert.equal(readyBody.last_wave_ingest.sources.wave, 40);

  // 4. Wave older than 12h -> stale
  db.seedMeta('last_wave_ingest', { at: now - 13 * 3600, ok: true, feed: 'wave', total: 40, sources: { wave: 40 } });
  db.seedMeta('last_attempt', { at: now - 13 * 3600, ok: true, feed: 'wave', total: 40, sources: { wave: 40 } });

  const staleRes = await worker.fetch(new Request('https://ocean.transbulent.id/api/status'), { DB: db.DB });
  assert.equal(staleRes.status, 200);
  const staleBody = await staleRes.json();
  assert.equal(staleBody.ok, false);
  assert.equal(staleBody.state, 'stale');
  assert.equal(staleBody.feeds.wave, 'stale');
  assert.equal(staleBody.health.state, 'stale');

  // 5. Recent failed wave attempt -> stale with last_check_failed: true
  db.seedMeta('last_wave_ingest', { at: now - 3600, ok: true, feed: 'wave', total: 40, sources: { wave: 40 } });
  db.seedMeta('last_attempt', { at: now - 60, ok: false, feed: 'wave', sources: { wave: 'upstream_error' } });

  const failedRes = await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB });
  assert.equal(failedRes.status, 200);
  const failedBody = await failedRes.json();
  assert.equal(failedBody.ok, false);
  assert.equal(failedBody.state, 'stale');
  assert.equal(failedBody.health.last_check_failed, true);
});

test('/api/internal/notify enforces Bearer auth (503/401), records D1 ingest_runs & meta, and purges cached manifests', async (t) => {
  const { store, deletedKeys } = installCache(t);
  const db = await createSqliteDb(t);

  // Pre-seed cache entries to verify purge
  await globalThis.caches.default.put(
    new Request('https://ocean.transbulent.id/data/waves/manifest.json'),
    new Response('{}', { status: 200 })
  );
  await globalThis.caches.default.put(
    new Request('https://ocean.transbulent.id/data/sst/index.json'),
    new Response('{}', { status: 200 })
  );

  // 1. Token unconfigured -> 503
  const unconfigured = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ feed: 'wave', runId: 'r1', ok: true }),
    }),
    { DB: db.DB }
  );
  assert.equal(unconfigured.status, 503);
  assertSecurityHeaders(unconfigured);

  const env = { DB: db.DB, OCEAN_INGEST_TOKEN: 'super-secret-ingest-token-123' };

  // 2. Missing or wrong Bearer token -> 401
  const missingAuth = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ feed: 'wave', runId: 'r1', ok: true }),
    }),
    env
  );
  assert.equal(missingAuth.status, 401);
  assertSecurityHeaders(missingAuth);

  const wrongAuth = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer wrong-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ feed: 'wave', runId: 'r1', ok: true }),
    }),
    env
  );
  assert.equal(wrongAuth.status, 401);
  assertSecurityHeaders(wrongAuth);

  // 3. Invalid payload -> 400
  const badBody = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-ingest-token-123',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ feed: 'invalid', runId: '' }),
    }),
    env
  );
  assert.equal(badBody.status, 400);

  // 4. Authorized valid notify -> 200, writes D1, purges cache
  const notifyRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-ingest-token-123',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        feed: 'wave',
        runId: '20261124T06',
        ok: true,
        summary: {
          frames: 40,
          coastal_summaries: [
            { region: 'idn', corridor_id: 'selatan-jawa', peak_hs: 3.6, rob_risk: 'sedang' },
          ],
        },
      }),
    }),
    env
  );
  assert.equal(notifyRes.status, 200);
  assertSecurityHeaders(notifyRes);
  assert.deepEqual(await notifyRes.json(), { ok: true });

  const runs = db.sql.prepare('SELECT feed, run_id, ok, summary_json FROM ingest_runs').all();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].feed, 'wave');
  assert.equal(runs[0].run_id, '20261124T06');
  assert.equal(runs[0].ok, 1);

  const coastal = db.sql.prepare('SELECT region, corridor_id, peak_hs, rob_risk FROM coastal_summaries').all();
  assert.equal(coastal.length, 1);
  assert.equal(coastal[0].corridor_id, 'selatan-jawa');
  assert.equal(coastal[0].peak_hs, 3.6);

  assert.equal(store.has('https://ocean.transbulent.id/data/waves/manifest.json'), false);
  assert.equal(store.has('https://ocean.transbulent.id/data/sst/index.json'), false);
  assert.ok(deletedKeys.includes('https://ocean.transbulent.id/data/waves/manifest.json'));
  assert.ok(deletedKeys.includes('https://ocean.transbulent.id/data/sst/index.json'));

  // Health now reflects ready wave feed from D1
  const healthAfter = await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), env);
  assert.equal(healthAfter.status, 200);
  const healthJson = await healthAfter.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.state, 'ready');
  assert.equal(healthJson.feeds.wave, 'ok');
  assert.equal(healthJson.feeds.sst, 'bundled');

  // SST notify updates sst feed too
  const sstNotify = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-ingest-token-123',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        feed: 'sst',
        runId: '20261124-oisst',
        ok: true,
        summary: { regions: 10 },
      }),
    }),
    env
  );
  assert.equal(sstNotify.status, 200);
  const healthBoth = await (await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), env)).json();
  assert.equal(healthBoth.state, 'ready');
  assert.deepEqual(healthBoth.feeds, { wave: 'ok', sst: 'ok' });

  // Failed wave notify updates last_attempt without clobbering last_wave_ingest, flipping health to stale
  const failedNotify = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/internal/notify', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer super-secret-ingest-token-123',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        feed: 'wave',
        runId: '20261124T12',
        ok: false,
        summary: { code: 'timeout' },
      }),
    }),
    env
  );
  assert.equal(failedNotify.status, 200);
  const healthFailed = await (await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), env)).json();
  assert.equal(healthFailed.ok, false);
  assert.equal(healthFailed.state, 'stale');
  assert.equal(healthFailed.health.last_check_failed, true);
  assert.ok(healthFailed.last_wave_ingest.sources.wave === 40);
});

test('/api/point handles boundary coordinates, -0 normalization, upstream timeouts (504), and unknown /api/* returns 404', async (t) => {
  const { matchedKeys } = installCache(t);
  const env = {
    __FETCH: async () => new Response(
      JSON.stringify({
        timezone: 'GMT',
        timezone_abbreviation: 'GMT',
        hourly: {
          time: ['2026-11-24T00:00'],
          wave_height_best_match: [1.1],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    ),
  };

  // -0.04 snaps cleanly to 0 (not -0)
  const zeroRes = await worker.fetch(new Request('https://ocean.transbulent.id/api/point?lat=-0.04&lon=0.04'), env);
  assert.equal(zeroRes.status, 200);
  const zeroJson = await zeroRes.json();
  assert.equal(Object.is(zeroJson.lat, 0), true);
  assert.equal(Object.is(zeroJson.lon, 0), true);
  assert.ok(matchedKeys.includes('https://cache.ocean-transbulent.internal/api/point?lat=0.0&lon=0.0'));

  // Boundary coords (-80, -180) and (80, 180) are accepted
  for (const [lat, lon] of [[-80, -180], [80, 180]]) {
    const bRes = await worker.fetch(
      new Request(`https://ocean.transbulent.id/api/point?lat=${lat}&lon=${lon}`),
      env
    );
    assert.equal(bRes.status, 200);
  }

  // Timeout error -> 504
  const timeoutEnv = {
    __FETCH: async () => {
      const e = new Error('timed out');
      e.name = 'TimeoutError';
      throw e;
    },
  };
  const timeoutRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/api/point?lat=-5&lon=115'),
    timeoutEnv
  );
  assert.equal(timeoutRes.status, 504);
  assertSecurityHeaders(timeoutRes);

  // Unknown /api/* -> 404 JSON
  const unknownApi = await worker.fetch(new Request('https://ocean.transbulent.id/api/unknown'), env);
  assert.equal(unknownApi.status, 404);
  assertSecurityHeaders(unknownApi);
  assert.deepEqual(await unknownApi.json(), { error: 'not found' });
});

test('/data/geo/world-land.geojson serves application/geo+json with immutable cache headers from R2 and ASSETS fallback', async (t) => {
  const { store } = installCache(t);
  const sampleGeo = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [[[105.0, -7.0], [114.0, -7.0], [114.0, -6.0], [105.0, -6.0], [105.0, -7.0]]],
        },
      },
    ],
  };

  let r2Reads = 0;
  const envWithR2 = {
    OCEAN_R2: {
      async get(key) {
        r2Reads += 1;
        if (key === 'geo/world-land.geojson') {
          return {
            body: JSON.stringify(sampleGeo),
            httpEtag: '"geo-v1"',
            httpMetadata: { contentType: 'application/octet-stream' },
          };
        }
        return null;
      },
    },
    ASSETS: createAssetsStub(async (req) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/data/geo/world-borders.geojson') {
        return new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      return new Response('Not found', { status: 404 });
    }),
  };

  const geoRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/geo/world-land.geojson'),
    envWithR2
  );
  assert.equal(geoRes.status, 200);
  assert.equal(geoRes.headers.get('Content-Type'), 'application/geo+json; charset=utf-8');
  assert.equal(geoRes.headers.get('Cache-Control'), 'public, max-age=604800, immutable');
  assert.equal(geoRes.headers.get('ETag'), '"geo-v1"');
  assertSecurityHeaders(geoRes);
  assert.deepEqual(await geoRes.json(), sampleGeo);
  assert.equal(r2Reads, 1);
  assert.equal(store.has('https://ocean.transbulent.id/data/geo/world-land.geojson'), true);

  // Second request without query string hits edge cache without touching R2 again
  const cachedRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/geo/world-land.geojson'),
    envWithR2
  );
  assert.equal(cachedRes.status, 200);
  assert.equal(cachedRes.headers.get('Content-Type'), 'application/geo+json; charset=utf-8');
  assert.equal(cachedRes.headers.get('Cache-Control'), 'public, max-age=604800, immutable');
  assert.equal(r2Reads, 1);

  // Query string (?v=2) bypasses edge cache cleanly
  const bustedRes = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/geo/world-land.geojson?v=2'),
    envWithR2
  );
  assert.equal(bustedRes.status, 200);
  assert.equal(r2Reads, 2);

  // ASSETS fallback also forces application/geo+json and immutable cache headers
  const fallbackGeo = await worker.fetch(
    new Request('https://ocean.transbulent.id/data/geo/world-borders.geojson'),
    envWithR2
  );
  assert.equal(fallbackGeo.status, 200);
  assert.equal(fallbackGeo.headers.get('Content-Type'), 'application/geo+json; charset=utf-8');
  assert.equal(fallbackGeo.headers.get('Cache-Control'), 'public, max-age=604800, immutable');
  assertSecurityHeaders(fallbackGeo);
});

test('scheduled() updates R2 coastal-peaks.json in 3 batched calls, updates D1 meta & coastal_summaries, purges cache, and makes /api/health ready', async (t) => {
  const { store, deletedKeys } = installCache(t);
  const db = await createSqliteDb(t);

  // Pre-seed cache entries to verify purge
  for (const path of [
    '/data/waves/manifest.json',
    '/data/waves/indonesia/coastal-peaks.json',
    '/data/waves/global/coastal-peaks.json',
    '/data/waves/us-west-coast/coastal-peaks.json',
  ]) {
    await globalThis.caches.default.put(
      new Request(`https://ocean.transbulent.id${path}`),
      new Response('{"stale":true}', { status: 200 })
    );
  }

  const r2Store = new Map([
    [
      'waves/indonesia/coastal-peaks.json',
      JSON.stringify({
        region: 'indonesia',
        regionName: 'Perairan Indonesia',
        timezone: 'Asia/Jakarta',
        tzLabel: 'WIB',
        headline: {},
        corridors: [
          {
            id: 'selatan-jawa-diy',
            name: 'Selatan Jateng â€“ DIY',
            short: 'Cilacapâ€“DIY',
            shortName: 'Cilacapâ€“DIY',
            coordinates: [[109.0, -7.8], [110.7, -8.1]],
            samplePoint: [110.1, -8.25],
            samplePoints: [[110.1, -8.25], [110.7, -8.4]],
            labelAnchor: [109.6, -7.9],
            labelOffset: [-20, 32],
          },
          {
            id: 'selat-makassar',
            name: 'Selat Makassar & Sulawesi',
            short: 'Selat Makassar',
            shortName: 'Selat Makassar',
            coordinates: [[118.8, -0.9], [118.6, -2.5]],
            samplePoint: [118.8, -0.5],
            samplePoints: [[118.8, -0.5]],
            labelAnchor: [118.8, -1.6],
            labelOffset: [64, -12],
          },
        ],
      }),
    ],
    [
      'waves/global/coastal-peaks.json',
      JSON.stringify({
        region: 'global',
        regionName: 'Samudra Global',
        timezone: 'UTC',
        tzLabel: 'UTC',
        headline: {},
        corridors: [
          {
            id: 'north-atlantic',
            name: 'Atlantik Utara',
            short: 'Atlantik Utara',
            shortName: 'Atlantik Utara',
            coordinates: [[-20.0, 52.0], [-15.0, 55.0]],
            samplePoint: [-18.0, 54.0],
            samplePoints: [[-18.0, 54.0]],
            labelAnchor: [-18.0, 54.0],
            labelOffset: [0, -10],
          },
        ],
      }),
    ],
    [
      'waves/us-west-coast/coastal-peaks.json',
      JSON.stringify({
        region: 'us-west-coast',
        regionName: 'US West Coast',
        timezone: 'America/New_York',
        tzLabel: 'ET',
        headline: {},
        corridors: [
          {
            id: 'oregon',
            name: 'Oregon',
            short: 'Oregon',
            shortName: 'Oregon',
            coordinates: [[-124.2, 45.0], [-124.4, 43.0]],
            samplePoint: [-124.7, 44.3],
            samplePoints: [[-124.7, 44.3]],
            labelAnchor: [-124.25, 44.1],
            labelOffset: [-88, 0],
          },
        ],
      }),
    ],
  ]);

  const times = Array.from({ length: 168 }, (_, h) => {
    const dt = new Date(Date.UTC(2026, 10, 24, h, 0, 0));
    return dt.toISOString().slice(0, 16);
  });

  function buildPointSeries(baseHs, peakHour, peakHs, peakTp, peakDir, baseSl, spikeSl) {
    const wave_height = Array.from({ length: 168 }, (_, h) => (h === peakHour ? peakHs : baseHs));
    const wave_period = Array.from({ length: 168 }, (_, h) => (h === peakHour ? peakTp : 8.0));
    const wave_direction = Array.from({ length: 168 }, (_, h) => (h === peakHour ? peakDir : 180));
    const sea_level_height_msl = Array.from({ length: 168 }, (_, h) => (h === 20 && spikeSl !== null ? spikeSl : baseSl));
    return { hourly: { time: times, wave_height, wave_period, wave_direction, sea_level_height_msl } };
  }

  const upstreamRequests = [];
  const env = {
    DB: db.DB,
    OCEAN_R2: {
      async get(key) {
        const val = r2Store.get(key);
        if (!val) return null;
        return {
          body: val,
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
          async json() {
            return JSON.parse(val);
          },
        };
      },
      async put(key, value) {
        r2Store.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value));
      },
    },
    __FETCH: async (url) => {
      upstreamRequests.push(url);
      const parsed = new URL(url);
      const lats = parsed.searchParams.get('latitude').split(',');
      if (lats.length === 3) {
        // Indonesia batch: 2 points for selatan-jawa-diy + 1 point for selat-makassar
        return Response.json([
          buildPointSeries(2.0, 42, 3.2, 13.4, 195, 1.0, 2.0),
          buildPointSeries(1.5, 42, 2.8, 12.0, 190, 1.0, null),
          buildPointSeries(0.6, 12, 1.0, 6.2, 45, 0.5, 1.5),
        ]);
      }
      if (lats[0].startsWith('54')) {
        return Response.json(buildPointSeries(2.0, 0, 4.2, 14.5, 270, 0.2, null));
      }
      return Response.json(buildPointSeries(2.5, 6, 5.0, 15.0, 290, 0.4, null));
    },
  };

  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);

  // Only 3 external HTTP calls total (1 batched call per region)
  assert.equal(upstreamRequests.length, 3);
  for (const reqUrl of upstreamRequests) {
    const u = new URL(reqUrl);
    assert.equal(u.origin, 'https://marine-api.open-meteo.com');
    assert.equal(u.searchParams.get('forecast_days'), '7');
    assert.equal(u.searchParams.get('timezone'), 'UTC');
    assert.equal(u.searchParams.get('hourly'), 'wave_height,wave_period,wave_direction,sea_level_height_msl');
  }

  // Verify Indonesia R2 coastal-peaks.json recalculations
  const idnPeaks = JSON.parse(r2Store.get('waves/indonesia/coastal-peaks.json'));
  const jawa = idnPeaks.corridors.find((c) => c.id === 'selatan-jawa-diy');
  assert.equal(jawa.peakHs, 3.2);
  assert.equal(jawa.rangeMinHs, 2.8);
  assert.equal(jawa.rangeMaxHs, 3.2);
  assert.equal(jawa.hmax, 5.95);
  assert.equal(jawa.peakTp, 13.4);
  assert.equal(jawa.peakDirDeg, 195);
  assert.equal(jawa.peakTimeIso, '2026-11-25T18:00:00Z');
  assert.equal(jawa.peakFrameIndex, 14);
  assert.equal(jawa.bmkgKey, 'tinggi');
  assert.equal(jawa.tideAnomalyM, 1);
  assert.equal(jawa.waveSetupM, 0.48);
  assert.equal(jawa.totalCoastalSurgeM, 1.48);
  assert.equal(jawa.robRisk, 'siaga');

  const makassar = idnPeaks.corridors.find((c) => c.id === 'selat-makassar');
  assert.equal(makassar.peakHs, 1.0);
  assert.equal(makassar.tideAnomalyM, 0.99);
  assert.equal(makassar.waveSetupM, 0.15);
  assert.equal(makassar.totalCoastalSurgeM, 1.14);
  assert.equal(makassar.robRisk, 'waspada');

  assert.equal(idnPeaks.headline.peakCorridorId, 'selatan-jawa-diy');
  assert.equal(idnPeaks.headline.peakHs, 3.2);
  assert.equal(idnPeaks.headline.hmax, 5.95);
  assert.equal(idnPeaks.headline.bmkgKey, 'tinggi');
  assert.equal(idnPeaks.headline.robRisk, 'siaga');
  assert.match(idnPeaks.headline.title, /GELOMBANG TINGGI/);

  // Verify Global & US West Coast R2 coastal-peaks.json
  const globalPeaks = JSON.parse(r2Store.get('waves/global/coastal-peaks.json'));
  assert.equal(globalPeaks.corridors[0].peakHs, 4.2);
  assert.equal(globalPeaks.corridors[0].bmkgKey, 'sangat-tinggi');
  assert.equal(globalPeaks.corridors[0].tideAnomalyM, 0);
  assert.equal(globalPeaks.corridors[0].waveSetupM, 0.63);
  assert.equal(globalPeaks.corridors[0].robRisk, 'rendah');

  const usPeaks = JSON.parse(r2Store.get('waves/us-west-coast/coastal-peaks.json'));
  assert.equal(usPeaks.corridors[0].peakHs, 5.0);
  assert.equal(usPeaks.corridors[0].peakFrameIndex, 2);

  // Verify D1 meta, ingest_runs, and coastal_summaries
  const summaries = db.sql
    .prepare('SELECT region, corridor_id, peak_hs, rob_risk FROM coastal_summaries ORDER BY region, corridor_id')
    .all();
  assert.equal(summaries.length, 4);
  assert.deepEqual({ ...summaries.find((r) => r.corridor_id === 'selatan-jawa-diy') }, {
    region: 'indonesia',
    corridor_id: 'selatan-jawa-diy',
    peak_hs: 3.2,
    rob_risk: 'siaga',
  });

  const runs = db.sql.prepare('SELECT feed, ok FROM ingest_runs').all();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].feed, 'wave');
  assert.equal(runs[0].ok, 1);

  const metaWave = JSON.parse(db.sql.prepare("SELECT value FROM meta WHERE key='last_wave_ingest'").get().value);
  assert.equal(metaWave.ok, true);
  assert.equal(metaWave.sources.wave, 3);

  // Verify caches.default purged
  assert.equal(store.has('https://ocean.transbulent.id/data/waves/manifest.json'), false);
  assert.equal(store.has('https://ocean.transbulent.id/data/waves/indonesia/coastal-peaks.json'), false);
  assert.equal(store.has('https://ocean.transbulent.id/data/waves/global/coastal-peaks.json'), false);
  assert.equal(store.has('https://ocean.transbulent.id/data/waves/us-west-coast/coastal-peaks.json'), false);
  assert.ok(deletedKeys.includes('https://ocean.transbulent.id/data/waves/manifest.json'));

  // /api/health & /api/status now report state: 'ready'
  for (const path of ['/api/health', '/api/status']) {
    const res = await worker.fetch(new Request(`https://ocean.transbulent.id${path}`), { DB: db.DB });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.state, 'ready');
    assert.equal(body.feeds.wave, 'ok');
    assert.equal(body.health.state, 'ready');
  }
});

test('scheduled() skips gracefully when R2 is unseeded and records failure on upstream timeout without crashing', async (t) => {
  installCache(t);
  const db = await createSqliteDb(t);

  // 1. Unseeded R2 -> 0 external calls, does not crash, /api/health stays static-fallback
  let fetchCalls = 0;
  await worker.scheduled({}, {
    DB: db.DB,
    OCEAN_R2: {
      async get() { return null; },
      async put() { throw new Error('should not write'); },
    },
    __FETCH: async () => {
      fetchCalls += 1;
      throw new Error('should not fetch');
    },
  });
  assert.equal(fetchCalls, 0);
  const fallbackHealth = await (await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB })).json();
  assert.equal(fallbackHealth.state, 'static-fallback');

  // 2. Seeded last_wave_ingest + seeded R2 + upstream TimeoutError -> records last_attempt failure without crashing
  const now = Math.floor(Date.now() / 1000);
  db.seedMeta('last_wave_ingest', {
    at: now - 1200,
    ok: true,
    feed: 'wave',
    total: 3,
    sources: { 'open-meteo': 3, 'pac-ioos-ww3': 1 },
  });
  db.seedMeta('last_sst_ingest', {
    at: now - 3600,
    ok: true,
    feed: 'sst',
    total: 5,
    sources: { 'noaa-oisst-v2.1': 5 },
  });
  db.seedMeta('last_attempt', {
    at: now - 1200,
    ok: true,
    sources: { 'open-meteo': 3, 'pac-ioos-ww3': 1, 'noaa-oisst-v2.1': 5 },
  });

  // Verify seeded source counts (open-meteo, pac-ioos-ww3, noaa-oisst-v2.1) immediately yield state: 'ready'
  const seededHealth = await (await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB })).json();
  assert.equal(seededHealth.ok, true);
  assert.equal(seededHealth.state, 'ready');
  assert.deepEqual(seededHealth.feeds, { wave: 'ok', sst: 'ok' });

  // Now simulate Open-Meteo timeout during scheduled()
  await worker.scheduled({}, {
    DB: db.DB,
    OCEAN_R2: {
      async get(key) {
        if (key !== 'waves/indonesia/coastal-peaks.json') return null;
        return {
          async json() {
            return {
              region: 'indonesia',
              corridors: [{ id: 'c1', name: 'Test', samplePoints: [[110.0, -8.0]] }],
            };
          },
        };
      },
      async put() { throw new Error('should not put on timeout'); },
    },
    __FETCH: async () => {
      const err = new Error('Open-Meteo timed out');
      err.name = 'TimeoutError';
      throw err;
    },
  });

  const lastAttempt = JSON.parse(db.sql.prepare("SELECT value FROM meta WHERE key='last_attempt'").get().value);
  assert.equal(lastAttempt.ok, false);
  assert.equal(lastAttempt.code, 'timeout');

  const healthAfterTimeout = await (await worker.fetch(new Request('https://ocean.transbulent.id/api/health'), { DB: db.DB })).json();
  assert.equal(healthAfterTimeout.state, 'stale');
  assert.equal(healthAfterTimeout.health.last_check_failed, true);
});


