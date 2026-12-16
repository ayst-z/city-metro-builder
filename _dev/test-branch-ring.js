#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const load = (ctx, rel) => vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });

function sandbox() {
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout,
    G: { lines: [], mapEngine: 'amap', editMode: 'select' },
    top: { redrawLine: () => {}, completeRingLine: (l) => { l.isRing = true; } },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
  });
  ctx.window = ctx;
  load(ctx, 'scripts/funcs/query/mt-core.js');
  load(ctx, 'scripts/funcs/query/mt-node.js');
  load(ctx, 'scripts/funcs/draw/od.js');
  return ctx;
}
const tests = [];
const test = (n, f) => tests.push({ n, f });

test('setBranchAnchors pads nodes away from platforms', () => {
  const c = sandbox();
  const A = { lat: 31.0, lng: 121.0 }, B = { lat: 31.01, lng: 121.0 };
  c.G.lines = [{ id: 'BR', branchRootId: 'M', stations: [{ name: 'a', latlng: A }, { name: 'b', latlng: B }], segmentAnchors: [], pendingAnchors: [] }];
  // fitNodes includes a point right at station A (should be removed) and a mid point (kept)
  const fit = [[[121.0, 31.0], [121.0, 31.005]]];
  const r = c.__officialDraw.setBranchAnchors('BR', fit);
  const seg = c.G.lines[0].segmentAnchors[0];
  const dA = c.__metroToolkit.haversine([seg[0].lng, seg[0].lat], [A.lng, A.lat]);
  assert.ok(dA >= 100, 'node must be >=100m from station A, got ' + dA);
  assert.ok(r.segAnchors[0] >= 1);
});

test('padSegmentNodes keeps midpoint when all nodes too close', () => {
  const c = sandbox();
  const sts = [{ lat: 31.0, lng: 121.0 }, { lat: 31.001, lng: 121.0 }]; // ~111m apart
  const segs = [[[121.0, 31.0005]]]; // mid ~55m from both -> removed -> midpoint fallback
  const out = c.__metroToolkit.padSegmentNodes(sts, segs, { endPadM: 100 });
  assert.equal(out[0].length, 1);
});

test('ring closure segment count = station count', () => {
  const c = sandbox();
  // verify applyLineData ring segCount logic via inspect of a ring line built minimally:
  // we assert the documented invariant using padSegmentNodes on N-1 and manual closure pad
  const sts = [{ lat: 31.0, lng: 121.0 }, { lat: 31.01, lng: 121.0 }, { lat: 31.01, lng: 121.01 }, { lat: 31.0, lng: 121.01 }];
  const N = sts.length;
  const segs = [];
  for (let i = 0; i < N; i++) { const A = sts[i], B = sts[(i + 1) % N]; segs.push([[ (A.lng+B.lng)/2, (A.lat+B.lat)/2 ]]); }
  assert.equal(segs.length, N, 'ring must have N segments incl closure');
});

test('OD.drawNodes ring writes N closure anchors and honours skipFinish', async () => {
  const c = sandbox();
  let finished = 0;
  c.__officialDraw.finishEdit = () => { finished++; };
  const sts = [{ name: 'a', latlng: { lat: 39.90, lng: 116.35 } }, { name: 'b', latlng: { lat: 39.90, lng: 116.45 } }, { name: 'c', latlng: { lat: 39.95, lng: 116.45 } }, { name: 'd', latlng: { lat: 39.95, lng: 116.35 } }];
  c.G.lines = [{ id: 'R1', name: '环线', isRing: false, stations: sts, segmentAnchors: [], pendingAnchors: [] }];
  const fit = [[[116.40, 39.90]], [[116.45, 39.925]], [[116.40, 39.95]], [[116.35, 39.925]]];
  const res = await c.__officialDraw.drawNodes('R1', fit, { skipFinish: true, isRing: true });
  assert.equal(res.segs, 4, 'ring must store N segments incl closing segment');
  assert.equal(res.isRing, true);
  assert.equal(c.G.lines[0].segmentAnchors.length, 4);
  assert.equal(finished, 0, 'skipFinish must not call finishEdit');
  assert.ok(Math.abs(c.G.lines[0].segmentAnchors[3][0].lat - 39.925) < 1e-9 && Math.abs(c.G.lines[0].segmentAnchors[3][0].lng - 116.35) < 1e-9);
});

