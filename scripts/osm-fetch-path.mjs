#!/usr/bin/env node
/**
 * osm-fetch-path.mjs — 从 OSM 主 API 取真实线路 way 几何（pmtiles 缺线/稀疏时用，如北京 S1 磁浮、2 号线弯道）
 * 用法：
 *   node scripts/osm-fetch-path.mjs --name 北京地铁2号线 --bbox 116.414,39.939,116.437,39.951
 *   node scripts/osm-fetch-path.mjs --nominatim 北京地铁S1线 --railways monorail,subway,light_rail
 * 选项：--name <线路名> --bbox <left,bottom,right,top>（面积<=0.25度²）| --nominatim <查询词>
 *       --railways <逗号列表，默认 subway,light_rail,monorail> --out <file> --limit <n>
 * 输出：JSON {source, query, ways:[{id,name,ref,railway,tags,points:[[lng,lat],...]}]}（WGS84，未转 GCJ）。
 * 页面拟合：points WGS→GCJ → 站点 GCJ→WGS 投影切段 → MT.fitSegmentNodes+curvatureThin → OD.drawNodes(skipFinish)。
 */
import fs from 'node:fs/promises';
const UA = 'city-metro-builder-osm-fetch/1.0';
function parseArgs(argv) {
  const o = { name: '', bbox: '', railways: 'subway,light_rail,monorail', out: '', nominatim: '', limit: 50 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v == null) throw new Error('缺少取值: ' + a); return v; };
    if (a === '--name') o.name = next();
    else if (a === '--bbox') o.bbox = next();
    else if (a === '--railways') o.railways = next();
    else if (a === '--out') o.out = next();
    else if (a === '--nominatim') o.nominatim = next();
    else if (a === '--limit') o.limit = parseInt(next(), 10) || 50;
    else if (a === '--help' || a === '-h') { console.log('用法: node scripts/osm-fetch-path.mjs --name <线路名> --bbox l,b,r,t | --nominatim <词> [--railways ...] [--out file]'); process.exit(0); }
    else throw new Error('未知参数: ' + a);
  }
  return o;
}
async function getJson(url, ms = 20000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' }, signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return await r.json(); }
  finally { clearTimeout(t); }
}
function keep(tags, name, rails) {
  if (!tags || !rails.includes(tags.railway)) return false; if (!name) return true;
  return String(tags.name || '').includes(name) || String(tags.ref || '') === name || String(tags.name || '') === name;
}
async function fromBbox(o, rails) {
  const b = o.bbox.split(',').map(Number); if (b.length !== 4 || b.some(x => !isFinite(x))) throw new Error('--bbox 需 left,bottom,right,top 四个数');
  const [l, bot, r, top] = b; if ((r - l) * (top - bot) > 0.25) throw new Error('bbox 面积过大（>0.25 度²），请缩小范围');
  const j = await getJson('https://api.openstreetmap.org/api/0.6/map.json?bbox=' + [l, bot, r, top].join(','), 40000);
  const nodes = new Map(); for (const e of j.elements || []) if (e.type === 'node') nodes.set(e.id, [e.lon, e.lat]);
  const ways = []; for (const e of j.elements || []) {
    if (e.type !== 'way' || !keep(e.tags, o.name, rails)) continue;
    const pts = (e.nodes || []).map(n => nodes.get(n)).filter(Boolean); if (pts.length >= 2) ways.push({ id: e.id, name: e.tags.name || '', ref: e.tags.ref || '', railway: e.tags.railway, points: pts });
  }
  return { source: 'api.openstreetmap.org/api/0.6/map.json', query: { name: o.name, bbox: b }, ways };
}
async function fromNominatim(o, rails) {
  const u = 'https://nominatim.openstreetmap.org/search?format=json&limit=' + o.limit + '&q=' + encodeURIComponent(o.nominatim);
  const list = await getJson(u);
  const ids = []; for (const x of list || []) if (x.osm_type === 'way' && rails.includes(x.type)) ids.push(Number(x.osm_id));
  const uniq = [...new Set(ids)]; const ways = [];
  for (const id of uniq) {
    try { const j = await getJson('https://api.openstreetmap.org/api/0.6/way/' + id + '/full.json'); const way = (j.elements || []).find(e => e.type === 'way'); if (!way || !keep(way.tags, '', rails)) continue; const nm = new Map(); for (const e of j.elements || []) if (e.type === 'node') nm.set(e.id, [e.lon, e.lat]); const pts = (way.nodes || []).map(n => nm.get(n)).filter(Boolean); if (pts.length >= 2) ways.push({ id, name: way.tags.name || '', ref: way.tags.ref || '', railway: way.tags.railway, points: pts }); } catch (e) {}
  }
  return { source: 'nominatim + api.openstreetmap.org/api/0.6/way/{id}/full.json', query: { nominatim: o.nominatim }, ways };
}
async function main() {
  let o; try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const rails = o.railways.split(',').map(s => s.trim()).filter(Boolean);
  if (!rails.length) { console.error('--railways 不能为空'); process.exit(2); }
  let out; try { out = o.nominatim ? await fromNominatim(o, rails) : (o.bbox ? await fromBbox(o, rails) : (() => { throw new Error('需要 --bbox 或 --nominatim'); })()); }
  catch (e) { console.error('fetch 失败: ' + e.message); process.exit(1); }
  const txt = JSON.stringify(out, null, 1); if (o.out) { await fs.writeFile(o.out, txt, 'utf8'); console.error('已写入 ' + o.out + '：' + out.ways.length + ' 条 way，' + out.ways.reduce((a, w) => a + w.points.length, 0) + ' 点'); } else console.log(txt);
}
main();
