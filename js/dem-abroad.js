// Survey heights abroad, for the countries round the Alps that publish them openly. Each source gives a 1 km square of
// the course's UTM grid at 2 m (500 x 500), like the German and Swiss surveys; -9999 where it has nothing.
//   France: IGN RGE ALTI (1 m, lidar), from the Géoplateforme's raster map service straight in UTM, as raw floats.
//   South Tyrol: the province's DTM 2.5 m (lidar), from its coverage service in ETRS89 / UTM 32.
//   Austria: BEV ALS-DGM (1 m, lidar), from the federal office's cloud GeoTIFFs (2 m overview), read piece by piece.
// Squares are saved in the browser like the others, under their own key.
import { get } from './net.js';
import { utmToLl, llToUtm, readGeoTiff, lzw } from './geo.js';
import * as store from './store.js';

const W = 500, NODATA = -9999;

// boxes, roughly: a square outside one comes back empty without asking
const inFR = (lat, lon) => lat > 41.3 && lat < 51.2 && lon > -5.3 && lon < 9.7;
const inBZ = (lat, lon) => lat > 46.2 && lat < 47.1 && lon > 10.37 && lon < 12.5;
const inAT = (lat, lon) => lat > 46.35 && lat < 49.03 && lon > 9.5 && lon < 17.2;

/* ---------- France: IGN ---------- */
async function fromIGN(zone, i, j) {
  if (zone < 30 || zone > 32) return null;
  const url = `https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES&STYLES=` +
    `&CRS=EPSG:326${zone}&BBOX=${i * 1000},${j * 1000},${i * 1000 + 1000},${j * 1000 + 1000}&WIDTH=${W}&HEIGHT=${W}&FORMAT=image/x-bil;bits=32`;
  const buf = await (await get(url)).arrayBuffer();
  if (buf.byteLength !== W * W * 4) return null;
  const v = new Float32Array(buf), out = new Float32Array(W * W);
  let n = 0;
  for (let k = 0; k < v.length; k++) { const h = v[k]; if (h > -500 && h < 5000) { out[k] = h; n++; } else out[k] = NODATA; }
  return n ? out : null;
}

/* ---------- South Tyrol: the province's DTM 2.5 m ---------- */
const BZ_OE = 604998.75, BZ_ON = 5119998.75, BZ_RES = 2.5;
async function fromBZ(zone, i, j) {
  // the square's corners in UTM 32 (the province's grid), a little wider, on the grid's own cells
  const pts = [[0, 0], [1000, 0], [0, 1000], [1000, 1000]].map(([dx, dy]) => zone === 32 ? [i * 1000 + dx, j * 1000 + dy] : llToUtm(...utmToLl(i * 1000 + dx, j * 1000 + dy, zone), 32));
  const snap = (v, o) => o + Math.floor((v - o) / BZ_RES) * BZ_RES;
  const e0 = snap(Math.min(...pts.map(p => p[0])) - 10, BZ_OE), e1 = snap(Math.max(...pts.map(p => p[0])) + 12.5, BZ_OE);
  const n0 = snap(Math.min(...pts.map(p => p[1])) - 10, BZ_ON), n1 = snap(Math.max(...pts.map(p => p[1])) + 12.5, BZ_ON);
  const url = `https://geoservices9.civis.bz.it/geoserver/ows?service=WCS&version=2.0.1&request=GetCoverage&coverageId=p_bz-Elevation__DigitalTerrainModel-2.5m` +
    `&subset=E(${e0},${e1})&subset=N(${n0},${n1})&format=image/tiff`;
  const r = await get(url);
  if (!/tiff/.test(r.headers.get('content-type') || '')) return null;
  const t = readGeoTiff(new Uint8Array(await r.arrayBuffer()));
  return resample(zone, i, j, 32, (E, N) => sample(t, E, N));
}