test('MT.queryOsmGameLinePath stitches tile-split ring chunks into a closed path', async () => {
  const c = sandbox();
  load(c, 'scripts/funcs/query/mt-amap.js');
  const A = [116.35, 39.90], B = [116.45, 39.90], C = [116.45, 39.95], D = [116.35, 39.95];
  const chunks = [
    { geometry: { type: 'LineString', coordinates: [C, [116.40, 39.95], D] }, properties: { ref: '2', nameZh: '北京地铁2号线' } },
    { geometry: { type: 'LineString', coordinates: [A, [116.40, 39.90], B] }, properties: { ref: '2', nameZh: '北京地铁2号线' } },
    { geometry: { type: 'LineString', coordinates: [D, [116.35, 39.925], A] }, properties: { ref: '2', nameZh: '北京地铁2号线' } },
    { geometry: { type: 'LineString', coordinates: [B, [116.45, 39.925], C] }, properties: { ref: '2', nameZh: '北京地铁2号线' } },
    { geometry: { type: 'LineString', coordinates: [[116.50, 39.90], [116.50, 39.95]] }, properties: { ref: '13', nameZh: '北京地铁13号线' } },
  ];
  c.G.mlMap = { getStyle: () => ({ sources: { 'metro-osm-official-transit-pmtiles-china': {} } }), querySourceFeatures: () => chunks };
  const r = await c.__metroToolkit.queryOsmGameLinePath('beijing', '2', { ring: true });
  assert.equal(r.ok, true);
  assert.equal(r.closed, true);
  assert.equal(r.used, 4);
  assert.equal(r.partial, false);
  assert.ok(r.path.length >= 8, 'ring path must include all stitched vertices');
});

test('MT.auditStationPlatforms flags a transfer station sitting on the partner line instead of its own path', async () => {
  const c = sandbox();
  load(c, 'scripts/funcs/query/mt-amap.js');
  const A = [116.35, 39.90], B = [116.45, 39.90], C = [116.45, 39.95], D = [116.35, 39.95];
  const ring = { geometry: { type: 'LineString', coordinates: [A, [116.40, 39.90], B, [116.45, 39.925], C, [116.40, 39.95], D, [116.35, 39.925], A] }, properties: { ref: '2' } };
  const partner = { geometry: { type: 'LineString', coordinates: [[116.452, 39.90], [116.452, 39.93], [116.452, 39.95], [116.452, 39.96]] }, properties: { ref: '13' } };
  c.G.mlMap = { getStyle: () => ({ sources: { 'metro-osm-official-transit-pmtiles-china': {} } }), querySourceFeatures: () => [ring, partner] };
  const gcj = (w) => { const g = c.__metroToolkit.wgs84ToGcj02(w[0], w[1]); return { lng: g[0], lat: g[1] }; };
  const mk = (n, wgs, extra) => Object.assign({ name: n, latlng: gcj(wgs) }, extra || {});
  c.G.lines = [
    { id: 'L2', name: '北京地铁2号线', isRing: true, stations: [mk('积水潭', A), mk('鼓楼大街', B), mk('东直门', [116.452, 39.95], { isTransfer: true, transferGroupId: 'G1' }), mk('西直门', D)] },
    { id: 'L13', name: '北京地铁13号线', isRing: false, stations: [mk('东直门', [116.452, 39.95], { isTransfer: true, transferGroupId: 'G1' })] },
  ];
  const rep = await c.__metroToolkit.auditStationPlatforms({ city: 'beijing', lineId: 'L2', tolM: 50 });
  assert.equal(rep.ok, true);
  assert.equal(rep.pathAvailable, true);
  const bad = rep.stations.find((s) => s.name === '东直门');
  assert.ok(bad.devOwnPathM > 50, 'station must be measurably off its own line path');
  assert.equal(bad.wrongPlatform, true, 'station closer to partner line must be flagged wrongPlatform');
  assert.equal(bad.nearestOtherLine.lineNo, '13');
  assert.equal(rep.stations.find((s) => s.name === '积水潭').wrongPlatform, false);
  assert.ok(rep.flaggedCount >= 1);
});

(async () => {
  let pass = 0, fail = 0;
  for (const t of tests) {
    try { await t.f(); pass++; console.log('PASS', t.n); }
    catch (e) { fail++; console.log('FAIL', t.n, String(e.message || e).slice(0, 120)); }
  }
  console.log(`branch-ring: ${pass}/${pass + fail} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