/* ---------- Austria: BEV ALS-DGM, cloud GeoTIFFs in ETRS89-LAEA (EPSG:3035), 50 km a file ---------- */
const BEV = 'https://data.bev.gv.at/download/ALS/DTM/20220915/ALS_DTM_CRS3035RES50000mN{N}E{E}.tif';
export function toLaea(lat, lon) {                 // ETRS89 / LAEA Europe: 52° N, 10° E, false easting 4321000, northing 3210000
  const a = 6378137, e2 = 0.00669438002290, e = Math.sqrt(e2), rad = Math.PI / 180;
  const q = f => { const s = Math.sin(f); return (1 - e2) * (s / (1 - e2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e)); };
  const qp = q(Math.PI / 2), f0 = 52 * rad, b0 = Math.asin(q(f0) / qp), Rq = a * Math.sqrt(qp / 2);
  const D = a * Math.cos(f0) / Math.sqrt(1 - e2 * Math.sin(f0) ** 2) / (Rq * Math.cos(b0));
  const b = Math.asin(q(lat * rad) / qp), dl = (lon - 10) * rad;
  const B = Rq * Math.sqrt(2 / (1 + Math.sin(b0) * Math.sin(b) + Math.cos(b0) * Math.cos(b) * Math.cos(dl)));
  return [4321000 + B * D * Math.cos(b) * Math.sin(dl), 3210000 + B / D * (Math.cos(b0) * Math.sin(b) - Math.sin(b0) * Math.cos(b) * Math.cos(dl))];
}
const bevFiles = new Map();
async function range(url, a, n) {
  const r = await get(url, { headers: { Range: `bytes=${a}-${a + n - 1}` } });
  return new Uint8Array(await r.arrayBuffer());
}
// one file's directory: the 2 m overview (the second image), its tiles' places and its corner
function bevFile(E50, N50) {
  const url = BEV.replace('{N}', N50).replace('{E}', E50);
  if (bevFiles.has(url)) return bevFiles.get(url);
  const job = (async () => {
    const big = (b, o) => Number(new DataView(b.buffer, b.byteOffset).getBigUint64(o, true));
    const head = await range(url, 0, 16);
    if (head[0] !== 0x49 || head[2] !== 43) throw new Error('not a BigTIFF');
    const readIfd = async off => {
      const n = big(await range(url, off, 8), 0), d = await range(url, off + 8, n * 20 + 8), dv = new DataView(d.buffer), tags = {};
      for (let k = 0; k < n; k++) {
        const o = k * 20, tag = dv.getUint16(o, true), typ = dv.getUint16(o + 2, true), cnt = big(d, o + 4), sz = { 3: 2, 4: 4, 12: 8, 16: 8 }[typ] || 1;
        tags[tag] = { typ, cnt, inl: cnt * sz <= 8, at: o + 12, d, off: cnt * sz > 8 ? big(d, o + 12) : 0 };
      }
      return { tags, next: big(d, n * 20) };
    };
    const val = t => t.typ === 3 ? new DataView(t.d.buffer).getUint16(t.at, true) : t.typ === 4 ? new DataView(t.d.buffer).getUint32(t.at, true) : big(t.d, t.at);
    const full = await readIfd(big(head, 8)), ov = await readIfd(full.next);
    const geo = new DataView((await range(url, full.tags[33922].off, 48)).buffer), x0 = geo.getFloat64(24, true), y0 = geo.getFloat64(32, true);
    const fw = val(full.tags[256]), ow = val(ov.tags[256]), oh = val(ov.tags[257]);
    const tw = val(ov.tags[322]), th = val(ov.tags[323]), nt = ov.tags[324].cnt;
    const offs = await range(url, ov.tags[324].off, nt * 8), cnts = await range(url, ov.tags[325].off, nt * (ov.tags[325].typ === 16 ? 8 : 4));
    const res = fw / ow;                           // about 2 m (50001 / 25001)
    return { url, x0, y0, res, ow, oh, tw, th, across: Math.ceil(ow / tw), offs, cnts, c8: ov.tags[325].typ === 16, cache: new Map() };
  })();
  job.catch(() => bevFiles.delete(url));
  bevFiles.set(url, job); return job;
}
async function bevTile(f, tx, ty) {
  const k = ty * f.across + tx;
  if (f.cache.has(k)) return f.cache.get(k);
  const job = (async () => {
    const dv = new DataView(f.offs.buffer), cv = new DataView(f.cnts.buffer);
    const off = Number(dv.getBigUint64(k * 8, true)), n = f.c8 ? Number(cv.getBigUint64(k * 8, true)) : cv.getUint32(k * 4, true);
    if (!n) return null;
    const raw = await range(f.url, off, n), dec = lzw(raw, f.tw * f.th * 4);
    return new Float32Array(dec.buffer, dec.byteOffset, f.tw * f.th);
  })();
  f.cache.set(k, job); return job;
}
async function fromBEV(zone, i, j) {
  // which 2 m cells of which files the square needs: its outline in LAEA, a little wider
  const corners = [[0, 0], [1000, 0], [0, 1000], [1000, 1000]].map(([dx, dy]) => toLaea(...utmToLl(i * 1000 + dx, j * 1000 + dy, zone)));
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  const minX = Math.min(...xs) - 6, maxX = Math.max(...xs) + 6, minY = Math.min(...ys) - 6, maxY = Math.max(...ys) + 6;
  const files = new Map();
  for (let E = Math.floor(minX / 50000) * 50000; E <= maxX; E += 50000)
    for (let N = Math.floor(minY / 50000) * 50000; N <= maxY; N += 50000) {
      const f = await bevFile(E, N).catch(() => null);
      if (f) files.set(E + '_' + N, f);
    }
  if (!files.size) return null;
  const tiles = new Map();
  for (const f of files.values()) {
    const tx0 = Math.max(0, Math.floor((minX - f.x0) / f.res / f.tw)), tx1 = Math.min(f.across - 1, Math.floor((maxX - f.x0) / f.res / f.tw));
    const ty0 = Math.max(0, Math.floor((f.y0 - maxY) / f.res / f.th)), ty1 = Math.min(Math.ceil(f.oh / f.th) - 1, Math.floor((f.y0 - minY) / f.res / f.th));
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push(bevTile(f, tx, ty).then(t => tiles.set(f.url + '#' + tx + '_' + ty, t)));
    for (let k = 0; k < jobs.length; k += 6) await Promise.all(jobs.slice(k, k + 6));
  }
  const cell = (x, y) => {                          // the height of one 2 m cell of the overview, by its LAEA position
    for (const f of files.values()) {
      const px = Math.floor((x - f.x0) / f.res), py = Math.floor((f.y0 - y) / f.res);
      if (px < 0 || py < 0 || px >= f.ow || py >= f.oh) continue;
      const t = tiles.get(f.url + '#' + Math.floor(px / f.tw) + '_' + Math.floor(py / f.th));
      if (!t) return NODATA;
      const v = t[(py % f.th) * f.tw + (px % f.tw)];
      return v > -500 ? v : NODATA;
    }
    return NODATA;
  };
  return resample(zone, i, j, 0, (E, N) => { const [x, y] = toLaea(...utmToLl(E, N, zone)); return cell(x, y); });
}

/* ---------- shared ---------- */
function sample(t, E, N) {                          // bilinear in a parsed GeoTIFF
  const x = (E - t.west) / t.res - 0.5, y = (t.north - N) / t.res - 0.5, x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= t.w || y0 + 1 >= t.h) return NODATA;
  const u = x - x0, v = y - y0, d = t.data, a = d[y0 * t.w + x0], b = d[y0 * t.w + x0 + 1], c = d[(y0 + 1) * t.w + x0], e = d[(y0 + 1) * t.w + x0 + 1];
  if (!(a > -500 && b > -500 && c > -500 && e > -500)) return NODATA;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v;
}
// the square's 2 m cells, each looked up in the source's own grid (srcZone: its UTM zone, or 0 when the lookup converts itself)
function resample(zone, i, j, srcZone, at) {
  const out = new Float32Array(W * W).fill(NODATA); let n = 0;
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    let E = i * 1000 + (x + 0.5) * 2, N = j * 1000 + 1000 - (y + 0.5) * 2;
    if (srcZone && srcZone !== zone) [E, N] = llToUtm(...utmToLl(E, N, zone), srcZone);
    const h = at(E, N); if (h > -500) { out[y * W + x] = h; n++; }
  }
  return n ? out : null;
}

// One square of the course's grid from whichever of these surveys cover it; empty if none does
export async function fetchAbroadTile(zone, i, j, log) {
  const key = `x_${zone}_${i}_${j}`, have = await store.getTile(key).catch(() => null);
  if (have) return have;
  const [lat, lon] = utmToLl(i * 1000 + 500, j * 1000 + 500, zone);
  const srcs = [];
  if (inBZ(lat, lon)) srcs.push(['DTM 2.5 m © Autonome Provinz Bozen – Südtirol', fromBZ]);
  if (inAT(lat, lon)) srcs.push(['ALS-DGM © BEV (CC BY 4.0)', fromBEV]);
  if (inFR(lat, lon)) srcs.push(['RGE ALTI® © IGN (Licence Ouverte)', fromIGN]);
  let data = null; const credits = [];
  for (const [credit, fn] of srcs) {
    let d = null;
    try { d = await fn(zone, i, j); } catch (err) { log(`  ${credit.split(' ')[0]}: ${err.message}`); continue; }
    if (!d) continue;
    credits.push(credit);
    if (!data) data = d; else for (let k = 0; k < data.length; k++) if (!(data[k] > -500) && d[k] > -500) data[k] = d[k];
    if (!data.some(v => !(v > -500))) break;        // complete: no need for the next source
  }
  const rec = data ? { key, empty: false, credit: credits.join('; '), w: W, h: W, data, west: i * 1000, north: j * 1000 + 1000, res: 2, fresh: true, quick: true }
                   : { key, empty: true, credit: '' };
  if (srcs.length) await store.putTile(rec).catch(() => {});          // (squares outside every box are not worth saving)
  return rec;
}
export const abroadCovers = (lat, lon) => inFR(lat, lon) || inBZ(lat, lon) || inAT(lat, lon);
