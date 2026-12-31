// ===== RAW Editor main program =====
const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined) e.setAttribute(k, v); } for (const k of kids) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k)); return e; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const IS_TOUCH = matchMedia('(pointer:coarse)').matches;
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const LOW_MEM = IS_IOS || (navigator.deviceMemory && navigator.deviceMemory <= 4);
const app = $('#app');
function layout() { app.classList.toggle('desktop', innerWidth >= 900 && innerWidth > innerHeight); }
layout(); addEventListener('resize', () => { layout(); fitCanvas(); requestDraw(); });

// ---------- toast / status ----------
let toastT; function toast(msg, ms = 2400, opts = {}) { // design-system toast: icon for success / error, at most one action
  const t = $('#toast'); const err = opts.kind === 'err' || /^(無法|匯出失敗|讀取失敗)|失敗：/.test(msg), ok = !err && (opts.kind === 'ok' || /^已/.test(msg));
  t.className = err ? 'err' : ''; t.innerHTML = ''; if (err || ok) { const s = el('span', { class: err ? 'err' : 'ok' }); s.innerHTML = iconSVG(err ? 'close' : 'check', 16); t.append(s); }
  t.append(el('span', {}, msg)); if (opts.action) { t.append(el('button', { class: 'act', onclick: () => { t.classList.remove('on'); opts.action.fn(); } }, opts.action.label)); ms = Math.max(ms, 5000); }
  void t.offsetWidth; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }
function status(msg) { const s = $('#status'); if (!msg) { s.classList.remove('on'); return; } s.textContent = msg; s.classList.add('on'); }

// ---------- decoder worker ----------
function b64ToBuf(s) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }
const WASM = b64ToBuf(WASM_B64);
// compile LibRaw once; every decode worker instantiates the shared compiled module (no recompilation per file)
let WASM_MODULE = null; const wasmModuleP = WebAssembly.compile(WASM).then(m => (WASM_MODULE = m)).catch(() => null);
const workerURL = URL.createObjectURL(new Blob([$('#workersrc').textContent], { type: 'text/javascript' }));
class Decoder {
  constructor() { this.w = null; this.pending = new Map(); this.nid = 1; }
  async init() {
    if (this.w) return;
    this.w = new Worker(workerURL);
    this.w.onmessage = ({ data }) => { const p = this.pending.get(data.id); if (!p) return; if (data.progress !== undefined) { p.onProgress && p.onProgress(data.progress); return; } this.pending.delete(data.id); data.ok ? p.res(data) : p.rej(new Error(data.error)); };
    this.w.onerror = e => { for (const p of this.pending.values()) p.rej(new Error('Worker 錯誤：' + (e.message || e))); this.pending.clear(); };
    await wasmModuleP;
    let info;
    try { info = await this.call('init', { wasm: WASM_MODULE || WASM.slice(0) }, [], null, true); }
    catch (e) { if (!WASM_MODULE) throw e; info = await this.call('init', { wasm: WASM.slice(0) }, [], null, true); } // fallback if modules can't be posted

    this.version = info.version; this.cameras = info.cameras;
  }
  call(cmd, payload, transfer, onProgress) {
    const id = this.nid++;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej, onProgress }); this.w.postMessage({ id, cmd, ...payload }, transfer); });
  }
  terminate() { if (this.w) { this.w.terminate(); this.w = null; } for (const p of this.pending.values()) p.rej(new Error('cancelled')); this.pending.clear(); }
}
let decoder = new Decoder();
async function decodeFile(file, opts, onProgress) {
  if (file._isImage === undefined) file._isImage = await isBrowserImage(file, RAW_EXT);
  if (file._emb) return decodeEmbedded(file, opts, onProgress);
  if (file._isImage) return decodeBrowserImage(file, opts, onProgress);
  // fresh worker per decode so the wasm heap is released afterwards (important on phones)
  const d = new Decoder(); let err;
  try {
    await d.init(); const buf = await file.arrayBuffer();
    return await d.call('decode', { buffer: buf, name: file.name, opts }, [buf], onProgress);
  } catch (e) { err = e; } finally { d.terminate(); }
  // The RAW data cannot be decoded (a camera newer than this LibRaw, a compression it lacks, not enough memory on a phone):
  // the JPEG the camera stored in the same file still opens. From here on the file is handled as a JPEG (file._isImage).
  let emb = null; try { emb = await embeddedJpeg(file); } catch (e) { console.warn('embedded JPEG', e); }
  if (!emb) throw err;
  console.warn('RAW decode failed, using the embedded JPEG', err);
  file._emb = emb; file._embWhy = friendlyError(err); file._isImage = true;
  return decodeEmbedded(file, opts, onProgress);
}
async function decodeEmbedded(file, opts, onProgress) {
  const jf = new File([file._emb.blob], file.name, { type: 'image/jpeg', lastModified: file.lastModified });
  const [r, m] = await Promise.all([decodeBrowserImage(jf, Object.assign({}, opts, { orient: file._emb.orient }), onProgress), readExifMeta(file)]);
  Object.assign(r.meta, m, { format: '相機 JPEG' }); r.fallback = true; return r;
}

function friendlyError(e) {
  const m = (e && e.message) || String(e);
  if (m.includes('JXL_DNG')) return '這張 ProRAW 用 JPEG-XL 壓縮，瀏覽器版 LibRaw 解不開。請到 iPhone「設定 > 相機 > 格式 > ProRAW 格式」改選「JPEG」後再拍。';
  if (/FBO\w* incomplete|GL_LOST/.test(m)) return '繪圖記憶體被系統回收或不足，請重新整理頁面再開一次（可先關掉其他分頁或 App）。';
  if (/Unsupported file format|not RAW file/i.test(m)) return '不是支援的 RAW 或圖片格式（' + m + '）';
  return m;
}

// ---------- state ----------
const images = []; let cur = -1;
const state = { zoom: 1, panX: 0, panY: 0, compare: 0, split: 0.5, cropMode: false, tab: 'light', hq: false, hist: true, scope: true, focusPt: true, clipboard: null, previewData: null, busy: false,
  maskSel: -1, showMask: false, tool: { size: 20, feather: 60, flow: 100, erase: false, spotSize: 25, spotFeather: 50, dustSens: 30, blemSens: 50, healMode: 'heal' }, cursor: null };
const TOOL_DEFAULTS = { size: 20, feather: 60, flow: 100, spotSize: 25, spotFeather: 50, dustSens: 30, blemSens: 50 };
const SPOT_DEFAULTS = { size: 25, feather: 50, opacity: 100, pupil: 50, darken: 50 };
// JPEG/HEIC/PNG were already sharpened and denoised in the camera, so they start without the RAW capture sharpening / colour NR.
const IMG_DEFAULTS = Object.assign(clone(DEFAULTS), { sharpen: 0, nrColor: 0 });
const defaultsFor = imOrFile => { const f = imOrFile && (imOrFile.file || imOrFile); return f && f._isImage ? IMG_DEFAULTS : DEFAULTS; };
let renderer; try { renderer = new Renderer($('#view')); } catch (e) { $('#drop').innerHTML = '<h1>無法啟動</h1><p>' + e.message + '</p>'; throw e; }
const curveEd = new CurveEditor(document.createElement('canvas'), () => { onCurveChange(); });
// The browser can take the WebGL context away (iOS does under memory pressure, or while the page waits behind the file picker);
// every GPU object dies with it. preventDefault asks for it back; then the renderer is rebuilt and the current photo re-uploaded.
let glLost = false, glWaiters = [], glLostT = 0;
const glDown = () => glLost || renderer.lost;
function glReady(ms = 10000) { // -> Promise<boolean>: the context is usable (waits for a pending restore)
  if (!glDown()) return Promise.resolve(true);
  return new Promise(res => { const w = ok => { clearTimeout(t); glWaiters = glWaiters.filter(x => x !== w); res(ok); }; const t = setTimeout(() => w(false), ms); glWaiters.push(w); });
}
$('#view').addEventListener('webglcontextlost', e => {
  e.preventDefault(); glLost = true; console.warn('WebGL context lost');
  clearTimeout(glLostT); glLostT = setTimeout(() => { if (glLost && !document.hidden) toast('繪圖資源被系統回收，尚未恢復。請重新整理頁面。', 8000); }, 10000);
});
$('#view').addEventListener('webglcontextrestored', () => {
  clearTimeout(glLostT);
  try { renderer = new Renderer($('#view')); } catch (e) { console.error(e); toast('繪圖資源無法恢復，請重新整理頁面。', 8000); return; }
  glLost = false; console.warn('WebGL context restored');
  BR.imId = null; // brush masks are uploaded again on the next render
  if (filmLUTState) { filmLUTState = null; loadFilmLUTs(); }
  const loading = glWaiters.length > 0; glWaiters.slice().forEach(w => w(true));
  const im = CUR(), pd = state.previewData; if (loading || !im) return; // a photo that is being opened uploads itself
  if (!pd || pd.imId !== im.id || !im.fullW) { selectImage(cur); return; }
  try {
    renderer.setSource(pd.data, pd.w, pd.h, pd.scale, im.fullW, im.fullH); refreshSpotSource(im, true);
    renderer.setCamLUT(activeLut(im), CAM_LUT_N); renderer.setCurveLUT(curveLUTFor(im.params)); requestRender(false);
  } catch (e) { console.error(e); selectImage(cur); }
});
const CUR = () => images[cur];
const imgKey = f => f.name + '|' + f.size + '|' + f.lastModified;
// ---------- storage ----------
// What belongs to a photo (edits, snapshots, fitted looks, reference LUTs) lives in IndexedDB: localStorage holds about 5 MB and
// one AI mask is tens of KB. Reads stay synchronous through a copy in memory, filled once at start; small preferences stay in
// localStorage. Without IndexedDB (some private modes) everything falls back to localStorage as before.
const KV_BIG = /^rawedit:(edit|snap|look|clook3|reflut):/;
const KV = {
  m: new Map(), db: null, warned: false,
  async init() {
    try {
      this.db = await new Promise((res, rej) => { const r = indexedDB.open('rawedit', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked')); });
      await new Promise((res, rej) => { const tx = this.db.transaction('kv'), c = tx.objectStore('kv').openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { this.m.set(cur.key, cur.value); cur.continue(); } }; tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
    } catch (e) { console.warn('IndexedDB unavailable, keeping edits in localStorage', e); this.db = null; }
    try { // what earlier versions kept in localStorage moves over once (kept there until the write has succeeded)
      const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (KV_BIG.test(k)) ks.push(k); }
      if (!this.db) for (const k of ks) this.m.set(k, localStorage.getItem(k));
      else if (ks.length) {
        await new Promise((res, rej) => { const tx = this.db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'); for (const k of ks) if (!this.m.has(k)) { const v = localStorage.getItem(k); this.m.set(k, v); st.put(v, k); } tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
        for (const k of ks) localStorage.removeItem(k);
      }
    } catch (e) { console.warn('storage migration', e); }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { }); } catch { } // ask the browser not to evict it
  },
  get(k) { return this.m.has(k) ? this.m.get(k) : null; },
  set(k, v) { this.m.set(k, v); if (!this.db) { localStorage.setItem(k, v); return; } this.tx(st => st.put(v, k)); }, // localStorage throws when full, as before
  del(k) { this.m.delete(k); if (!this.db) { localStorage.removeItem(k); return; } this.tx(st => st.delete(k)); },
  tx(fn) { try { const tx = this.db.transaction('kv', 'readwrite'); fn(tx.objectStore('kv')); tx.onerror = tx.onabort = () => this.fail(tx.error); } catch (e) { this.fail(e); } },
  fail(e) { console.error('storage', e); if (this.warned) return; this.warned = true; toast('瀏覽器的儲存空間不足或無法寫入，這次的調整沒有存起來。請到「更多 → 備份全部」存成檔案。', 9000, { kind: 'err' }); },
};
await KV.init();
// ---------- library: the photos opened before stay in this browser ----------
// A database of its own: 'file' holds each original as it was opened, 'prev' a small JPEG of the edited result (what is left to
// look at when the original is gone, and what a backup carries), 'meta' one record per photo, also kept in memory.
const LIB = {
  db: null, m: new Map(), on: true, full: false, q: Promise.resolve(),
  async init() {
    try { this.on = localStorage.getItem('rawedit:keep') !== '0'; } catch { }
    try {
      this.db = await new Promise((res, rej) => { const r = indexedDB.open('rawedit-lib', 1); r.onupgradeneeded = () => { for (const n of ['meta', 'file', 'prev']) r.result.createObjectStore(n); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked')); });
      await new Promise((res, rej) => { const tx = this.db.transaction('meta'), c = tx.objectStore('meta').openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { this.m.set(cur.key, cur.value); cur.continue(); } }; tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
    } catch (e) { console.warn('photo library unavailable', e); this.db = null; }
  },
  tx(stores, mode, fn) { return new Promise((res, rej) => { let out; try { const t = this.db.transaction(stores, mode); out = fn(...stores.map(n => t.objectStore(n))); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = t.onabort = () => rej(t.error || new Error('aborted')); } catch (e) { rej(e); } }); },
  get(store, k) { return this.tx([store], 'readonly', st => st.get(k)); },
  // the original of a photo just opened, one at a time (each is tens of MB)
  // the original of a photo just opened, one at a time (each is tens of MB). Writes of one record go through one queue, each
  // reading the record as it is when its turn comes; a photo the user removed (gone) is not written again behind their back
  gone: new Set(),
  keep(im) { if (!this.db || !this.on || this.full || im.file._lib || im.file._preview) return; this.q = this.q.then(() => this.keep1(im)).catch(() => { }); },
  async keep1(im) {
    const f = im.file, k = im.key, old = this.m.get(k); if (!this.on || this.full || this.gone.has(k) || (old && old.hasFile)) return;
    const meta = Object.assign({ t: Date.now() }, old, { name: f.name, size: f.size, lastModified: f.lastModified, type: f.type, hasFile: true });
    try { await this.tx(['meta', 'file'], 'readwrite', (m, fl) => { fl.put(f, k); m.put(meta, k); }); this.m.set(k, meta); libInfo(); }
    catch (e) {
      console.warn('keep', f.name, e); if (!e || e.name !== 'QuotaExceededError') return; // a file that cannot be read (moved, a cloud placeholder): only this one is skipped
      this.full = true; toast('儲存空間不足，新開的照片沒辦法留在 App 裡。可以到「更多」清除已存的原檔。', 8000, { kind: 'err' });
    }
  },
  putPrev(k, blob, thumb, base) { if (!this.db) return Promise.resolve(); return this.q = this.q.then(() => this.putPrev1(k, blob, thumb, base)).catch(() => { }); },
  async putPrev1(k, blob, thumb, base) {
    if (this.gone.has(k)) return; const meta = Object.assign({ t: Date.now(), hasFile: false }, base, this.m.get(k), { hasPrev: true }); if (thumb) meta.thumb = thumb;
    try { await this.tx(['meta', 'prev'], 'readwrite', (m, pv) => { pv.put(blob, k); m.put(meta, k); }); this.m.set(k, meta); } catch (e) { console.warn('preview', e); }
  },
  async remove(k) { this.gone.add(k); this.m.delete(k); if (this.db) try { await this.tx(['meta', 'file', 'prev'], 'readwrite', (m, f, p) => { m.delete(k); f.delete(k); p.delete(k); }); } catch (e) { console.warn(e); } },
  // the originals go, the small previews (and the edits, which live elsewhere) stay
  async dropFiles() {
    const put = [], del = []; for (const [k, v] of this.m) { if (v.hasPrev) put.push([k, Object.assign({}, v, { hasFile: false })]); else del.push(k); }
    await this.tx(['meta', 'file'], 'readwrite', (m, f) => { f.clear(); for (const [k, v] of put) m.put(v, k); for (const k of del) m.delete(k); });
    for (const [k, v] of put) this.m.set(k, v); for (const k of del) this.m.delete(k); // memory follows only once the database has it
  },
  stats() { let n = 0, bytes = 0, pv = 0; for (const v of this.m.values()) { if (v.hasFile) { n++; bytes += v.size || 0; } else if (v.hasPrev) pv++; } return { n, bytes, pv }; },
};
await LIB.init();
const libPre = k => k.slice(0, k.lastIndexOf('|') + 1); // name|size| : the same file with another modification time
function libInfo() {
  const b = $('#libInfo'); if (!b) return; const { n, bytes, pv } = LIB.stats(), gb = bytes / 1073741824;
  b.textContent = !LIB.db ? '這個瀏覽器（或無痕模式）沒辦法把照片留在 App 裡。' : (n ? `App 裡留有 ${n} 張原檔，共 ${gb >= 1 ? gb.toFixed(1) + ' GB' : Math.round(bytes / 1048576) + ' MB'}。` : '目前沒有留在 App 裡的原檔。') + (pv ? `另有 ${pv} 張只剩預覽小圖。` : '');
}
const userPresets = JSON.parse(localStorage.getItem('rawedit:presets') || '[]');
try { state.hq = localStorage.getItem('rawedit:hq') === '1'; state.hist = localStorage.getItem('rawedit:hist') !== '0'; { const sc = localStorage.getItem('rawedit:scope'); state.scope = sc === null ? state.hist : sc !== '0'; } state.focusPt = localStorage.getItem('rawedit:focus') !== '0'; } catch { }

// ---------- geometry ----------
const M = (a, b, c, d, e, f) => [a, b, 0, c, d, 0, e, f, 1];
function mmul(A, B) { const o = new Array(9); for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = A[r] * B[c * 3] + A[3 + r] * B[c * 3 + 1] + A[6 + r] * B[c * 3 + 2]; return o; }
function mapPt(m, x, y) { const w = m[2] * x + m[5] * y + m[8]; return [(m[0] * x + m[3] * y + m[6]) / w, (m[1] * x + m[4] * y + m[7]) / w]; } // projective
// Returns {outW,outH,m, Wr,Hr, frame:mat (frame px -> full px)} for params.geo over a full image W×H
function geometry(geo, W, H, ignoreCrop = false) {
  const k = ((geo.rot % 4) + 4) % 4; const Wr = k % 2 ? H : W, Hr = k % 2 ? W : H;
  const Rinv = [M(1, 0, 0, 1, 0, 0), M(0, -1, 1, 0, 0, H), M(-1, 0, 0, -1, W, H), M(0, 1, -1, 0, W, 0)][k];
  let F = M(1, 0, 0, 1, 0, 0); if (geo.flipH) F = mmul(F, M(-1, 0, 0, 1, Wr, 0)); if (geo.flipV) F = mmul(F, M(1, 0, 0, -1, 0, Hr));
  const a = geo.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const s = Math.cos(Math.abs(a)) + (Math.max(Wr, Hr) / Math.min(Wr, Hr)) * Math.sin(Math.abs(a));
  const Cx = Wr / 2, Cy = Hr / 2;
  const rotS = t => M(ca * t, sa * t, -sa * t, ca * t, Cx - (ca * Cx - sa * Cy) * t, Cy - (sa * Cx + ca * Cy) * t); // straighten about the centre, scale t
  let S = rotS(1 / s);
  const P = perspPx(geo, Wr, Hr);
  if (P) { // perspective: zoom (Constrain Crop) so every frame-edge sample stays inside the image, found by bisection
    let t = 1 / s;
    if (geo.constrain !== false) {
      const inside = tt => { const A = mmul(P, rotS(tt)); for (let i = 0; i <= 48; i++) { const u = i / 48; for (const [x, y] of [[u * Wr, 0], [u * Wr, Hr], [0, u * Hr], [Wr, u * Hr]]) { const q = mapPt(A, x, y); if (!(q[0] >= -0.5 && q[1] >= -0.5 && q[0] <= Wr + 0.5 && q[1] <= Hr + 0.5)) return false; } } return true; };
      if (inside(1)) t = 1; else { let lo = 0.02, hi = 1; for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (inside(mid)) lo = mid; else hi = mid; } t = lo; }
    } else t = 1;
    S = mmul(P, rotS(t));
  }
  const frame = mmul(Rinv, mmul(F, S));
  const c = ignoreCrop ? { x: 0, y: 0, w: 1, h: 1 } : geo.crop;
  const outW = Math.max(8, Math.round(c.w * Wr)), outH = Math.max(8, Math.round(c.h * Hr));
  const m = mmul(frame, M(1, 0, 0, 1, c.x * Wr, c.y * Hr));
  return { outW, outH, m, Wr, Hr, frame };
}

// ---------- lens correction ----------
// darktable-style linear spline: clamp to end values outside the knot range
function spline(xs, ys, x) {
  if (x < xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x >= xs[i - 1] && x <= xs[i]) { const d = xs[i] - xs[i - 1]; return d > 0 ? ys[i - 1] + (x - xs[i - 1]) * (ys[i] - ys[i - 1]) / d : ys[i]; }
  return ys[ys.length - 1];
}
// Build the 32-knot table used by the shader. md = embedded metadata from the worker (or null), L = params.lens.
// Distortion/CA splines map a destination radius r (half-diagonal = 1) to the source/dest ratio, as in darktable (embedded metadata v2).
// jl = the distortion measured against the camera's JPEG (fitLensFromJpeg), used when the profile has none.
function buildLensTable(md, L, W, H, jl) {
  const fd = (L.dist ?? 100) / 100, fv = (L.vig ?? 100) / 100, useCA = L.ca !== false;
  let kd = null, cor = null, kv = null, vv = null, jk = null, jv = null;
  if (L.auto && L.jpeg !== false && jlOK(jl) && !lensHas(md).dist) {
    // measured: corrected radius = r (1 + k1 r^2 + k2 r^4) for a source radius r; the table wants source / corrected per corrected radius
    jk = []; jv = [];
    for (let i = 0; i < 24; i++) { const rd = i / 23 * 1.25; let rs = rd; for (let it = 0; it < 12; it++) { const r2 = rs * rs; rs = rd / (1 + (jl.k1 + jl.k2 * r2) * r2); } jk.push(rd); jv.push(rd > 0 ? 1 + fd * (rs / rd - 1) : 1); }
  }
  if (L.auto && md) {
    if (md.type === 'sony') {
      const nc = md.dist.length; kd = []; cor = [[], [], []]; kv = []; vv = [];
      for (let i = 0; i < nc; i++) {
        const k = (i + 0.5) / (nc - 1); kd.push(k); kv.push(k);
        const d = fd * md.dist[i] * Math.pow(2, -14) + 1;
        cor[0].push(d * (useCA ? md.caR[i] * Math.pow(2, -21) + 1 : 1)); cor[1].push(d); cor[2].push(d * (useCA ? md.caB[i] * Math.pow(2, -21) + 1 : 1));
        vv.push(Math.pow(2, 0.5 - Math.pow(2, fv * md.vig[i] * Math.pow(2, -13) - 1)));
      }
    } else if (md.type === 'fuji') {
      const kin = [], cin = [], rin_ = [], bin = []; kv = []; vv = [];
      if (md.knots[0] > 0) { kin.push(0); cin.push(1); rin_.push(0); bin.push(0); kv.push(0); vv.push(1); }
      md.knots.forEach((k, i) => { const kk = md.cropf * k; kin.push(kk); cin.push(fd * md.dist[i] / 100 + 1); rin_.push(useCA ? md.caR[i] : 0); bin.push(useCA ? md.caB[i] : 0); kv.push(kk); vv.push(1 - fv * (1 - md.vig[i] / 100)); });
      kd = []; cor = [[], [], []];
      for (let i = 0; i < 16; i++) { const rin = i / 15, m = spline(kin, cin, rin); kd.push(rin / m); cor[1].push(m); cor[0].push(m * (spline(kin, rin_, rin) + 1)); cor[2].push(m * (spline(kin, bin, rin) + 1)); }
    } else if (md.type === 'lensfun') {
      // lensfun ptlens: source radius = u (a u^3 + b u^2 + c u + d), u in Hugin units (1 = half the calibration sensor's short
      // side), kept centre-preserving (/ d); TCA poly3 on the distorted radius; vignetting pa (1 = calibration sensor corner)
      const [a, b, c] = md.dist || [0, 0, 0], d = 1 - a - b - c, T = useCA && md.tca, V = md.vig;
      kd = []; cor = [[], [], []]; kv = []; vv = [];
      for (let i = 0; i < 16; i++) {
        const r = i / 15, u = r * md.uD, m = 1 + fd * ((((a * u + b) * u + c) * u + d) / d - 1), ud = u * m; kd.push(r); kv.push(r);
        cor[0].push(m * (T ? (T[4] * ud + T[2]) * ud + T[0] : 1)); cor[1].push(m); cor[2].push(m * (T ? (T[5] * ud + T[3]) * ud + T[1] : 1));
        const x2 = (r * md.uV) ** 2; vv.push(V ? 1 - fv * (1 - (1 + x2 * (V[0] + x2 * (V[1] + x2 * V[2])))) : 1);
      }
    } else if (md.type === 'dng') {
      kd = []; cor = [[], [], []]; kv = []; vv = [];
      for (let i = 0; i < 16; i++) {
        const r = i / 15, r2 = r * r, r4 = r2 * r2, r6 = r4 * r2; kd.push(r); kv.push(r);
        for (let c = 0; c < 3; c++) { const w = md.warp ? md.warp[md.warp.length === 3 && useCA ? c : (md.warp.length === 3 ? 1 : 0)] : null; cor[c].push(w ? fd * (w[0] + w[1] * r2 + w[2] * r4 + w[3] * r6 - 1) + 1 : 1); }
        if (md.vig) { const v = md.vig; const dv = v[0] * r2 + v[1] * r4 + v[2] * r6 + v[3] * r4 * r4 + v[4] * r4 * r6; vv.push(1 / (1 + fv * dv)); } else vv.push(1);
      }
    }
  }
  const k = (L.manDist || 0) / 100 * 0.12, mv = (L.manVig || 0) / 100;
  const caR = 1 + (L.caR || 0) / 100 * 0.003, caB = 1 + (L.caB || 0) / 100 * 0.003;
  const f = (c, r) => (kd ? spline(kd, cor[c], r) : 1) * (jk ? spline(jk, jv, r) : 1) * (1 - k * r * r) * (c === 0 ? caR : c === 2 ? caB : 1);
  const on = !!(kd || kv || jk || k || mv || L.caR || L.caB);
  // autoscale so no empty corners appear (max ratio between the short-edge midpoint and the corner)
  const hw = W / 2, hh = H / 2, srr = Math.min(hw, hh) / Math.hypot(hw, hh);
  let s = 0; for (let i = 0; i < 200; i++) { const x = srr + (1 - srr) * i / 199; for (let c = 0; c < 3; c++) s = Math.max(s, f(c, x)); }
  if (!(s > 0.5 && s < 2)) s = 1;
  const vgain = rs => { let g = 1; if (kv) g /= Math.max(1e-4, spline(kv, vv, rs)); if (mv) g *= Math.pow(2, mv * rs * rs * (0.6 + 0.4 * rs * rs)); return g; };
  const T = new Float32Array(128);
  for (let i = 0; i < 32; i++) { const rho = i / 31 * 1.3, r = rho / s, g = f(1, r); T[i * 4] = g / s; T[i * 4 + 1] = vgain(rho); T[i * 4 + 2] = f(0, r) / g; T[i * 4 + 3] = f(2, r) / g; }
  return { on, table: T, scale: s };
}
function lensFor(im, L) {
  const W = im.fullW || 1, H = im.fullH || 1; const key = JSON.stringify(L) + W + 'x' + H + (im.lensMD ? im.lensMD.type : '-') + (jlOK(im.lensJ) ? im.lensJ.k1 + ',' + im.lensJ.k2 : '');
  if (im._lensKey !== key) { im._lensKey = key; im._lens = buildLensTable(im.lensMD, L, W, H, im.lensJ); }
  return im._lens;
}
// which corrections a profile really holds: lensfun has lenses without vignetting or lateral colour data, a DNG may carry one warp
// for all channels or no gain map
function lensHas(md) {
  if (!md) return { dist: false, ca: false, vig: false };
  if (md.type === 'lensfun') return { dist: !!md.dist, ca: !!md.tca, vig: !!md.vig };
  if (md.type === 'dng') return { dist: !!md.warp, ca: !!md.warp && md.warp.length === 3, vig: !!md.vig };
  return { dist: true, ca: true, vig: true };
}

// ---------- lens distortion measured against the camera's own JPEG ----------
// The JPEG a camera stores in the RAW file has its distortion correction applied; the sensor data has not. Where no profile
// gives the distortion (no embedded one, the lens is missing from lensfun or listed there without it), it is measured: our
// rendering without lens correction against that JPEG, block by block, from coarse to fine. The JPEG position q of a point p of
// our frame (both about the centre, half-diagonal = 1) is modelled as q = p (a + b r^2 + c r^4) + t, with a separate a per axis
// (the JPEG is a slightly different crop of the sensor); k1 = b / a and k2 = c / a are what the lens table then applies, so the
// result follows what the camera did, also when its auto distortion control was off (then nothing is found, as in the JPEG).
// Kept per photo (rawedit:jlens1:), since it changes with the focal length and the focus distance.
const JL_KEY = 'rawedit:jlens1:';
const jlOK = j => !!j && j.k1 !== undefined;
const wantsLensJ = im => !!im && !im.file._isImage && !!im.thumbBlobUrl && im.lensMD !== undefined && !lensHas(im.lensMD).dist;
const jlOn = im => !!im && jlOK(im.lensJ) && wantsLensJ(im) && im.params.lens.auto && im.params.lens.jpeg !== false;
// largest displacement over the frame, as a share of the radius: + barrel (the correction pushes the corners out), - pincushion
function jlAmount(j) { let m = 0; for (let i = 1; i <= 20; i++) { const r2 = (i / 20) ** 2, d = (j.k1 + j.k2 * r2) * r2 * (i / 20); if (Math.abs(d) > Math.abs(m)) m = d; } return m; }
const jlText = j => { const a = jlAmount(j); return (a > 0 ? '桶狀 ' : '枕狀 ') + (Math.abs(a) * 100).toFixed(1) + '%'; };
function lumPlane(px, n) { const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]; return L; }
function halfPlane(L, w, h) {
  const W = w >> 1, H = h >> 1, o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 2 * y * w + 2 * x; o[y * W + x] = (L[i] + L[i + 1] + L[i + w] + L[i + w + 1]) / 4; }
  return { L: o, w: W, h: H };
}
// the JPEG plane resampled into our frame by T = { ax, ay, b, c, tx, ty }
function jlWarp(J, w, h, T) {
  const o = new Float32Array(w * h), hd = Math.hypot(w, h) / 2, cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    const Y = (y + 0.5 - cy) / hd;
    for (let x = 0; x < w; x++) {
      const X = (x + 0.5 - cx) / hd, r2 = X * X + Y * Y, g = (T.b + T.c * r2) * r2;
      const u = Math.min(w - 1.001, Math.max(0, (X * (T.ax + g) + T.tx) * hd + cx - 0.5)), v = Math.min(h - 1.001, Math.max(0, (Y * (T.ay + g) + T.ty) * hd + cy - 0.5));
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = y0 * w + x0;
      o[y * w + x] = (J[i] * (1 - fx) + J[i + 1] * fx) * (1 - fy) + (J[i + w] * (1 - fx) + J[i + w + 1] * fx) * fy;
    }
  }
  return o;
}
// Where each textured block of A sits in Jw: the shift within +-R px with the highest normalised cross-correlation, refined
// below a pixel. n is the block's structure tensor over its largest eigenvalue: a block holding one straight edge fixes the
// shift only across that edge, and counts only that way in the fit.
function jlMatch(A, Jw, w, h, B, R, step) {
  const out = [], n = B * B, D = 2 * R + 1, C = new Float32Array(D * D);
  const sub = (m, c, p) => { const d = m - 2 * c + p; return d < -1e-6 ? clamp(0.5 * (m - p) / d, -0.5, 0.5) : 0; };
  for (let by = R + 1; by + B + R + 1 <= h; by += step) for (let bx = R + 1; bx + B + R + 1 <= w; bx += step) {
    let sa = 0, saa = 0, sxx = 0, sxy = 0, syy = 0;
    for (let y = 0; y < B; y++) { let i = (by + y) * w + bx; for (let x = 0; x < B; x++, i++) { const a = A[i], gx = A[i + 1] - A[i - 1], gy = A[i + w] - A[i - w]; sa += a; saa += a * a; sxx += gx * gx; sxy += gx * gy; syy += gy * gy; } }
    const va = saa - sa * sa / n; if ((sxx + syy) / n < 8 || va / n < 4) continue; // flat: sky, blur
    let best = -2, bi = 0;
    for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) {
      let sj = 0, sjj = 0, saj = 0;
      for (let y = 0; y < B; y++) { let i = (by + y) * w + bx, k = (by + y + v) * w + bx + u; for (let x = 0; x < B; x++, i++, k++) { const j = Jw[k]; sj += j; sjj += j * j; saj += A[i] * j; } }
      const vj = sjj - sj * sj / n, c = vj > 1e-3 ? (saj - sa * sj / n) / Math.sqrt(va * vj) : -1, ci = (v + R) * D + u + R; C[ci] = c; if (c > best) { best = c; bi = ci; }
    }
    const pu = bi % D, pv = (bi / D) | 0; if (best < 0.55 || pu === 0 || pv === 0 || pu === D - 1 || pv === D - 1) continue;
    const lm = (sxx + syy) / 2 + Math.hypot((sxx - syy) / 2, sxy);
    out.push({ x: bx + B / 2 - w / 2, y: by + B / 2 - h / 2, du: pu - R + sub(C[bi - 1], best, C[bi + 1]), dv: pv - R + sub(C[bi - D], best, C[bi + D]), c: best, n: [sxx / lm, sxy / lm, syy / lm] });
  }
  return out;
}
function invSmall(A) { // Gauss-Jordan; null when singular
  const n = A.length, M = A.map((r, i) => { const o = new Float64Array(2 * n); o.set(r); o[n + i] = 1; return o; });
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (!(Math.abs(M[p][c]) > 1e-14)) return null; [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c]; for (let k = 0; k < 2 * n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; if (f) for (let k = 0; k < 2 * n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map(r => Array.from(r.subarray(n)));
}
const JL_P = ['ax', 'ay', 'b', 'c', 'tx', 'ty'];
// Weighted least squares of the free parameters (indices into JL_P) from the matches M made under T0; blocks the model cannot
// explain (moving things, repeating patterns) are dropped and it is solved again. Residuals in px of this level.
function jlSolve(M, T0, hd, free) {
  const nf = free.length, T = Object.assign({}, T0);
  const pts = M.map(m => {
    const X = m.x / hd, Y = m.y / hd, Xm = (m.x + m.du) / hd, Ym = (m.y + m.dv) / hd, r2m = Xm * Xm + Ym * Ym, g = (T0.b + T0.c * r2m) * r2m;
    return { X, Y, r2: X * X + Y * Y, qx: Xm * (T0.ax + g) + T0.tx, qy: Ym * (T0.ay + g) + T0.ty, n: m.n, w: clamp((m.c - 0.5) / 0.3, 0.05, 1), e: 0 };
  });
  let used = 0, rms = 0, cov = null, sig2 = 0;
  for (let it = 0; it < 4; it++) {
    const N = Array.from({ length: nf }, () => new Float64Array(nf)), rhs = new Float64Array(nf); used = 0;
    for (const p of pts) {
      if (!p.w) continue; used++;
      const fx = [p.X, 0, p.X * p.r2, p.X * p.r2 * p.r2, 1, 0], fy = [0, p.Y, p.Y * p.r2, p.Y * p.r2 * p.r2, 0, 1]; let qx = p.qx, qy = p.qy;
      for (let k = 0; k < 6; k++) if (!free.includes(k)) { qx -= fx[k] * T0[JL_P[k]]; qy -= fy[k] * T0[JL_P[k]]; } // fixed ones keep their value
      const [a, b, d] = p.n;
      for (let i = 0; i < nf; i++) {
        const xi = fx[free[i]], yi = fy[free[i]], wx = p.w * (a * xi + b * yi), wy = p.w * (b * xi + d * yi);
        rhs[i] += wx * qx + wy * qy; for (let j = 0; j < nf; j++) N[i][j] += wx * fx[free[j]] + wy * fy[free[j]];
      }
    }
    if (used < nf + 6) return null;
    cov = invSmall(N); if (!cov) return null;
    free.forEach((k, i) => { let v = 0; for (let j = 0; j < nf; j++) v += cov[i][j] * rhs[j]; T[JL_P[k]] = v; });
    const res = []; let se = 0, sw = 0, m = 0;
    for (const p of pts) {
      const g = (T.b + T.c * p.r2) * p.r2, ex = (p.qx - p.X * (T.ax + g) - T.tx) * hd, ey = (p.qy - p.Y * (T.ay + g) - T.ty) * hd, [a, b, d] = p.n;
      p.e = Math.sqrt(Math.max(0, a * ex * ex + 2 * b * ex * ey + d * ey * ey)); if (p.w) { res.push(p.e); se += p.w * p.e * p.e; sw += p.w; m += a + d; }
    }
    rms = Math.sqrt(se / Math.max(sw, 1e-9)); sig2 = se / (hd * hd) / Math.max(1, m - nf);
    if (it === 3) break;
    res.sort((x, y) => x - y); const thr = Math.max(0.3, 2.5 * res[res.length >> 1]); let dropped = 0;
    for (const p of pts) if (p.w && p.e > thr) { p.w = 0; dropped++; }
    if (!dropped) break;
  }
  const ib = free.indexOf(2), ic = free.indexOf(3); let vd = 0; // variance of b + c: the displacement at the corner
  if (ib >= 0) vd += cov[ib][ib]; if (ic >= 0) vd += cov[ic][ic]; if (ib >= 0 && ic >= 0) vd += 2 * cov[ib][ic];
  return { T, rms, n: used, sd: Math.sqrt(Math.max(0, vd * sig2)), outer: pts.filter(p => p.w && p.r2 > 0.42).length };
}
// A, J: luminance planes of our rendering and of the JPEG, both w x h. Coarse levels find the crop (scale and shift), finer
// ones the radial terms. Returns the last fit of the finest level, or null when a level has too few usable blocks.
function jlEstimate(A, J, w, h) {
  const lv = [{ A, J, w, h }];
  while (lv[0].w > 180 && lv[0].h > 180) { const t = lv[0], a = halfPlane(t.A, t.w, t.h), j = halfPlane(t.J, t.w, t.h); lv.unshift({ A: a.L, J: j.L, w: a.w, h: a.h }); }
  let T = { ax: 1, ay: 1, b: 0, c: 0, tx: 0, ty: 0 }, last = null;
  for (let i = 0; i < lv.length; i++) {
    const L = lv[i], top = i === lv.length - 1, hd = Math.hypot(L.w, L.h) / 2, big = Math.max(L.w, L.h);
    const B = big >= 900 ? 32 : big >= 400 ? 24 : 16, free = big >= 400 ? [0, 1, 2, 3, 4, 5] : i ? [0, 1, 2, 4, 5] : [0, 1, 4, 5];
    for (let pass = 0; pass < (top ? 2 : 1); pass++) {
      const f = jlSolve(jlMatch(L.A, jlWarp(L.J, L.w, L.h, T), L.w, L.h, B, i ? (pass ? 2 : 3) : 6, big >= 400 ? B : B >> 1), T, hd, free);
      if (!f) return null; T = f.T; last = f;
    }
  }
  return last;
}
// Measure im against its embedded JPEG. src: a decoded source that is not on screen (batch export), as in fitCameraLook.
// Returns { k1, k2, rms, n, sd }, { none: why } when there is nothing to apply or it cannot be measured, null when abandoned.
async function fitLensFromJpeg(im, src, isStale = () => false) {
  let bm = null, r;
  const swap = !!src, FW = swap ? src.w * src.scale : im.fullW, FH = swap ? src.h * src.scale : im.fullH, imx = swap ? Object.assign({}, im, { fullW: FW, fullH: FH }) : im;
  const base = clone(defaultsFor(im)); base.lens = Object.assign({}, base.lens, { auto: false }); // nothing corrected: the measurement is the whole distortion
  const G = geometry(base.geo, FW, FH), top = Math.round(1024 * G.outW / Math.max(G.outW, G.outH));
  try {
    const blob = await (await fetch(im.thumbBlobUrl)).blob(), sp = jpegSpan(new Uint8Array(await blob.arrayBuffer()), 0);
    if (isStale()) return null;
    if (sp && Math.max(sp.w, sp.h) < 900) return { none: 'small' }; // a small preview cannot place a block to a fraction of a pixel of the photo
    const long = Math.max(top, Math.round(top * G.outH / G.outW));
    bm = await createImageBitmap(blob, { resizeWidth: sp && sp.w < sp.h ? Math.round(long * sp.w / sp.h) : long, resizeQuality: 'high' });
    if (isStale() || glDown()) return null;
    const swapAR = (bm.width > bm.height) !== (G.outW > G.outH), arJ = swapAR ? bm.height / bm.width : bm.width / bm.height;
    if (Math.abs(arJ / (G.outW / G.outH) - 1) > 0.04) return { none: 'aspect' }; // another aspect ratio: not the same framing
    const curve0 = renderer.curveLut;
    try {
      if (swap) { const sm = smallSource(src, 1024); renderer.setSource(sm.data, sm.w, sm.h, sm.scale, FW, FH); }
      renderer.setCurveLUT(curveLUTFor(base)); const U = uniformsFromParams(base, imx, {}); U.showMask = -1; U.clipWarn = 0;
      r = renderer.readSmall(U, G, top, 'jl');
    } finally {
      if (curve0) renderer.setCurveLUT(curve0); renderer._del(renderer.jl); renderer.jl = null;
      if (swap && state.previewData && CUR()) { const pd = state.previewData; renderer.setSource(pd.data, pd.w, pd.h, pd.scale, CUR().fullW, CUR().fullH); refreshSpotSource(CUR(), true); }
    }
    const w = r.w, h = r.h, A = lumPlane(r.px, w * h);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d', { willReadFrequently: true });
    const plane = rot => { g.setTransform(1, 0, 0, 1, 0, 0); g.translate(w / 2, h / 2); g.rotate(rot * Math.PI / 180); const sw = rot % 180 ? h : w, sh = rot % 180 ? w : h; g.drawImage(bm, -sw / 2, -sh / 2, sw, sh); return lumPlane(g.getImageData(0, 0, w, h).data, w * h); };
    // the JPEG may be stored unrotated: the turn whose coarse brightness follows ours
    const tiny = L => { let t = { L, w, h }; while (t.w > 96) t = halfPlane(t.L, t.w, t.h); return t.L; }, a0 = tiny(A);
    const corr = b => { let sa = 0, sb = 0; const n = a0.length; for (let i = 0; i < n; i++) { sa += a0[i]; sb += b[i]; } sa /= n; sb /= n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { const x = a0[i] - sa, y = b[i] - sb; c += x * y; va += x * x; vb += y * y; } return c / Math.sqrt(va * vb || 1e-12); };
    let J = null, bc = -2; for (const rot of swapAR ? [90, 270] : [0, 180]) { const p = plane(rot), c = corr(tiny(p)); if (c > bc) { bc = c; J = p; } }
    cv.width = cv.height = 0;
    await new Promise(res => setTimeout(res, 0)); if (isStale()) return null;
    const t0 = performance.now(), f = jlEstimate(A, J, w, h); fitLensFromJpeg.last = f ? { T: f.T, rms: +f.rms.toFixed(3), n: f.n, sd: +f.sd.toFixed(5), outer: f.outer, ms: Math.round(performance.now() - t0), w, h, corr: +bc.toFixed(3) } : { ms: Math.round(performance.now() - t0), corr: +bc.toFixed(3) };
    if (!f || f.n < 40 || f.outer < 8 || f.rms > 0.6 || f.sd > 0.0015) return { none: 'weak' };
    const a = (f.T.ax + f.T.ay) / 2, out = { k1: +(f.T.b / a).toFixed(5), k2: +(f.T.c / a).toFixed(5), rms: +f.rms.toFixed(2), n: f.n };
    return Math.abs(jlAmount(out)) < 0.001 ? { none: 'zero' } : out; // under 0.1 % of the radius: the JPEG is not corrected (or the lens needs none)
  } catch (e) { console.warn('lens from JPEG', e); return { none: 'weak', tmp: true }; } // an error, not a measurement: not stored (ensureLensJ)
  finally { if (bm) bm.close(); }
}
// im.lensJ: undefined until measured or read back from storage. One measurement at a time per photo.
function ensureLensJ(im, src, isStale) {
  if (im.lensJ !== undefined || !wantsLensJ(im)) return Promise.resolve();
  if (im._jlP) return im._jlP;
  let st = null; try { st = JSON.parse(KV.get(JL_KEY + im.key) || 'null'); } catch { }
  if (st) { im.lensJ = st; im._lensKey = null; return Promise.resolve(); }
  return im._jlP = (async () => {
    try { const v = await fitLensFromJpeg(im, src, isStale); if (!v) return; im.lensJ = v; im._lensKey = null; if (!v.tmp) try { KV.set(JL_KEY + im.key, JSON.stringify(v)); } catch { } }
    finally { im._jlP = null; }
  })();
}

// ---------- lensfun: lens corrections for files without embedded ones (Nikon, Canon, Pentax...), as darktable / RawTherapee ----------
// src/lensfun.js (tools/make_lensfun.py, data CC BY-SA 3.0) is inflated on first use. The lens is found by the EXIF lens name:
// same focal range and maximum aperture, then the most shared words (an FTZ-adapted F lens on a Z body is found the same
// way); a fixed-lens compact by its camera model. Coefficients are interpolated to the shot's focal length and aperture.
let LF_DB = null;
const lensfunDB = () => LF_DB || (LF_DB = (async () => {
  const bin = Uint8Array.from(atob(LENSFUN_Z), c => c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).text());
})());
const LF_MAKER = { om: 'olympus', ricoh: 'pentax', fuji: 'fujifilm' };
const lfMaker = s => { const w = (s || '').toLowerCase().match(/[a-z]+/); return w ? LF_MAKER[w[0]] || w[0] : ''; };
const lfModel = (maker, s) => (s || '').toLowerCase().replace(maker, '').replace(/[^a-z0-9]/g, '');
const lfWords = s => new Set((s || '').toLowerCase().replace(/\d+(\.\d+)?(\s*-\s*\d+(\.\d+)?)?\s*mm|f\s*\/?\s*\d+(\.\d+)?(\s*-\s*\d+(\.\d+)?)?|1:\d+(\.\d+)?(-\d+(\.\d+)?)?/g, ' ').match(/[a-z0-9]+/g) || []);
function lfRange(s) { // focal range and maximum aperture(s) written in a lens name
  const f = (s || '').match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*mm/i), a = (s || '').match(/(?:f\s*\/?\s*|1:)(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?/i);
  return f ? { f0: +f[1], f1: +(f[2] || f[1]), a0: a ? +a[1] : 0 } : null;
}
const LF_GENERIC = new Set(['lens', 'zoom', 'af', 's', 'nikkor', 'nikon', 'canon', 'ef', 'sony', 'fe', 'e', 'g', 'di', 'dc', 'hsm', 'if', 'ed', 'asph', 'aspherical', 'mc']);
function lerpRows(rows, x, n) { // rows sorted by rows[i][0]; linear in x, clamped at the ends; returns the n values after the key
  if (!rows.length) return null; let i = 0; while (i < rows.length - 1 && rows[i + 1][0] <= x) i++;
  const A = rows[i], B = rows[Math.min(i + 1, rows.length - 1)], t = B[0] > A[0] ? clamp((x - A[0]) / (B[0] - A[0]), 0, 1) : 0;
  return A.slice(1, 1 + n).map((v, k) => v + (B[1 + k] - v) * t);
}
async function lensfunFor(meta) {
  if (!meta || !meta.make) return null;
  let db; try { db = await lensfunDB(); } catch (e) { console.warn('lensfun', e); return null; }
  const mk = lfMaker(meta.make), cm = lfModel(mk, meta.model);
  const cam = db.cams.find(c => lfMaker(c[0]) === mk && c[1].some(n => lfModel(mk, n) === cm));
  const crop = meta.focal35 > 0 && meta.focal > 0 ? meta.focal35 / meta.focal : cam ? cam[3] : 1;
  let cands;
  if (cam && cam[2]) cands = db.lenses.filter(l => l[2].includes(cam[2]));
  else {
    const name = meta.lens || '', R = lfRange(name) || (meta.minFocal > 0 ? { f0: meta.minFocal, f1: meta.maxFocal, a0: meta.maxApMin } : null); if (!R) return null;
    const lmk = lfMaker(meta.lensMake), words = lfWords(name), named = db.lenses.map(l => lfMaker(l[0])).filter(m => words.has(m));
    cands = [];
    for (const l of db.lenses) {
      const lm = lfMaker(l[0]); if (named.length ? !named.includes(lm) : lm !== (lmk || mk)) continue;
      let best = -1e9;
      for (const n of l[1]) {
        const q = lfRange(n); if (!q || Math.abs(q.f0 - R.f0) > 0.6 || Math.abs(q.f1 - R.f1) > 0.6 || (R.a0 && q.a0 && Math.abs(q.a0 - R.a0) > 0.11)) continue;
        const w = lfWords(n); let s = 0; for (const x of words) if (w.has(x)) s += 2; for (const x of w) if (!words.has(x) && !LF_GENERIC.has(x)) s -= 0.5;
        best = Math.max(best, s);
      }
      if (best > -1e9) cands.push([best, l]);
    }
    cands.sort((x, y) => y[0] - x[0]); cands = cands.filter(c => c[0] === (cands[0] || [0])[0]).map(c => c[1]);
  }
  // several calibrations of the same lens: the one made on the largest sensor that is still no larger than this one's
  cands = cands.filter(l => l[3] <= crop * 1.05).sort((x, y) => y[3] - x[3]);
  const l = cands.find(l => l[5].length) || cands[0]; if (!l) return null;
  const f = meta.focal || (l[5][0] || l[6][0] || l[7][0] || [0])[0];
  let vig = null;
  if (l[7].length && meta.aperture > 0) { // pa terms at this focal length and aperture (aperture interpolated in stops)
    const byF = new Map(); for (const v of l[7]) { if (!byF.has(v[0])) byF.set(v[0], []); byF.get(v[0]).push([Math.log2(v[1]), v[2], v[3], v[4]]); }
    const rows = [...byF].map(([fv, list]) => [fv, ...lerpRows(list.sort((x, y) => x[0] - y[0]), Math.log2(meta.aperture), 3)]).sort((x, y) => x[0] - y[0]);
    vig = lerpRows(rows, f, 3);
  }
  return { type: 'lensfun', name: l[1][0], dist: lerpRows(l[5], f, 3), tca: lerpRows(l[6], f, 6), vig,
    uD: l[3] / crop * Math.hypot(l[4], 1), uV: l[3] / crop };
}
const MASK_TYPES = { linear: 0, radial: 1, brush: 2, sky: 2, subject: 2, background: 2, skin: 2 }; // 2 = raster (brush texture channel)
function packMasks(U, masks) {
  const n = Math.min(8, masks.length); U.nMasks = n; if (!n) return;
  const A = () => new Float32Array(32); U.mG1 = A(); U.mG2 = A(); U.mA = A(); U.mB = A(); U.mC = A(); U.mD = A(); U.mE = A(); U.mF = A();
  const d = MASK_DEFAULTS;
  for (let i = 0; i < n; i++) {
    const m = masks[i], a = Object.assign({}, d.adj, m.adj), o = i * 4, t = MASK_TYPES[m.type] ?? 0;
    const k = (m.amount ?? 100) / 100; if (k !== 1) for (const key of Object.keys(a)) a[key] *= k; // mask amount scales every adjustment
    const cr = m.colorRange; if (cr && cr.on) { U.mE.set([cr.a, cr.b, cr.L, 0.02 + (cr.amt ?? 40) / 100 * 0.25], o); U.anyCR = true; }
    { const cs = (m.adj && m.adj.colorSat || 0) / 100 * k, ch = okHueRad((m.adj && m.adj.colorHue) ?? 30); U.mF.set([a.hue / 100, a.noise / 100, Math.cos(ch) * 0.08 * cs, Math.sin(ch) * 0.08 * cs], o); }
    if (t === 0) U.mG1.set([m.x0, m.y0, m.x1, m.y1], o); else if (t === 1) U.mG1.set([m.cx, m.cy, m.rx, m.ry], o);
    U.mG2.set([t === 1 ? (m.angle || 0) * Math.PI / 180 : t === 2 ? m.ch : 0, (m.feather ?? d.feather) / 100, m.invert ? 1 : 0, t], o);
    U.mA.set([a.exposure, a.contrast / 100, a.highlights / 100, a.shadows / 100], o);
    U.mB.set([a.whites / 100, a.blacks / 100, a.temp / 100, a.tint / 100], o);
    U.mC.set([a.saturation / 100, a.clarity / 100, a.dehaze / 100, a.texture / 100], o);
    U.mD.set([a.sharpen / 100, (m.lumLo ?? 0) / 100, (m.lumHi ?? 100) / 100, m.hidden ? 0 : (m.opacity ?? 100) / 100], o);
    if (t === 2) U.useBrush = true;
    if (a.sharpen || a.texture || a.noise) U.maskDetail = true;
    if (a.glow) { if (!U.mGlow) U.mGlow = new Float32Array(8); U.mGlow[i] = a.glow / 100; U.glowOn = true; }
  }
}

// ---------- profiles (from LightCraft's built-in profiles, MIT) ----------
// A profile is a set of slider deltas added under the user's sliders (the sliders keep showing the user's own values),
// scaled by the profile amount. 'color' is the plain base rendering; 'flat' also turns off the RAW base tone map.
// Deltas are LightCraft's numbers converted to this editor's slider scale (highlights/whites/blacks x0.6, shadows x0.8).
const PROFILE_LIST = [['color', '色彩'], ['neutral', '中性'], ['vivid', '鮮豔'], ['landscape', '風景'], ['portrait', '人像'], ['mono', '單色'], ['flat', '平淡']];
const PROFILES = {
  neutral: { contrast: -18, saturation: -10, highlights: -6, shadows: 6 },
  vivid: { contrast: 16, saturation: 14, vibrance: 14, blacks: -4 },
  landscape: { contrast: 10, vibrance: 10, clarity: 6, hsl: { s: [0, 0, 0, 14, 10, 14, 0, 0], l: [0, 0, 0, 0, 0, -6, 0, 0] } },
  portrait: { contrast: -6, texture: -6, hsl: { s: [-5, -8, 0, 0, 0, 0, 0, 0], l: [0, 6, 0, 0, 0, 0, 0, 0] } },
  mono: { bw: true, contrast: 8 },
};
let profileUI = {};
function profileParams(p) {
  const d = PROFILES[p.profile]; if (!d) return p;
  const k = Math.max(0, Math.min(2, (p.profileAmt ?? 100) / 100)); if (!k) return p;
  const q = Object.assign({}, p), cl = v => Math.max(-100, Math.min(100, v));
  for (const [key, v] of Object.entries(d)) {
    if (key === 'bw') q.bw = true;
    else if (key === 'hsl') { q.hsl = { h: p.hsl.h.slice(), s: p.hsl.s.slice(), l: p.hsl.l.slice() }; for (const c of ['h', 's', 'l']) if (v[c]) q.hsl[c] = q.hsl[c].map((x, i) => cl(x + v[c][i] * k)); }
    else q[key] = cl((p[key] || 0) + v * k);
  }
  return q;
}
// Glow styles in button order. id = the style number FS_MAIN's glow block switches on; kind = how gl.js spreads the light:
// 'mist' a filter point-spread function (GLOW_FAMILIES; all the light scatters, Range not used), 'pyramid' a band of blur levels
// around Spread, 'halation' film-base bounces, 'dir' directional passes; thrMul raises the threshold (a streak: brightest points)
const GLOW_STYLES = [
  { k: 'diffusion', n: '白柔', id: 0, kind: 'mist' },      // white mist (Pro-Mist)
  { k: 'blackmist', n: '黑柔', id: 1, kind: 'mist' },      // Black Pro-Mist
  { k: 'orton', n: '漫射', id: 6, kind: 'pyramid' },       // Lightroom's Diffusion (Orton)
  { k: 'bloom', n: '綻放', id: 2, kind: 'pyramid' },
  { k: 'halation', n: '暈光', id: 3, kind: 'halation' },
  { k: 'motion', n: '動態', id: 4, kind: 'dir' },
  { k: 'streak', n: '光芒', id: 5, kind: 'dir', thrMul: 2 },
];
const glowStyle = k => GLOW_STYLES.find(s => s.k === k) || GLOW_STYLES[0];
let glowUI = {};
function refreshGlowUI() {
  if (!glowUI.seg) return; const im = CUR(), g = (im && im.params.glow) || DEFAULTS.glow;
  const s = glowStyle(g.style); [...glowUI.seg.children].forEach(b => b.classList.toggle('on', b.dataset.s === s.k));
  glowUI.dirBox.style.display = s.kind === 'dir' ? '' : 'none'; glowUI.rangeBox.style.display = s.kind === 'mist' ? 'none' : '';
}
const lutLabel = id => !id ? '相機色彩強度' : id.startsWith('ai') ? 'AI 強度' : '參考照片強度'; // the colour LUT's slider, named after where its LUT came from
function refreshProfileUI() {
  const im = CUR(); if (!profileUI.chips) return; const cur = im ? (im.params.profile || 'color') : 'color';
  if (profileUI.lut) { const id = im ? im.params.lutRef || '' : '', t = lutLabel(id), r = profileUI.lut; r.querySelector('.lbl').textContent = t; r.setAttribute('aria-label', t); r.style.display = im && im.file._isImage && !id ? 'none' : ''; } // a JPEG has no camera LUT
  [...profileUI.chips.children].forEach(b => b.classList.toggle('on', b.dataset.p === cur));
  if (profileUI.look) { // what the camera look set: stays readable after the toast is gone
    const b = profileUI.look, ls = im && im.look && camLookOn && !im.file._isImage ? lookLines(im) : []; b.style.display = ls.length ? '' : 'none'; b.innerHTML = '';
    if (ls.length) {
      const q = im.lookInfo, note = q && im.lookSrc !== 'camera' ? (q.aligned ? '' : '這張和 JPEG 對不齊，只比對了整體的亮度與顏色。') + (q.cut ? '比對時間不夠，提前結束。' : '') : '';
      b.append(el('summary', {}, `相機還原了什麼（${ls.length} 項）`), el('div', { class: 'hint' }, '來源：' + lookSource(im) + '。'), el('ul', {}, ...ls.map(t => el('li', {}, t))),
        el('div', { class: 'hint' }, note + '這是這張照片的起點：「重設」會回到這裡，把上面這些滑桿歸零就是原始 RAW。'));
    }
  }
}
// Auto tone (LightCraft's recipe, fitted to Lightroom on raw files): exposure from the mean log luminance of the white-balanced
// source, plus a fixed recovery recipe, converted to this editor's slider scale.
function autoTone() {
  const im = CUR(), pd = state.previewData; if (!im || !pd || pd.imId !== im.id) return;
  const U = baseUniforms(im.params), w = U.wb, d = pd.data, n = pd.w * pd.h, step = Math.max(1, Math.floor(n / 250000)); let s = 0, k = 0;
  for (let p = 0; p < n; p += step) { const i = p * 3, y = (0.2126 * d[i] * w[0] + 0.7152 * d[i + 1] * w[1] + 0.0722 * d[i + 2] * w[2]) / 65535; s += Math.log2(Math.max(y, 1e-6) / 0.18); k++; }
  const m = s / Math.max(k, 1), raw = !im.file._isImage;
  const exposure = Math.round(Math.max(-2, Math.min(3, -0.58 - 0.41 * m)) * 100) / 100;
  Object.assign(im.params, raw ? { exposure, contrast: 24, highlights: -40, shadows: 42, whites: 0, blacks: 0, vibrance: 20, saturation: 0 }
    : { exposure: Math.round(Math.max(-1, Math.min(1, exposure * 0.5)) * 100) / 100, contrast: 10, highlights: -25, shadows: 25, whites: 0, blacks: 0, vibrance: 12, saturation: 0 });
  im.presetId = null; refreshAll(); commit(); toast(`自動：曝光 ${fmt.ev(im.params.exposure)}，亮部、暗部與鮮豔度已調整`);
}

// ---------- camera look: start a RAW from the camera's own JPEG rendering ----------
// The JPEG embedded in a RAW file carries the camera's picture style (tone curve, saturation, white balance rendering); our
// plain RAW rendering is flatter. On import we fit the basic sliders so our rendering matches that JPEG — lightness quantiles,
// mean a/b (cast) and chroma spread, compared in OkLab — and use the result as the photo's starting values. The defaults stay
// at 0, so setting those sliders back to 0 gives the plain RAW rendering again.
// key, min, max, finite-difference step, prior scale. The tone sliders overlap (exposure + whites can mimic highlights...), so a
// prior pulls them toward 0: the fit then prefers natural values (brightness mostly from exposure) at a lightness error of
// ~0.005-0.009 OkLab L on test files, instead of exact but odd combinations like highlights +60 / whites -70.
const LOOK_KEYS = [
  ['exposure', -3, 3, 0.12, 4], ['contrast', -100, 100, 8, 12], ['highlights', -100, 100, 8, 12], ['shadows', -100, 100, 8, 12],
  ['whites', -100, 100, 8, 12], ['blacks', -100, 100, 8, 12], ['temp', -60, 60, 4, 15], ['tint', -60, 60, 4, 15], ['saturation', -100, 100, 6, 30]];
const LOOK_Q = [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98];
let camLookOn = true; try { camLookOn = localStorage.getItem('rawedit:camlook') !== '0'; } catch { }
const needsCamLook = im => camLookOn && !im.file._isImage && !im.edited && im.hist.length === 1 && !!(im.thumbBlobUrl || im.camSettings) && !im.lookApplied;
// The camera's own settings, when it wrote them: Nikon Z bodies store the in-camera look (Picture Control or Imaging Recipe,
// Active D-Lighting, sharpening) in the NEF as Lightroom slider values (XMP namespace crd:, "camera raw defaults"), which
// Lightroom applies with Raw Defaults = Camera Settings. Those values are exact where fitting to the JPEG has to guess (a
// recipe turning greens by +44 and darkening them by -58 is out of reach of a fit), so they replace the fit. Lightroom applies
// them on top of Adobe's camera-matching profile, which renders brighter and more saturated than our base, and its sliders
// differ in strength; the factors below were fitted against the camera JPEGs (three Z5 II photos, cell-wise OkLab error
// 10-19 -> 3.2-3.6 together with the per-photo base match in fitCameraLook): contrast x0.4, highlights / shadows x1.4 on
// top of the recipe factors (PRESETS.md), saturation x1.6, HSL hue x1, saturation x1.2, luminance x0.5 (ours is much
// stronger). Noise reduction is left at ours (the camera's values are tuned to Adobe's denoiser).
const LR_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
// Nikon Active D-Lighting (MakerNote 0x0022): off, low, normal, high, extra high (1-4), auto -> starting D-Lighting strength
const ADL_LEVEL = { 0: 0, 1: 15, 3: 30, 5: 45, 7: 60, 8: 65, 9: 70, 10: 75, 11: 80, 65535: 30 };
function lookFromCameraSettings(camS) {
  const cs = camS.crd;
  const n = k => { const v = parseFloat(cs[k]); return isFinite(v) ? v : 0; }, r = (v, lo = -100, hi = 100) => clamp(Math.round(v), lo, hi);
  const zone = (h, s, l) => ({ h: ((Math.round(n(h)) % 360) + 360) % 360, s: r(n(s) * 1.3, 0, 100), l: r(n(l)) });
  const dh = n('Dehaze');
  return {
    exposure: clamp(Math.round(n('Exposure2012') * 100) / 100, -5, 5), contrast: r(n('Contrast2012') * 0.4), highlights: r(n('Highlights2012') * 0.84), shadows: r(n('Shadows2012') * 1.12),
    whites: r(n('Whites2012') * 0.6), blacks: r(n('Blacks2012') * 0.6), temp: 0, tint: 0, vibrance: r(n('Vibrance')), saturation: r(n('Saturation') * 1.6),
    clarity: r(n('Clarity2012')), texture: r(n('Texture')), dehaze: r(dh * (dh > 0 ? 0.8 : 0.5)),
    hsl: { h: LR_BANDS.map(b => r(n('HueAdjustment' + b))), s: LR_BANDS.map(b => r(n('SaturationAdjustment' + b) * 1.2)), l: LR_BANDS.map(b => r(n('LuminanceAdjustment' + b) * 0.5)) },
    grade: { s: zone('SplitToningShadowHue', 'SplitToningShadowSaturation', 'ColorGradeShadowLum'), m: zone('ColorGradeMidtoneHue', 'ColorGradeMidtoneSat', 'ColorGradeMidtoneLum'),
      h: zone('SplitToningHighlightHue', 'SplitToningHighlightSaturation', 'ColorGradeHighlightLum'), g: zone('ColorGradeGlobalHue', 'ColorGradeGlobalSat', 'ColorGradeGlobalLum'),
      balance: r(n('SplitToningBalance')), blend: 'ColorGradeBlending' in cs ? r(n('ColorGradeBlending'), 0, 100) : 50 },
    // Lightroom's raw default sharpening is 40 where ours is 25
    sharpen: 'Sharpness' in cs ? r(n('Sharpness') * 25 / 40, 0, 150) : DEFAULTS.sharpen, sharpenRadius: clamp(Math.round((n('SharpenRadius') || 1) * 10) / 10, 1, 3),
    sharpenMask: r(n('SharpenEdgeMasking'), 0, 100), camColor: 0, dlighting: ADL_LEVEL[camS.adl] ?? 0,
  };
}
const camSettingsName = im => im.camSettings && (im.camSettings.pc || im.camSettings.crd.CameraProfile || '相機設定');
// what the photo starts from: the camera's written settings (once matched to the embedded JPEG, kept in localStorage under
// rawedit:clook:), else the values fitted to its embedded JPEG (rawedit:look:)
const CLOOK = 'rawedit:clook3:'; // bump when the conversion or the fit changes: stored looks are fitted again
function noteCameraSettings(im, cs) {
  if (!cs || !cs.crd) return; im.camSettings = cs;
  if (im.lookSrc === 'camera') return;
  let st = null; try { st = JSON.parse(KV.get(CLOOK + im.key) || 'null'); KV.del('rawedit:look:' + im.key); } catch { }
  im.look = st || lookFromCameraSettings(cs); im.lookFitted = !!st; im.lookSrc = 'camera'; im.camLut = null;
}
// the base match: the camera settings stay as they are; exposure, white balance and corner brightness are matched to the
// embedded JPEG (our base rendering is darker than Adobe's and Nikon's; Active D-Lighting and vignette control differ by shot)
async function fitCameraSettingsLook(im, src, isStale = () => false) {
  if (!im.thumbBlobUrl) return null;
  const v = await fitCameraLook(im, src, isStale, { cameraLook: lookFromCameraSettings(im.camSettings) });
  if (!v) return null;
  im.look = v; im.lookFitted = true; im.lookInfo = fitCameraLook.last; try { KV.set(CLOOK + im.key, JSON.stringify(v)); } catch { }
  return v;
}
const LOOK_GW = 40; // colour grid columns (rows follow the aspect ratio)
// OkLab statistics of an RGBA8 image: lightness quantiles, mean a/b, chroma spread; with gw/gh also a block-averaged L/a/b grid
function lookStats(px, w = 0, h = 0, gw = 0, gh = 0) {
  const n = px.length >> 2, Ls = new Float32Array(n); let sa = 0, sb = 0, saa = 0, clip = 0;
  const lin = SRGB8_TO_LIN || (SRGB8_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }));
  const grid = gw ? new Float32Array(gw * gh * 4) : null; // L, a, b, count
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    const r = lin[px[i]], g = lin[px[i + 1]], b = lin[px[i + 2]]; if (px[i] >= 250 || px[i + 1] >= 250 || px[i + 2] >= 250) clip++;
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s, L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    Ls[j] = L; sa += A; sb += B; saa += A * A + B * B;
    if (grid) { const x = j % w, y = (j / w) | 0, k = (((y * gh / h) | 0) * gw + ((x * gw / w) | 0)) * 4; grid[k] += L; grid[k + 1] += A; grid[k + 2] += B; grid[k + 3]++; }
  }
  if (grid) for (let k = 0; k < grid.length; k += 4) { const c = grid[k + 3] || 1; grid[k] /= c; grid[k + 1] /= c; grid[k + 2] /= c; }
  Ls.sort(); const ma = sa / n, mb = sb / n;
  return { q: LOOK_Q.map(f => Ls[Math.round(f * (n - 1))]), a: ma, b: mb, c: Math.sqrt(Math.max(0, saa / n - ma * ma - mb * mb)), grid, clip: clip / n };
}
let SRGB8_TO_LIN = null;
// lightness: quantiles (robust to small framing differences); colour: cell by cell when the two images line up, otherwise
// mean cast + chroma spread (the spread alone is fooled by fine colour detail and noise, so cells are preferred)
// clipping: a channel at the top where the JPEG kept detail costs a lot (lifting mid-tones with exposure would otherwise
// push bright, saturated areas — a yellow wall, a white dress — to flat white; the camera's curve keeps a shoulder there)
const clipResidual = (o, t) => Math.max(0, o.clip - t.clip - 0.002) * 400;
// skin and other warm/pink tones in the JPEG (hue around 20 deg, +-45, moderate chroma) weigh 3x per cell: faces are small,
// but a face that turns grey-green is what people notice first
function skinWeights(grid) {
  const w = new Float32Array(grid.length / 4);
  for (let k = 0; k < grid.length; k += 4) {
    const L = grid[k], a = grid[k + 1], b = grid[k + 2], C = Math.hypot(a, b), h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    const dh = Math.abs(((h - 20 + 540) % 360) - 180), mh = dh < 45 ? 1 : dh < 65 ? (65 - dh) / 20 : 0;
    w[k / 4] = 1 + 2 * (C > 0.008 && C < 0.14 && L > 0.3 && L < 0.92 ? mh : 0);
  }
  return w;
}
function lookResidual(o, t, aligned) {
  const r = o.q.map((v, i) => (v - t.q[i]) * 100); r.push(clipResidual(o, t));
  if (!aligned) { r.push((o.a - t.a) * 250, (o.b - t.b) * 250, (o.c - t.c) * 250); return r; }
  const g = o.grid, h = t.grid, w = 250 / Math.sqrt(g.length / 4), wL = 100 / Math.sqrt(g.length / 4), sw = t.sw;
  // lightness cell by cell only counts fully in the JPEG's mid-tones: in deep shadows the camera's own local lifting
  // (Active D-Lighting, DRO) would otherwise be read as lens vignetting and pull the corner correction up
  for (let k = 0; k < g.length; k += 4) { const e = sw ? sw[k / 4] : 1, m = h[k] > 0.35 && h[k] < 0.88 ? 1 : 0.25; r.push((g[k] - h[k]) * wL * e * m, (g[k + 1] - h[k + 1]) * w * e, (g[k + 2] - h[k + 2]) * w * e); }
  return r;
}
// base match under camera settings: plain OkLab distance cell by cell, skin cells 3x. (No clipping term: counted per channel,
// it let the fit dodge clipping in bluish whites by turning the white balance warm and green.) (lookResidual's quantile and clipping
// terms with colour weighted 2.5x pulled a strong recipe's white balance warm: temperature +35, skin and whites yellow.)
function camResidual(o, t) {
  const g = o.grid, h = t.grid, sw = t.sw, w = 100 / Math.sqrt(g.length / 4), r = [];
  for (let k = 0; k < g.length; k += 4) { const e = w * Math.sqrt(sw ? sw[k / 4] : 1); r.push((g[k] - h[k]) * e, (g[k + 1] - h[k + 1]) * e, (g[k + 2] - h[k + 2]) * e); }
  return r;
}
function gridCorrL(a, b) { // Pearson correlation of the lightness grids (tone-independent alignment check)
  let sa = 0, sb = 0, n = 0; for (let k = 0; k < a.length; k += 4) { sa += a[k]; sb += b[k]; n++; }
  const ma = sa / n, mb = sb / n; let c = 0, va = 0, vb = 0;
  for (let k = 0; k < a.length; k += 4) { const x = a[k] - ma, y = b[k] - mb; c += x * y; va += x * x; vb += y * y; }
  return c / Math.sqrt(va * vb || 1e-12);
}
function solveSym(M, v) { // Gaussian elimination with partial pivoting (small dense systems)
  const n = v.length, A = M.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; const d = A[c][c] || 1e-12;
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / d; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
  }
  const x = new Array(n).fill(0); for (let r = n - 1; r >= 0; r--) { let s = A[r][n]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = s / (A[r][r] || 1e-12); } return x;
}
// small box-downsampled copy of a 16-bit RGB source, for fitting a photo that is not the one on screen (batch export)
function smallSource(src, maxW) {
  const k = Math.max(1, Math.ceil(Math.max(src.w, src.h) / maxW)), w = Math.floor(src.w / k), h = Math.floor(src.h / k), d = src.data, out = new Uint16Array(w * h * 3);
  const st = Math.max(1, k >> 2); // up to 4x4 samples per block
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, c = 0;
    for (let yy = 0; yy < k; yy += st) for (let xx = 0; xx < k; xx += st) { const i = ((y * k + yy) * src.w + x * k + xx) * 3; r += d[i]; g += d[i + 1]; b += d[i + 2]; c++; }
    const o = (y * w + x) * 3; out[o] = r / c; out[o + 1] = g / c; out[o + 2] = b / c;
  }
  return { data: out, w, h, scale: src.w * src.scale / w };
}
// Levenberg–Marquardt on slider values. K: [path, min, max, finite-difference step, prior scale]; evalAt(th) -> residuals.
// A prior pulls every slider toward 0 so the fit prefers small, natural values. The Jacobian (one render per slider) is
// refreshed at most `jac` times; up to three steps reuse each one (the sliders are close to linear over a few steps).
// Past `deadline` (performance.now) it stops and keeps the best values so far, so a slow phone never waits long.
async function lmFit(K, evalAt, isStale, jac, deadline = Infinity, th0 = null) {
  lmFit.cut = false;
  const P = K.map(k => 0.5 / k[4]);
  const cost = (r, th) => r.reduce((a, v) => a + v * v, 0) + th.reduce((a, v, i) => a + (P[i] * v) ** 2, 0);
  let th = th0 ? th0.slice() : K.map(() => 0), r = evalAt(th), C = cost(r, th), lambda = 0.01, n = 0;
  for (let it = 0; it < jac; it++) {
    const J = r.map(() => new Float64Array(th.length));
    for (let i = 0; i < th.length; i++) {
      const h = K[i][3] * (th[i] + K[i][3] > K[i][2] ? -1 : 1), t2 = th.slice(); t2[i] += h;
      const r2 = evalAt(t2); for (let k = 0; k < r.length; k++) J[k][i] = (r2[k] - r[k]) / h;
      if (++n % 3 === 0) { await new Promise(res => setTimeout(res, 0)); if (isStale()) return null; }
      if (performance.now() > deadline) { lmFit.cut = true; return th; }
    }
    const JtJ = th.map((_, a) => th.map((_, b) => { let s = 0; for (const row of J) s += row[a] * row[b]; return s + (a === b ? P[a] * P[a] : 0); }));
    let gain = 0;
    for (let step = 0; step < 3; step++) {
      const g = th.map((_, a) => { let s = 0; for (let k = 0; k < r.length; k++) s += J[k][a] * r[k]; return s + P[a] * P[a] * th[a]; });
      let ok = false;
      for (let tries = 0; tries < 4; tries++) {
        const M = JtJ.map((row, a) => row.map((v, b) => a === b ? v * (1 + lambda) + 1e-9 : v)), d = solveSym(M, g);
        const th2 = th.map((v, i) => clamp(v - d[i], K[i][1], K[i][2])), r2 = evalAt(th2), C2 = cost(r2, th2); n++;
        if (C2 < C) { gain += (C - C2) / C; th = th2; r = r2; C = C2; lambda = Math.max(1e-4, lambda / 3); ok = true; break; }
        lambda *= 4;
      }
      if (!ok) break;
      if (isStale()) return null;
      if (performance.now() > deadline) { lmFit.cut = true; return th; }
    }
    if (gain < 0.01) break;
  }
  return th;
}
// HSL band weights, same as bandW() in the shader (OkLCh hue, raised cosine between neighbouring band centres)
const HSL_HUES = [29, 60, 100, 142, 195, 264, 300, 340];
function hslBandW(h, i) {
  const c = HSL_HUES[i], dPrev = (c - HSL_HUES[(i + 7) % 8] + 360) % 360, dNext = (HSL_HUES[(i + 1) % 8] - c + 360) % 360;
  const d = ((h - c + 540) % 360) - 180, t = Math.min(1, Math.abs(d) / (d < 0 ? dPrev : dNext)); return 0.5 + 0.5 * Math.cos(t * Math.PI);
}
const zeroHSL = () => ({ h: new Array(8).fill(0), s: new Array(8).fill(0), l: new Array(8).fill(0) });
// every key a camera look can set (fitted: LOOK_KEYS, hsl, camColor, lens.manVig; camera settings: also these) back to the default
const LOOK_EXTRA = ['vibrance', 'clarity', 'texture', 'dehaze', 'grade', 'sharpen', 'sharpenRadius', 'sharpenMask', 'dlighting'];
function clearCameraLook(p, im) {
  const d = defaultsFor(im); for (const [k] of LOOK_KEYS) p[k] = 0; if (im && im.lookSrc === 'camera') for (const k of LOOK_EXTRA) p[k] = clone(d[k]);
  p.hsl = zeroHSL(); p.camColor = 0; p.lutRef = ''; p.lens = Object.assign({}, p.lens, { manVig: 0 });
}
// put fitted values into params: plain keys, hsl replaced, lens merged (only manVig is part of the look)
function mergeLook(p, v) { for (const [k, x] of Object.entries(v)) p[k] = k === 'lens' ? Object.assign({}, p.lens, x) : clone(x); return p; }
const setLookKey = (p, k, v) => { const [a, b] = k.split('.'); if (b) { p[a] = Object.assign({}, p[a]); p[a][b] = v; } else p[a] = v; };
// per-cell mean colour (sRGB-encoded 0..1), lightness spread and clipping, for the camera colour LUT samples
function cellRGB(px, w, h, gw, gh) {
  const n = gw * gh, s = new Float64Array(n * 3), s2 = new Float64Array(n), cnt = new Uint32Array(n), clip = new Uint32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, k = ((y * gh / h) | 0) * gw + ((x * gw / w) | 0), r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    s[k * 3] += r; s[k * 3 + 1] += g; s[k * 3 + 2] += b; s2[k] += Y * Y; cnt[k]++; if (px[i] >= 250 || px[i + 1] >= 250 || px[i + 2] >= 250) clip[k]++;
  }
  const rgb = new Float32Array(n * 3), sd = new Float32Array(n), cl = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const c = cnt[k] || 1; for (let j = 0; j < 3; j++) rgb[k * 3 + j] = s[k * 3 + j] / c;
    const m = 0.2126 * rgb[k * 3] + 0.7152 * rgb[k * 3 + 1] + 0.0722 * rgb[k * 3 + 2]; sd[k] = Math.sqrt(Math.max(0, s2[k] / c - m * m)); cl[k] = clip[k] / c;
  }
  return { rgb, sd, clip: cl };
}
const CAM_LUT_N = 33; // 33^3: finer than film LUTs so a face in shade and dark foliage do not share lattice cells
// 3D LUT (N^3, sRGB-encoded in and out) taking our rendering's colours (A) to the camera JPEG's (B): each uniform, unclipped
// cell pair votes for the 8 lattice nodes around its colour; a smoothness term fills the gaps and nodes far from any sample
// decay back to "no change". Pairs the first solution cannot explain (cells that still do not line up) are dropped and it
// is solved again; offsets are capped. The per-photo version of a camera profile's look table (Adobe) / colour LUT (darktable).
// o.cap: largest offset (0.2); o.skip: cells left out (cross-validation, fitCamLUTCV)
function camLutWeights(A, B) {
  const n = A.sd.length, wt = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (A.clip[i] > 0.2 || B.clip[i] > 0.2) continue;
    const v = A.sd[i] * A.sd[i] + B.sd[i] * B.sd[i]; wt[i] = Math.exp(-v / (2 * 0.035 * 0.035));
  }
  return wt;
}
function fitCamLUT(A, B, N = CAM_LUT_N, lam = 0.5, total = 20000, o = {}) {
  const M = N - 1, nodes = N * N * N, n = A.sd.length, wt = camLutWeights(A, B), cap = o.cap ?? 0.2;
  if (o.skip) for (let i = 0; i < n; i++) if (o.skip[i]) wt[i] = 0;
  const corner = (i, f) => { const p = [0, 1, 2].map(j => Math.min(M - 1e-6, Math.max(0, A.rgb[i * 3 + j] * M))), q = p.map(v => v | 0); return f(q, p.map((v, j) => v - q[j])); };
  const solve = () => {
    const acc = new Float64Array(nodes * 3), ws = new Float64Array(nodes); let tot = 0;
    for (let i = 0; i < n; i++) tot += wt[i];
    const norm = tot > 0 ? total / tot : 0;
    for (let i = 0; i < n; i++) {
      const w0 = wt[i] * norm; if (!(w0 > 1e-4)) continue;
      const d = [0, 1, 2].map(j => B.rgb[i * 3 + j] - A.rgb[i * 3 + j]);
      corner(i, (q, f) => { for (let c = 0; c < 8; c++) {
        const dr = c & 1, dg = (c >> 1) & 1, db = c >> 2, w = w0 * (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
        const k = ((q[2] + db) * N + (q[1] + dg)) * N + (q[0] + dr); acc[k * 3] += w * d[0]; acc[k * 3 + 1] += w * d[1]; acc[k * 3 + 2] += w * d[2]; ws[k] += w;
      } });
    }
    let off = new Float64Array(nodes * 3), nx = new Float64Array(nodes * 3); const mu = 0.05;
    for (let it = 0; it < 100; it++) {
      for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
        const k = (b * N + g) * N + r; let s0 = 0, s1 = 0, s2 = 0, c = 0;
        const nb = j => { s0 += off[j * 3]; s1 += off[j * 3 + 1]; s2 += off[j * 3 + 2]; c++; };
        if (r > 0) nb(k - 1); if (r < M) nb(k + 1); if (g > 0) nb(k - N); if (g < M) nb(k + N); if (b > 0) nb(k - N * N); if (b < M) nb(k + N * N);
        const den = ws[k] + lam * c + mu;
        for (let j = 0; j < 3; j++) nx[k * 3 + j] = Math.max(-cap, Math.min(cap, (acc[k * 3 + j] + lam * [s0, s1, s2][j]) / den));
      }
      [off, nx] = [nx, off];
    }
    return off;
  };
  let off = solve();
  // residual of every used pair under the first LUT; drop the ones far off (median-based), then solve again
  const res = new Float32Array(n), used = [];
  for (let i = 0; i < n; i++) {
    if (!(wt[i] > 1e-3)) continue;
    const o = corner(i, (q, f) => { const v = [0, 0, 0]; for (let c = 0; c < 8; c++) { const dr = c & 1, dg = (c >> 1) & 1, db = c >> 2, w = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]), k = ((q[2] + db) * N + (q[1] + dg)) * N + (q[0] + dr); for (let j = 0; j < 3; j++) v[j] += w * off[k * 3 + j]; } return v; });
    res[i] = Math.hypot(B.rgb[i * 3] - A.rgb[i * 3] - o[0], B.rgb[i * 3 + 1] - A.rgb[i * 3 + 1] - o[1], B.rgb[i * 3 + 2] - A.rgb[i * 3 + 2] - o[2]); used.push(res[i]);
  }
  if (used.length > 50) {
    used.sort((a, b) => a - b); const thr = Math.max(0.03, 2.5 * used[used.length >> 1]);
    for (let i = 0; i < n; i++) if (res[i] > thr) wt[i] = 0;
    off = solve();
  }
  const out = new Float32Array(nodes * 3);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const k = (b * N + g) * N + r; out[k * 3] = Math.min(1, Math.max(0, r / M + off[k * 3])); out[k * 3 + 1] = Math.min(1, Math.max(0, g / M + off[k * 3 + 1])); out[k * 3 + 2] = Math.min(1, Math.max(0, b / M + off[k * 3 + 2]));
  }
  return out;
}
// Line the embedded JPEG up with our rendering. In-camera distortion correction crops and stretches the JPEG a little
// (about 4 % on a Nikon zoom), so without this the colour cells pair a white skirt with the grass beside it and the camera
// colour LUT learns "white -> green" (blotches, green lines along arms). Searches a scale about the centre, a radial term
// and a shift by correlating edge maps, then resamples the JPEG into our geometry.
function lumGrad(px, w, h) {
  const L = new Float32Array(w * h), g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; g[i] = Math.abs(L[i + 1] - L[i - 1]) + Math.abs(L[i + w] - L[i - w]); }
  return g;
}
// src: RGBA covering the frame at sw x sh; returns RGBA at w x h with JPEG coordinate = centre + (p - centre)*s*(1 + k r^2) + shift
function warpJpeg(src, sw, sh, w, h, t) {
  const out = new Uint8ClampedArray(w * h * 4), hd2 = 0.25 * (w * w + h * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5 - w / 2, py = y + 0.5 - h / 2, f = t.s * (1 + t.k * (px * px + py * py) / hd2);
    const u = Math.min(sw - 1.001, Math.max(0, ((px * f) / w + 0.5 + t.dx) * sw - 0.5)), v = Math.min(sh - 1.001, Math.max(0, ((py * f) / h + 0.5 + t.dy) * sh - 0.5));
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (src[i00 + c] * (1 - fx) + src[i10 + c] * fx) * (1 - fy) + (src[i01 + c] * (1 - fx) + src[i11 + c] * fx) * fy;
    out[o + 3] = 255;
  }
  return out;
}
function alignJpeg(ourPx, w, h, src, sw, sh) {
  const go = lumGrad(ourPx, w, h), m = Math.round(Math.min(w, h) * 0.04);
  const score = t => {
    const gj = lumGrad(warpJpeg(src, sw, sh, w, h, t), w, h); let sa = 0, sb = 0, n = 0;
    for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) { const i = y * w + x; sa += go[i]; sb += gj[i]; n++; }
    const ma = sa / n, mb = sb / n; let c = 0, va = 0, vb = 0;
    for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) { const i = y * w + x, a = go[i] - ma, b = gj[i] - mb; c += a * b; va += a * a; vb += b * b; }
    return c / Math.sqrt(va * vb || 1e-12);
  };
  let best = { s: 1, k: 0, dx: 0, dy: 0 }, bs = score(best); const t0 = bs;
  const tryT = t => { const c = score(t); if (c > bs) { bs = c; best = t; } };
  const b0 = best; for (let s = 0.93; s <= 1.0701; s += 0.01) tryT(Object.assign({}, b0, { s }));
  const b1 = best; for (const k of [-0.05, -0.03, -0.015, 0.015, 0.03, 0.05]) tryT(Object.assign({}, b1, { k }));
  const b2 = best; for (const dx of [-0.015, -0.0075, 0, 0.0075, 0.015]) for (const dy of [-0.015, -0.0075, 0, 0.0075, 0.015]) if (dx || dy) tryT(Object.assign({}, b2, { dx, dy }));
  const b3 = best; for (const ds of [-0.005, 0.005]) tryT(Object.assign({}, b3, { s: b3.s + ds }));
  const b4 = best; for (const dk of [-0.0075, 0.0075]) tryT(Object.assign({}, b4, { k: b4.k + dk }));
  return { t: best, corr: bs, corr0: t0 };
}
// fit the camera look for im; src = a decoded source that is not on screen (batch export), otherwise the current preview is used.
// isStale() lets the caller abandon the fit (user switched photos). Returns the fitted values or null.
// Stage 1: the global sliders (LOOK_KEYS). Stage 2, when the JPEG lines up with our rendering: the HSL sliders of the colour
// bands present in the photo, matched cell by cell. Cameras render each hue their own way (greens, skies, reds...), which
// global temperature / tint / saturation cannot reproduce (Adobe's look tables and darktable's colour LUT play this role).
// opts.lookVals: only rebuild the camera colour LUT for already fitted values (a photo fitted in an earlier session).
// opts.target: a reference of the same picture instead of the embedded JPEG (「參考照片」, already resampled into our axes), opts.crop:
// the part of the default framing it covers. Then a tone curve is fitted after the sliders, and the LUT's smoothing is cross-validated.
// opts.cameraLook: values from the camera's written settings; exposure, temperature, tint, highlights, whites, D-Lighting and
// the corners are fitted on top of them, then the skin-relevant HSL bands (skin cells count 3x), and no LUT is made.
// The LUT comes back as vals._lut (take it with takeLut before storing the values).
async function fitCameraLook(im, src, isStale = () => false, opts = {}) {
  let bm;
  try {
    bm = opts.target ? await createImageBitmap(opts.target) : await createImageBitmap(await (await fetch(im.thumbBlobUrl)).blob(), { resizeWidth: 256, resizeQuality: 'high' });
    if (bm.width < 64 || bm.height < 32) { bm.close(); return null; }
  } catch (e) { console.warn('camera look: no usable embedded JPEG', e); return null; }
  if (isStale()) { bm.close(); return null; }
  const swap = !!src, t0 = performance.now(); // time budget: global sliders ~6 s, HSL until ~9 s (headless tests take 1-6 s)
  if (swap) { const s = smallSource(src, 512); renderer.setSource(s.data, s.w, s.h, s.scale, src.w * src.scale, src.h * src.scale); }
  const FW = swap ? src.w * src.scale : im.fullW, FH = swap ? src.h * src.scale : im.fullH, imx = swap ? Object.assign({}, im, { fullW: FW, fullH: FH }) : im;
  // always compared from the defaults (full frame, nothing else applied): the embedded JPEG is the whole frame, and the user's
  // own edits must not end up inside the camera look or its LUT
  const base = opts.cameraLook ? mergeLook(clone(defaultsFor(im)), opts.cameraLook) : clone(defaultsFor(im));
  if (opts.crop) base.geo = Object.assign({}, base.geo, { crop: opts.crop, aspect: 'free' }); // a reference covering part of the frame
  const G = geometry(base.geo, FW, FH);
  renderer.setCurveLUT(curveLUTFor(base));
  const ow = 192, oh = Math.max(8, Math.round(192 * G.outH / G.outW)), gw = LOOK_GW, gh = Math.max(4, Math.round(LOOK_GW * G.outH / G.outW));
  const statsFor = p => { const U = uniformsFromParams(p, imx, {}); U.showMask = -1; U.clipWarn = 0; const r = renderer.readSmall(U, G, ow, 'look'); return lookStats(r.px, r.w, r.h, gw, gh); };
  const KB = opts.cameraLook ? [...LOOK_KEYS.filter(k => ['exposure', 'highlights', 'whites', 'temp', 'tint'].includes(k[0])), ['dlighting', 0, 100, 8, 100]] : LOOK_KEYS; let K1 = KB;
  const with1 = th => { const p = Object.assign({}, base); K1.forEach(([k], i) => setLookKey(p, k, th[i])); return p; };
  try {
    // the embedded JPEG may be stored unrotated (portrait shots) or with another crop: try the orientations that fit the output's
    // aspect and keep the one whose lightness lines up best; colour is compared cell by cell only when it lines up well
    const plain = statsFor(with1(K1.map(() => 0)));
    const swapAR = (bm.width > bm.height) !== (G.outW > G.outH), arJ = swapAR ? bm.height / bm.width : bm.width / bm.height;
    let target = null, best = -2, bestRot = 0;
    for (const rot of swapAR ? [90, 270] : [0, 180]) {
      const c = document.createElement('canvas'); c.width = ow; c.height = oh; const g = c.getContext('2d', { willReadFrequently: true });
      g.translate(ow / 2, oh / 2); g.rotate(rot * Math.PI / 180); const sw = rot % 180 ? oh : ow, sh = rot % 180 ? ow : oh; g.drawImage(bm, -sw / 2, -sh / 2, sw, sh);
      const t = lookStats(g.getImageData(0, 0, ow, oh).data, ow, oh, gw, gh), corr = gridCorrL(plain.grid, t.grid);
      if (corr > best) { best = corr; target = t; bestRot = rot; }
    }
    // geometric alignment (alignJpeg): the JPEG at 512 px in our orientation, warped to our framing
    const jw = 512, jh = Math.max(8, Math.round(512 * G.outH / G.outW)), cJ = document.createElement('canvas'); cJ.width = jw; cJ.height = jh;
    const gJ = cJ.getContext('2d', { willReadFrequently: true }); gJ.translate(jw / 2, jh / 2); gJ.rotate(bestRot * Math.PI / 180);
    { const sw = bestRot % 180 ? jh : jw, sh = bestRot % 180 ? jw : jh; gJ.drawImage(bm, -sw / 2, -sh / 2, sw, sh); }
    const jpx = gJ.getImageData(0, 0, jw, jh).data; let al = { t: { s: 1, k: 0, dx: 0, dy: 0 }, corr: 0, corr0: 0 };
    if (best > 0.6) {
      const UA = uniformsFromParams(with1(K1.map(() => 0)), imx, {}); UA.showMask = -1; UA.clipWarn = 0; const rA = renderer.readSmall(UA, G, 128, 'look');
      al = alignJpeg(rA.px, rA.w, rA.h, jpx, jw, jh); target = lookStats(warpJpeg(jpx, jw, jh, ow, oh, al.t), ow, oh, gw, gh); best = Math.max(best, gridCorrL(plain.grid, target.grid));
    }
    const aligned = best > (opts.target ? 0.6 : 0.8) && Math.abs(arJ / (G.outW / G.outH) - 1) < 0.04; // a located reference may be graded hard
    const info = { corr: +best.toFixed(3), aligned, align: { s: +al.t.s.toFixed(3), k: al.t.k, dx: al.t.dx, dy: al.t.dy, edge: +al.corr.toFixed(3), edge0: +al.corr0.toFixed(3) } }; fitCameraLook.last = info;
    if (aligned && !(opts.crop && opts.crop.w * opts.crop.h < 0.8)) K1 = [...KB, ['lens.manVig', -30, 50, 8, 20]]; // corners: only when they are the frame's
    if (opts.cameraLook) target.sw = skinWeights(target.grid);
    let vals;
    if (opts.lookVals) vals = clone(opts.lookVals);
    else {
    // start close (median lightness by a secant on exposure, chroma spread by saturation): a fit cut short by the time budget
    // on a slow device then still ends near the JPEG instead of half way from the flat rendering
    const th0 = K1.map(([k]) => opts.cameraLook && k in base ? base[k] : 0), iE = K1.findIndex(k => k[0] === 'exposure'), iS = K1.findIndex(k => k[0] === 'saturation');
    { let e0 = 0, m0 = plain.q[3], e1 = 1, m1 = statsFor(with1(th0.map((v, i) => i === iE ? 1 : v))).q[3];
      for (let it = 0; it < 2 && Math.abs(m1 - m0) > 1e-4; it++) { const e2 = clamp(e1 + (target.q[3] - m1) * (e1 - e0) / (m1 - m0), -2, 3); e0 = e1; m0 = m1; e1 = e2; m1 = statsFor(with1(th0.map((v, i) => i === iE ? e1 : v))).q[3]; }
      th0[iE] = e1; if (iS >= 0) { const o = statsFor(with1(th0)); th0[iS] = clamp((target.c / Math.max(o.c, 1e-4) - 1) * 100, -50, 80); } }
    const res = opts.cameraLook && aligned ? camResidual : lookResidual;
    const th1 = await lmFit(K1, th => res(statsFor(with1(th)), target, aligned), isStale, 7, t0 + 6000, th0);
    info.cut = lmFit.cut;
    if (!th1) return null;
    vals = opts.cameraLook ? clone(opts.cameraLook) : { hsl: zeroHSL(), camColor: 0 };
    K1.forEach(([k], i) => { const v = k === 'exposure' ? Math.round(th1[i] * 100) / 100 : Math.round(th1[i]); if (k === 'lens.manVig') vals.lens = { manVig: v }; else vals[k] = v; });
    }
    info.ms = Math.round(performance.now() - t0);
    if (opts.cameraLook && aligned && !isStale()) {
      // skin: our base renders skin more orange and paler than Nikon's (OkLCh hue ~38 vs ~18 deg on the test photos), and
      // faces are too small to steer a whole-frame fit. One hue / saturation / luminance shift is added to both the red and the
      // orange HSL band (skin sits between them; fitted separately they went opposite ways, -56 / +77, and broke skin into red
      // blotches), fitted to the mean colour of the cells that are skin-coloured in both renderings (weighted to dominate),
      // with the whole frame cell by cell kept in the residual so other reds and oranges are not dragged along. (A point colour cannot do this: at
      // that stage skin is nearly neutral, and a white or light blue dress turned cyan with it.)
      const tg = target.grid, hueOf = (a, b) => (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
      const isSkin = (g, k) => { const C = Math.hypot(g[k + 1], g[k + 2]), d = Math.abs(((hueOf(g[k + 1], g[k + 2]) - 20 + 540) % 360) - 180); return C > 0.008 && C < 0.14 && g[k] > 0.3 && g[k] < 0.92 && d < 45; };
      const p2 = mergeLook(Object.assign({}, base), vals), g0 = statsFor(p2).grid, cells = [];
      for (let k = 0; k < tg.length; k += 4) if (isSkin(tg, k) && isSkin(g0, k)) cells.push(k);
      if (cells.length >= 6) {
        const mean = g => { let L = 0, A = 0, B = 0; for (const k of cells) { L += g[k]; A += g[k + 1]; B += g[k + 2]; } return [L, A, B].map(v => v / cells.length); }, mj = mean(tg);
        const withS = th => { const H = p2.hsl, p = Object.assign({}, p2, { hsl: { h: H.h.slice(), s: H.s.slice(), l: H.l.slice() } }); ['h', 's', 'l'].forEach((c, i) => { for (const b of [0, 1]) p.hsl[c][b] = clamp(H[c][b] + th[i], -100, 100); }); return p; };
        const resS = th => { const o = statsFor(withS(th)), m = mean(o.grid), r = camResidual(o, target); r.push((m[0] - mj[0]) * 200, (m[1] - mj[1]) * 200, (m[2] - mj[2]) * 200); return r; };
        const th2 = await lmFit([['skin.h', -40, 40, 8, 100], ['skin.s', -50, 100, 8, 100], ['skin.l', -40, 60, 8, 100]], resS, isStale, 5, t0 + 9000);
        if (!th2) return null;
        const pS = withS(th2); for (const c of ['h', 's', 'l']) for (const b of [0, 1]) vals.hsl[c][b] = Math.round(pS.hsl[c][b]);
        info.skin = th2.map(Math.round); info.skinCells = cells.length; info.ms = Math.round(performance.now() - t0);
      }
    }
    if (opts.cameraLook || !aligned || isStale()) return vals;
    // camera colour: a 3D LUT from our rendering with these values to the JPEG, from uniform cells at 256 px. Per colour,
    // so skin, foliage and a light blue dress each land where the camera put them; HSL stays free for the user.
    if (opts.target && !opts.lookVals) { // the reference's tone curve on top of the sliders, from the cells that pair up
      const pC = mergeLook(Object.assign({}, base), vals); pC.camColor = 0; renderer.setCurveLUT(curveLUTFor(pC));
      const UC = uniformsFromParams(pC, imx, {}); UC.showMask = -1; UC.clipWarn = 0; const rC = renderer.readSmall(UC, G, 256, 'look'), jC = warpJpeg(jpx, jw, jh, rC.w, rC.h, al.t);
      const cw = 64, ch = Math.max(4, Math.round(cw * rC.h / rC.w)), pts = curveFromPairs(cellRGB(rC.px, rC.w, rC.h, cw, ch), cellRGB(jC, rC.w, rC.h, cw, ch));
      if (pts) { vals.curves = clone(DEFAULTS.curves); vals.curves.rgb = pts; } info.curve = pts;
    }
    const pL = mergeLook(Object.assign({}, base), vals); pL.camColor = 0; renderer.setCurveLUT(curveLUTFor(pL));
    const UL = uniformsFromParams(pL, imx, {}); UL.showMask = -1; UL.clipWarn = 0; const rL = renderer.readSmall(UL, G, 256, 'look');
    const jL = warpJpeg(jpx, jw, jh, rL.w, rL.h, al.t);
    const cw = opts.lutCells || 128, ch = Math.max(4, Math.round(cw * rL.h / rL.w)), cA = cellRGB(rL.px, rL.w, rL.h, cw, ch), cB = cellRGB(jL, rL.w, rL.h, cw, ch);
    const lut = opts.target ? fitCamLUTCV(cA, cB, cw, opts.lutN || CAM_LUT_N, opts.lutTotal || 20000, REF_CAP, info) : fitCamLUT(cA, cB, opts.lutN || CAM_LUT_N, opts.lutLam ?? 0.5, opts.lutTotal || 20000);
    if (lut) Object.defineProperty(vals, '_lut', { value: lut, enumerable: false, configurable: true });
    vals.camColor = lut ? 100 : 0; info.ms = Math.round(performance.now() - t0);
    return vals;
  } finally {
    bm.close();
    if (swap && state.previewData && CUR()) { const pd = state.previewData; renderer.setSource(pd.data, pd.w, pd.h, pd.scale, CUR().fullW, CUR().fullH); refreshSpotSource(CUR(), true); }
    if (CUR()) renderer.setCurveLUT(curveLUTFor(CUR().params));
  }
}
const takeLut = (im, v) => { if (v && v._lut) im.camLut = v._lut; return v; };
// What the camera look set for this photo, in words: the list under 「相機色調」 and the toast after it was applied
function lookLines(im) {
  const v = im.look; if (!v) return [];
  const cam = im.lookSrc === 'camera', d = defaultsFor(im), out = [], nz = k => v[k] !== undefined && Math.round(v[k] * 100) !== Math.round((d[k] || 0) * 100);
  const grp = (title, keys) => { const a = keys.filter(([k]) => nz(k)).map(([k, n]) => n + ' ' + fmt.int(v[k])); if (a.length) out.push(title + '：' + a.join('、')); };
  if (nz('exposure')) out.push('曝光 ' + fmt.ev(v.exposure) + ' EV（未調整的 RAW 比相機的 JPEG 暗，補到一樣亮）');
  grp('明暗', [['contrast', '對比'], ['highlights', '亮部'], ['shadows', '暗部'], ['whites', '白色'], ['blacks', '黑色']]);
  grp('白平衡', [['temp', '色溫'], ['tint', '色調']]);
  grp('濃度', [['vibrance', '鮮豔度'], ['saturation', '飽和度']]);
  grp('質感', [['clarity', '清晰度'], ['texture', '紋理'], ['dehaze', '去朦朧']]);
  if (nz('dlighting')) out.push('局部提亮（D-Lighting）' + Math.round(v.dlighting) + (cam ? '（相機的 Active D-Lighting）' : ''));
  if (v.hsl) { const bands = HSL_NAMES.filter((_, i) => v.hsl.h[i] || v.hsl.s[i] || v.hsl.l[i]); if (bands.length) out.push('HSL：' + bands.join('、') + (im.lookInfo && im.lookInfo.skin ? '（紅、橙是把膚色對到相機的顏色）' : cam ? '（相機的風格設定）' : '')); }
  if (v.grade && ['s', 'm', 'h', 'g'].some(z => v.grade[z] && (v.grade[z].s || v.grade[z].l))) out.push('色調分級（相機的風格設定）');
  if (nz('sharpen')) out.push('銳利化 ' + Math.round(v.sharpen) + (cam ? '（相機的銳利度設定）' : ''));
  if (v.lens && v.lens.manVig) out.push('暗角 ' + fmt.int(v.lens.manVig) + '（比對 JPEG 四角的亮度）');
  if ((v.camColor || 0) > 0) out.push('相機色彩 ' + Math.round(v.camColor) + '%（每種顏色各自對到 JPEG）');
  if (jlOn(im)) out.push('鏡頭扭曲：' + jlText(im.lensJ) + '（依相機 JPEG 校正）');
  return out;
}
const lookSource = im => im.lookSrc === 'camera' ? `相機寫入的設定（${camSettingsName(im)}），亮度與白平衡再對到相機 JPEG` : '比對檔案裡的相機 JPEG';
function saveLook(im) { try { KV.set('rawedit:look:' + im.key, JSON.stringify(im.look)); } catch { } }
function loadLook(key) { try { const s = KV.get('rawedit:look:' + key); return s ? JSON.parse(s) : null; } catch { return null; } }
// the photo's starting point: defaults plus the fitted camera look. Every 「重設」 (photo, section) returns here, like
// Lightroom's reset to the import defaults; double-tapping a single slider still sets that slider to 0.
function startingParams(im) { const p = clone(defaultsFor(im)); if (im.look && camLookOn) mergeLook(p, im.look); return p; }
// apply fitted values as the photo's starting point (not an edit: history starts here, the photo is not marked edited)
function applyCameraLook(im, vals) {
  im.params = mergeLook(clone(im.params), vals); im.look = vals; im.lookApplied = true; // a copy: editing the HSL sliders must not change the saved look
  im.hist = [JSON.stringify(im.params)]; im.hi = 0;
}
// 「相機色調」 button: fit again on the current photo (e.g. after resetting), as a normal undoable edit
async function cameraLookButton() {
  const im = CUR(); if (!im || !state.previewData || state.previewData.imId !== im.id) return;
  if (im.file._isImage) { toast('JPEG／HEIC 本來就是相機的顏色，不需要這一步'); return; }
  if (im.camSettings) { // the camera wrote its settings: put them back, matched to the JPEG again
    status('比對相機 JPEG 的亮度、白平衡與膚色…'); const v = await fitCameraSettingsLook(im, null); status('');
    if (CUR() !== im) return; if (!v) { im.look = lookFromCameraSettings(im.camSettings); im.lookFitted = false; }
    clearCameraLook(im.params, im); im.lookSrc = 'camera'; im.camLut = null; renderer.setCamLUT(activeLut(im), CAM_LUT_N);
    mergeLook(im.params, im.look); im.presetId = null; refreshAll(); commit(); showInfo(); toast('已套用相機寫入的設定：' + camSettingsName(im)); return;
  }
  if (!im.thumbBlobUrl) { toast('這個 RAW 檔裡沒有相機 JPEG 預覽，無法比對'); return; }
  status('比對相機 JPEG 的色調…');
  const keep = clone(im.params); clearCameraLook(im.params, im);
  const vals = await fitCameraLook(im, null); status('');
  if (!vals) { im.params = keep; toast('無法比對相機 JPEG', 3000, { kind: 'err' }); return; }
  takeLut(im, vals); mergeLook(im.params, vals); renderer.setCamLUT(activeLut(im), CAM_LUT_N); im.look = vals; saveLook(im); im.lookInfo = fitCameraLook.last; im.presetId = null; refreshAll(); commit(); showInfo();
  toast('已套用相機 JPEG 的色調');
}
// ---------- reference photo: match a JPG of the same picture (also cropped, straightened or edited), or take another one's style ----------
const pickFile = accept => new Promise(res => { const inp = el('input', { type: 'file', accept }); inp.onchange = () => res(inp.files[0] || null); inp.click(); });
// A colour LUT fitted to a reference cannot be rebuilt without that file, so each one is kept in localStorage under its own id
// (params.lutRef; '' = the LUT fitted to the camera's embedded JPEG): undo, pasted settings and a later session find it again.
// Int8 offsets from the identity (the fit caps them at REF_CAP), deflate, base64 - some tens of KB; beyond REF_KEEP the oldest go.
const REF_LUT = 'rawedit:reflut:', REF_KEEP = 16, REF_CAP = 0.3, REF_SAME = 0.55, refLuts = new Map(); // id -> Float32Array | null | Promise
function lutFor(p, im) { if (!p.lutRef) return (im && im.camLut) || null; const L = refLuts.get(p.lutRef); return L instanceof Float32Array ? L : null; }
const activeLut = im => lutFor(im.params, im);
function refLutReady(id) { // -> Promise of the LUT, null when it is no longer stored
  if (!id) return Promise.resolve(null);
  if (!refLuts.has(id)) refLuts.set(id, loadRefLut(id).then(L => { refLuts.set(id, L); return L; }));
  return Promise.resolve(refLuts.get(id));
}
function syncLut(im) { // the renderer's colour LUT follows the photo's params (undo, redo, reset and paste can switch it)
  const id = im.params.lutRef;
  if (id && !refLuts.has(id)) refLutReady(id).then(() => { const c = CUR(); if (c && c.params.lutRef === id) { renderer.setCamLUT(activeLut(c), CAM_LUT_N); requestRender(false); } });
  renderer.setCamLUT(activeLut(im), CAM_LUT_N);
}
const lutIdentity = (N, k, c) => (c === 0 ? k % N : c === 1 ? ((k / N) | 0) % N : (k / (N * N)) | 0) / (N - 1);
async function saveRefLut(id, L, cap = REF_CAP) { // cap: the largest offset stored (the AI's LUT moves colours further than a fitted one)
  refLuts.set(id, L);
  const N = CAM_LUT_N, q = new Int8Array(L.length);
  for (let k = 0, i = 0; k < N * N * N; k++) for (let c = 0; c < 3; c++, i++) q[i] = Math.max(-127, Math.min(127, Math.round((L[i] - lutIdentity(N, k, c)) / cap * 127)));
  let s = '';
  try { const z = new Uint8Array(await new Response(new Blob([q]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); for (let i = 0; i < z.length; i += 0x8000) s += String.fromCharCode(...z.subarray(i, i + 0x8000)); s = (cap === REF_CAP ? '' : cap + '|') + btoa(s); }
  catch (e) { console.warn('reference LUT not stored', e); return false; }
  let ids = []; try { ids = JSON.parse(KV.get(REF_LUT + 'ids') || '[]'); } catch { }
  ids = ids.filter(x => x !== id); ids.push(id);
  for (;;) {
    while (ids.length > REF_KEEP) KV.del(REF_LUT + ids.shift());
    try { KV.set(REF_LUT + id, s); KV.set(REF_LUT + 'ids', JSON.stringify(ids)); return true; }
    catch (e) { if (ids.length <= 1) break; KV.del(REF_LUT + ids.shift()); } // full: drop the oldest and try again
  }
  toast('瀏覽器的儲存空間不足：重新整理後，這張照片的 AI／參考照片顏色要重新套用一次', 5000); return false;
}
async function loadRefLut(id) {
  try {
    let s = KV.get(REF_LUT + id); if (!s) return null;
    let cap = REF_CAP; { const i = s.indexOf('|'); if (i > 0) { cap = parseFloat(s.slice(0, i)) || REF_CAP; s = s.slice(i + 1); } }
    const q = new Int8Array(await new Response(new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const N = CAM_LUT_N, L = new Float32Array(q.length); if (q.length !== N * N * N * 3) return null;
    for (let k = 0, i = 0; k < N * N * N; k++) for (let c = 0; c < 3; c++, i++) L[i] = lutIdentity(N, k, c) + q[i] / 127 * cap;
    return L;
  } catch (e) { return null; }
}
function blurBox(a, w, h, passes = 1) { // 3x3 box blur, repeated
  let s = a;
  for (let p = 0; p < passes; p++) {
    const t = new Float32Array(w * h), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; t[i] = (s[x > 0 ? i - 1 : i] + s[i] + s[x < w - 1 ? i + 1 : i]) / 3; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; o[i] = (t[y > 0 ? i - w : i] + t[i] + t[y < h - 1 ? i + w : i]) / 3; }
    s = o;
  }
  return s;
}
// the reference turned clockwise by o.rot (a multiple of 90 degrees) and mirrored when o.flip, drawn at w x h
function refOriented(bm, o, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high';
  g.translate(w / 2, h / 2); g.rotate(o.rot * Math.PI / 180); if (o.flip) g.scale(-1, 1);
  const sw = o.rot % 180 ? h : w, sh = o.rot % 180 ? w : h; g.drawImage(bm, -sw / 2, -sh / 2, sw, sh); return c;
}
const REF_ORIENTS = [0, 90, 180, 270].flatMap(rot => [{ rot, flip: false }, { rot, flip: true }]);
// Where a reference sits in this photo's frame (the default framing). Edge maps are compared, not brightness: the reference may be
// graded quite differently. Coarse: every orientation (90-degree turns, mirrored) and scale, by normalised correlation over
// positions (multi-scale template matching; window statistics from integral images). Fine, for the best three: position, scale and
// a straightening angle up to about 6 degrees, climbed on blurred and then on sharp edge maps (the role of OpenCV's ECC refinement
// in darktable's LUT generator; SIFT + homography in imalign). -> { o, P: {cx, cy, sc, th}, Tw, Th, W2, H2, score } or null
function locateReference(im, bm) {
  const base = clone(defaultsFor(im)), G = geometry(base.geo, im.fullW, im.fullH);
  renderer.setCurveLUT(curveLUTFor(base)); const U = uniformsFromParams(base, im, {}); U.showMask = -1; U.clipWarn = 0;
  let r0, r2; try { r0 = renderer.readSmall(U, G, 128, 'loc'); r2 = renderer.readSmall(U, G, 320, 'loc'); } finally { renderer.setCurveLUT(curveLUTFor(im.params)); }
  const W = r0.w, H = r0.h, A = blurBox(lumGrad(r0.px, W, H), W, H, 1), I1 = new Float64Array((W + 1) * (H + 1)), I2 = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = A[y * W + x], k = (y + 1) * (W + 1) + x + 1; I1[k] = v + I1[k - 1] + I1[k - W - 1] - I1[k - W - 2]; I2[k] = v * v + I2[k - 1] + I2[k - W - 1] - I2[k - W - 2]; }
  const box = (I, x, y, w, h) => I[(y + h) * (W + 1) + x + w] - I[y * (W + 1) + x + w] - I[(y + h) * (W + 1) + x] + I[y * (W + 1) + x];
  const edges = (o, w, h, blur) => { const t = lumGrad(refOriented(bm, o, w, h).getContext('2d').getImageData(0, 0, w, h).data, w, h); return blur ? blurBox(t, w, h, blur) : t; };
  const cands = [];
  for (const o of REF_ORIENTS) {
    const ar = o.rot % 180 ? bm.width / bm.height : bm.height / bm.width; let best = null; // ar: the oriented reference's height / width
    for (let s = Math.min(1, H / (W * ar)); ; s *= 0.92) {
      const w = Math.round(W * s), h = Math.round(w * ar); if (w < 20 || h < 14 || w * h < 0.06 * W * H) break; if (w > W || h > H) continue;
      const t = edges(o, w, h, 1); let m = 0; for (const v of t) m += v; m /= t.length; let ts = 0; for (let i = 0; i < t.length; i++) { t[i] -= m; ts += t[i] * t[i]; }
      const step = Math.max(1, Math.round(Math.min(w, h) / 12)), n = w * h;
      for (let y0 = 0; y0 <= H - h; y0 += step) for (let x0 = 0; x0 <= W - w; x0 += step) {
        let c = 0; for (let y = 0; y < h; y++) { const ro = (y0 + y) * W + x0, to = y * w; for (let x = 0; x < w; x++) c += A[ro + x] * t[to + x]; }
        const mm = box(I1, x0, y0, w, h) / n, v = box(I2, x0, y0, w, h) - n * mm * mm, sc = c / Math.sqrt(Math.max(v, 1e-9) * Math.max(ts, 1e-9));
        if (!best || sc > best.score) best = { score: sc, x: x0, y: y0, w, h, o, ar };
      }
    }
    if (best) cands.push(best);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.score - a.score);
  const W2 = r2.w, H2 = r2.h, A2 = lumGrad(r2.px, W2, H2), A2b = blurBox(A2, W2, H2, 2), k2 = W2 / W;
  let out = null;
  for (const c of cands.slice(0, 3)) {
    const Tw = Math.max(24, Math.min(240, Math.round(c.w * k2))), Th = Math.max(16, Math.round(Tw * c.ar)), T = edges(c.o, Tw, Th, 0), Tb = blurBox(T, Tw, Th, 2);
    const ncc = (E, T, P, st) => {
      const ca = Math.cos(P.th), sa = Math.sin(P.th); let n = 0, tot = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let v = 0; v < Th; v += st) for (let u = 0; u < Tw; u += st) {
        tot++; const du = (u + 0.5 - Tw / 2) * P.sc, dv = (v + 0.5 - Th / 2) * P.sc, x = P.cx + ca * du - sa * dv - 0.5, y = P.cy + sa * du + ca * dv - 0.5;
        if (!(x >= 0 && y >= 0 && x < W2 - 1 && y < H2 - 1)) continue;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * W2 + x0;
        const a = (E[i] * (1 - fx) + E[i + 1] * fx) * (1 - fy) + (E[i + W2] * (1 - fx) + E[i + W2 + 1] * fx) * fy, t = T[v * Tw + u];
        n++; sx += a; sy += t; sxx += a * a; syy += t * t; sxy += a * t;
      }
      if (n < 0.85 * tot) return -1; // the reference has to lie (almost) inside our frame
      return (sxy - sx * sy / n) / Math.sqrt(Math.max((sxx - sx * sx / n) * (syy - sy * sy / n), 1e-12));
    };
    const climb = (E, T, P, st, stride, minPos) => {
      let best = ncc(E, T, P, stride); st = Object.assign({}, st);
      for (let it = 0; it < 80; it++) {
        let moved = false;
        for (const k of ['cx', 'cy', 'sc', 'th']) for (const d of [1, -1]) { const Q = Object.assign({}, P); Q[k] += d * st[k] * (k === 'sc' ? P.sc : 1); const s = ncc(E, T, Q, stride); if (s > best) { best = s; P = Q; moved = true; } }
        if (!moved) { for (const k in st) st[k] /= 2; if (st.cx < minPos) break; }
      }
      return P;
    };
    let P = { cx: (c.x + c.w / 2) * k2, cy: (c.y + c.h / 2) * k2, sc: c.w * k2 / Tw, th: 0 }, bt = -2;
    for (let d = -6; d <= 6; d += 1.5) { const Q = Object.assign({}, P, { th: d * Math.PI / 180 }), s = ncc(A2b, Tb, Q, 2); if (s > bt) { bt = s; P = Q; } }
    P = climb(A2b, Tb, P, { cx: 2, cy: 2, sc: 0.02, th: 0.6 * Math.PI / 180 }, 2, 0.4);
    P = climb(A2, T, P, { cx: 0.75, cy: 0.75, sc: 0.006, th: 0.2 * Math.PI / 180 }, 1, 0.1);
    const score = ncc(A2, T, P, 1);
    if (!out || score > out.score) out = { o: c.o, P, Tw, Th, W2, H2, score, coarse: c.score };
  }
  return out;
}
// The reference resampled into our frame's axes, over the largest upright rectangle it covers (with the same aspect ratio), and that
// rectangle as a crop of our default framing -> { crop, canvas }. (darktable's LUT generator likewise warps the JPEG onto the RAW.)
function referenceTarget(bm, loc) {
  const { P, Tw, Th, W2, H2 } = loc, wr = Tw * P.sc, hr = Th * P.sc, a = Math.abs(P.th), f = 1 / (Math.cos(a) + Math.max(wr / hr, hr / wr) * Math.sin(a));
  const x0 = Math.max(0, P.cx - f * wr / 2), y0 = Math.max(0, P.cy - f * hr / 2), x1 = Math.min(W2, P.cx + f * wr / 2), y1 = Math.min(H2, P.cy + f * hr / 2);
  const ow = loc.o.rot % 180 ? bm.height : bm.width, oh = loc.o.rot % 180 ? bm.width : bm.height, src = refOriented(bm, loc.o, ow, oh);
  const cw = 768, ch = Math.max(16, Math.round(cw * (y1 - y0) / (x1 - x0))), c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high';
  g.scale(cw / (x1 - x0), ch / (y1 - y0)); g.translate(P.cx - x0, P.cy - y0); g.rotate(P.th); g.scale(P.sc * Tw / ow, P.sc * Tw / ow); g.translate(-ow / 2, -oh / 2); g.drawImage(src, 0, 0);
  return { crop: { x: x0 / W2, y: y0 / H2, w: (x1 - x0) / W2, h: (y1 - y0) / H2 }, canvas: c };
}
// the reference's framing as this photo's crop and straightening (our straightening zooms in to keep the corners filled, so a crop
// reaching past that is pulled inside)
function geoFromRef(im, loc) {
  const g = clone(defaultsFor(im).geo), G = geometry(g, im.fullW, im.fullH), Wr = G.Wr, Hr = G.Hr, k = Wr / loc.W2, th = loc.P.th, a = Math.abs(th);
  const t = 1 / (Math.cos(a) + (Math.max(Wr, Hr) / Math.min(Wr, Hr)) * Math.sin(a)), C = [Wr / 2, Hr / 2], dx = loc.P.cx * k - C[0], dy = loc.P.cy * k - C[1];
  const ca = Math.cos(-th), sa = Math.sin(-th), pc = [C[0] + (ca * dx - sa * dy) / t, C[1] + (sa * dx + ca * dy) / t];
  const cw = Math.min(1, loc.Tw * loc.P.sc * k / (t * Wr)), ch = Math.min(1, loc.Th * loc.P.sc * k / (t * Hr));
  g.angle = Math.round(th * 180 / Math.PI * 100) / 100; g.crop = { x: clamp(pc[0] / Wr - cw / 2, 0, 1 - cw), y: clamp(pc[1] / Hr - ch / 2, 0, 1 - ch), w: cw, h: ch }; g.aspect = 'free';
  return g;
}
// The reference's tone curve, from cells that pair up (after the sliders; the colour LUT takes what is left). Axis: the curve's,
// perceptual luminance Y^(1/2.2) (enc() in the shader). Per bin of our level the weighted median of the reference's, made monotone
// (pool adjacent violators), at most 8 points. null when it stays within 1.5 % of the identity.
function curveFromPairs(A, B) {
  const lin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const lev = (rgb, i) => Math.pow(Math.max(0, 0.2126 * lin(rgb[i * 3]) + 0.7152 * lin(rgb[i * 3 + 1]) + 0.0722 * lin(rgb[i * 3 + 2])), 1 / 2.2);
  const NB = 20, bins = Array.from({ length: NB }, () => []);
  for (let i = 0; i < A.sd.length; i++) {
    if (A.clip[i] > 0.2) continue;
    const w = Math.exp(-(A.sd[i] * A.sd[i] + B.sd[i] * B.sd[i]) / (2 * 0.05 * 0.05)); if (w < 0.05) continue;
    const x = lev(A.rgb, i); bins[Math.min(NB - 1, (x * NB) | 0)].push([lev(B.rgb, i), w, x]);
  }
  const st = [];
  for (const a of bins) {
    let W = 0, X = 0; for (const [, w, x] of a) { W += w; X += w * x; } if (W < 2) continue;
    a.sort((p, q) => p[0] - q[0]); let c = 0, med = a[a.length - 1][0]; for (const [y, w] of a) { c += w; if (c >= W / 2) { med = y; break; } }
    st.push({ x: X, y: med * W, w: W });
    while (st.length > 1 && st[st.length - 2].y / st[st.length - 2].w > st[st.length - 1].y / st[st.length - 1].w) { const b = st.pop(), p = st[st.length - 1]; p.x += b.x; p.y += b.y; p.w += b.w; }
  }
  let pts = st.map(s => [s.x / s.w, s.y / s.w]).filter(([x]) => x > 0.03 && x < 0.97);
  if (pts.length < 3 || pts[pts.length - 1][0] - pts[0][0] < 0.3) return null;
  if (pts.length > 8) { const x0 = pts[0][0], x1 = pts[pts.length - 1][0], sel = []; for (let k = 0; k < 8; k++) { const t = x0 + (x1 - x0) * k / 7; let b = pts[0]; for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(b[0] - t)) b = p; if (!sel.includes(b)) sel.push(b); } pts = sel; }
  const n = pts.length, sl = (i, j) => clamp((pts[j][1] - pts[i][1]) / Math.max(pts[j][0] - pts[i][0], 1e-3), 0.2, 4);
  const y0 = clamp(pts[0][1] - pts[0][0] * sl(0, 1), 0, 0.35), y1 = clamp(pts[n - 1][1] + (1 - pts[n - 1][0]) * sl(n - 2, n - 1), 0.6, 1);
  const out = [[0, y0], ...pts, [1, y1]];
  if (Math.max(...out.map(([x, y]) => Math.abs(y - x))) < 0.015) return null;
  return out.map(([x, y]) => [+x.toFixed(3), +clamp(y, 0, 1).toFixed(3)]);
}
function lutAt(L, N, r, g, b) { // trilinear lookup in a fitted LUT (layout as fitCamLUT's output)
  const M = N - 1, p = [r, g, b].map(v => Math.min(M - 1e-6, Math.max(0, v * M))), q = p.map(v => v | 0), f = p.map((v, j) => v - q[j]), o = [0, 0, 0];
  for (let c = 0; c < 8; c++) { const dr = c & 1, dg = (c >> 1) & 1, db = c >> 2, w = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]), k = ((q[2] + db) * N + q[1] + dg) * N + q[0] + dr; o[0] += w * L[k * 3]; o[1] += w * L[k * 3 + 1]; o[2] += w * L[k * 3 + 2]; }
  return o;
}
// The reference's colour LUT, with its smoothing chosen by cross-validation (as chromapair chooses its model): four folds of
// 8x8-cell blocks are held out in turn and the smoothing that predicts them best is kept. When no smoothing beats "no LUT" on the
// held-out cells by 3 %, there is no LUT: it would only learn the noise of this pair.
function fitCamLUTCV(A, B, gw, N, total, cap, info) {
  const n = A.sd.length, w = camLutWeights(A, B), fold = new Uint8Array(n);
  for (let i = 0; i < n; i++) fold[i] = (((i % gw) >> 3) & 1) + 2 * ((((i / gw) | 0) >> 3) & 1);
  const res = []; let best = null;
  for (const lam of [0.5, 2, 6]) {
    let E = 0, E0 = 0;
    for (let f = 0; f < 4; f++) {
      const skip = fold.map(v => v === f ? 1 : 0), L = fitCamLUT(A, B, N, lam, total, { cap, skip });
      for (let i = 0; i < n; i++) {
        if (fold[i] !== f || !(w[i] > 1e-3)) continue; const j = i * 3, o = lutAt(L, N, A.rgb[j], A.rgb[j + 1], A.rgb[j + 2]);
        E += w[i] * Math.hypot(B.rgb[j] - o[0], B.rgb[j + 1] - o[1], B.rgb[j + 2] - o[2]); E0 += w[i] * Math.hypot(B.rgb[j] - A.rgb[j], B.rgb[j + 1] - A.rgb[j + 1], B.rgb[j + 2] - A.rgb[j + 2]);
      }
    }
    res.push([lam, +(E / Math.max(E0, 1e-9)).toFixed(3)]); if (!best || E < best.E) best = { lam, E, E0 };
  }
  if (info) info.lutCV = res;
  if (!best || !(best.E < 0.97 * best.E0)) return null;
  return fitCamLUT(A, B, N, best.lam, total, { cap });
}
// statistics for matching a style: a 256-level histogram on the curve's axis (perceptual luminance), the tint of near-neutral pixels in
// shadows / mid-tones / highlights (a grade shows in the neutrals; coloured objects differ with the content), the median chroma, the
// share of coloured pixels, and per HSL band the mean hue, chroma and lightness of its colours
function styleStats(px, w = 0, h = 0) { // with w, h also vig: how much darker the frame's edges are than its centre (EV)
  let eY = 0, eN = 0, cY = 0, cN = 0;
  const n = px.length >> 2, step = Math.max(1, Math.floor(n / 60000)), Cs = [], hist = new Float64Array(256);
  const zones = [0, 1, 2].map(() => ({ a: 0, b: 0, n: 0 })), bands = Array.from({ length: 8 }, () => ({ w: 0, x: 0, y: 0, C: 0, L: 0 }));
  let cnt = 0, colour = 0;
  for (let j = 0; j < n; j += step) {
    const i = j * 4, r = srgbToLin(px[i]), g = srgbToLin(px[i + 1]), b = srgbToLin(px[i + 2]), [L, A, B] = linToOklab(r, g, b), C = Math.hypot(A, B); cnt++;
    if (w) { const d = Math.hypot((j % w + 0.5) / w - 0.5, (((j / w) | 0) + 0.5) / h - 0.5) / 0.7071, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b; if (d > 0.72) { eY += Y; eN++; } else if (d < 0.4) { cY += Y; cN++; } }
    hist[Math.min(255, (Math.pow(Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b), 1 / 2.2) * 256) | 0)]++;
    if (C < 0.04) { const z = zones[L < 0.4 ? 0 : L < 0.7 ? 1 : 2]; z.a += A; z.b += B; z.n++; }
    if (C > 0.015) Cs.push(C);
    if (C > 0.03) { colour++; const h = (Math.atan2(B, A) * 180 / Math.PI + 360) % 360; for (let k = 0; k < 8; k++) { const w = hslBandW(h, k); if (w < 0.05) continue; const Q = bands[k]; Q.w += w; Q.x += w * A / C; Q.y += w * B / C; Q.C += w * C; Q.L += w * L; } }
  }
  Cs.sort((p, q) => p - q);
  for (const z of zones) if (z.n) { z.a /= z.n; z.b /= z.n; }
  for (const Q of bands) if (Q.w) { Q.h = (Math.atan2(Q.y, Q.x) * 180 / Math.PI + 360) % 360; Q.C /= Q.w; Q.L /= Q.w; Q.f = Q.w / cnt; }
  let dark = 0; for (let i = 0; i < 26; i++) dark += hist[i];
  return { vig: eN && cN ? Math.log2((eY / eN + 0.002) / (cY / cN + 0.002)) : null, dark: dark / Math.max(cnt, 1), hist, zones, cMed: Cs.length ? Cs[Cs.length >> 1] : 0, colour: colour / Math.max(cnt, 1), bands };
}
// RawTherapee's auto-matched tone curve (histmatching.cc), adapted to two different photos: each of our levels goes to the reference
// level with the same cumulative share; 8 points across the range our image covers (1 %..99 %), slopes kept within 0.3..3, and points in
// the upper half that would make the curve sag dropped (RawTherapee expects an S: no dips below the chord near the top). Content differs
// between two photos (a dark street is not a bright beach), so the curve moves 80 % of the way, and the whole move is scaled down when the mid-tones would shift more than 0.25.
function cdfCurve(oH, rH, cap = 0.25) {
  const cdf = h => { const c = new Float64Array(256); let s = 0; for (let i = 0; i < 256; i++) { s += h[i]; c[i] = s; } if (s > 0) for (let i = 0; i < 256; i++) c[i] /= s; return c; };
  const co = cdf(oH), cr = cdf(rH), share = i => i ? (co[i - 1] + co[i]) / 2 : co[0] / 2;
  const inv = t => { let j = 0; while (j < 255 && cr[j] < t) j++; const lo = j ? cr[j - 1] : 0; return (j + clamp(cr[j] > lo ? (t - lo) / (cr[j] - lo) : 0.5, 0, 1)) / 256; };
  const at = t => { let i = 0; while (i < 255 && co[i] < t) i++; return i; };
  const i0 = at(0.01), i1 = Math.min(255, Math.max(i0 + 12, at(0.99))), im = at(0.5), amt = 0.8;
  const dm = (inv(share(im)) - (im + 0.5) / 256) * amt, f = Math.abs(dm) > cap ? cap / Math.abs(dm) : 1;
  let pts = [];
  for (let k = 0; k < 8; k++) { const i = Math.round(i0 + (i1 - i0) * k / 7), x = (i + 0.5) / 256; if (pts.length && x - pts[pts.length - 1][0] < 0.02) continue; pts.push([x, x + (inv(share(i)) - x) * amt * f]); }
  if (pts.length < 2) return null;
  for (let i = 1; i < pts.length; i++) { const dx = pts[i][0] - pts[i - 1][0]; pts[i][1] = pts[i - 1][1] + dx * clamp((pts[i][1] - pts[i - 1][1]) / dx, 0.3, 3); }
  const n = pts.length, s0 = (pts[1][1] - pts[0][1]) / (pts[1][0] - pts[0][0]), s1 = (pts[n - 1][1] - pts[n - 2][1]) / (pts[n - 1][0] - pts[n - 2][0]);
  pts = [[0, clamp(pts[0][1] - pts[0][0] * s0, 0, 0.3)], ...pts, [1, clamp(pts[n - 1][1] + (1 - pts[n - 1][0]) * s1, 0.7, 1)]];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < pts.length - 1; i++) { if (pts[i][0] < 0.5) continue; const [xa, ya] = pts[i - 1], [xb, yb] = pts[i + 1]; if (pts[i][1] < ya + (pts[i][0] - xa) / (xb - xa) * (yb - ya) - 1e-4) { pts.splice(i, 1); changed = true; break; } }
  }
  return pts.map(([x, y]) => [+x.toFixed(3), +clamp(y, 0, 1).toFixed(3)]);
}
let OK_HUE_INV = null;
function hueFromOk(rad) { // RGB hue in degrees whose OkLab direction is rad (inverse of okHueRad)
  if (!OK_HUE_INV) OK_HUE_INV = Array.from({ length: 360 }, (_, d) => okHueRad(d));
  let best = 0, bd = 9; for (let d = 0; d < 360; d++) { const e = Math.abs(Math.atan2(Math.sin(rad - OK_HUE_INV[d]), Math.cos(rad - OK_HUE_INV[d]))); if (e < bd) { bd = e; best = d; } }
  return best;
}
// A different photo: its style, as sliders, in the order color-matcher's HM-MKL-HM uses - tone (cdfCurve), then colour in three
// measured rounds (colour grading from the neutral tint per zone, saturation from the median chroma, the HSL bands present in both
// photos), each damped and limited so content differences cannot run away, then the tone again with the colour in place.
// A black-and-white reference turns on 黑白 (its tint still goes to the grading).
function refStyle(bm) { // a reference photo's style statistics (small, kept to apply the same style to other photos)
  const c = document.createElement('canvas'), k = Math.min(1, 256 / Math.max(bm.width, bm.height)); c.width = Math.max(8, Math.round(bm.width * k)); c.height = Math.max(8, Math.round(bm.height * k));
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0, c.width, c.height); return styleStats(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}
function matchStyle(im, src) {
  const ref = src.hist ? src : refStyle(src);
  const P = clone(im.params); for (const key of ['curves', 'pcurve', 'grade', 'film', 'bw', 'bwmix']) P[key] = clone(DEFAULTS[key]); P.hsl = zeroHSL(); P.saturation = 0; P.vibrance = 0;
  const mono = ref.colour < 0.01 && ref.cMed < 0.02; if (mono) P.bw = true;
  const G = geometry(P.geo, im.fullW, im.fullH);
  const measure = p => { renderer.setCurveLUT(curveLUTFor(p)); const U = uniformsFromParams(p, im, {}); U.showMask = -1; U.clipWarn = 0; const r = renderer.readSmall(U, G, 256, 'style'); return styleStats(r.px, r.w, r.h); };
  const tone = () => { const q = clone(P); q.curves = clone(DEFAULTS.curves); const pts = cdfCurve(measure(q).hist, ref.hist, 0.25 + 0.15 * (ref.dark || 0)); if (pts) P.curves.rgb = pts; }; // a low-key reference may go darker
  try {
    tone();
    // dark edges around a bright centre (a low-key picture, a vignette): the creative vignette, measured, 70 % of the way, only darkening
    if (ref.vig != null) for (let it = 0; it < 3; it++) { const m = measure(P), d = (ref.vig - m.vig) * 0.7; if (m.vig == null || (it === 0 && d > -0.3)) break; if (it === 0) P.vignette = 0; P.vignette = Math.round(clamp(P.vignette + d * 30, -80, 0)); }
    for (let it = 0; it < 3; it++) {
      const m = measure(P);
      for (const [key, z] of [['s', 0], ['m', 1], ['h', 2]]) {
        const R = ref.zones[z], O = m.zones[z]; if (R.n < 40 || O.n < 40) continue;
        const gz = P.grade[key], ang = okHueRad(gz.h || 0), mag = (gz.s || 0) / 100 * 0.12;
        const va = Math.cos(ang) * mag + (R.a - O.a) * 0.8, vb = Math.sin(ang) * mag + (R.b - O.b) * 0.8;
        P.grade[key] = { h: hueFromOk(Math.atan2(vb, va)), s: Math.round(clamp(Math.hypot(va, vb) / 0.12 * 100, 0, 60)), l: 0 };
      }
      if (mono) continue;
      if (ref.cMed > 0 && m.cMed > 0) P.saturation = Math.round(clamp(((1 + P.saturation / 100) * Math.pow(ref.cMed / m.cMed, 0.8) - 1) * 100, -60, 60));
      for (let b = 0; b < 8; b++) {
        const R = ref.bands[b], O = m.bands[b]; if (!(R.f > 0.02 && O.f > 0.02)) continue;
        P.hsl.h[b] = Math.round(clamp(P.hsl.h[b] + ((((R.h - O.h + 540) % 360) - 180) / 45 * 100 * 0.6), -40, 40));
        P.hsl.s[b] = Math.round(clamp(((1 + P.hsl.s[b] / 100) * Math.pow(R.C / O.C, 0.7) - 1) * 100, -50, 50));
        P.hsl.l[b] = Math.round(clamp(P.hsl.l[b] + (R.L - O.L) / 0.18 * 100 * 0.3, -25, 25));
      }
    }
    tone();
  } finally { renderer.setCurveLUT(curveLUTFor(im.params)); }
  return P;
}
// 「參考照片」: the same picture - found anywhere in the frame, also cropped, straightened, turned or mirrored - is matched cell by cell:
// tone sliders, then its tone curve, then the colour LUT (「色彩對齊」), as for the camera's own JPEG. Any other picture gives its style
// as sliders. An undoable edit either way. -> { same, loc, info } or null
async function applyReference(im, file) {
  let bm, small;
  try { bm = await createImageBitmap(file); } catch (e) { toast('讀不了這個檔案（這個瀏覽器不支援 HEIC 的話，請先轉成 JPG）', 5000, { kind: 'err' }); return null; }
  try {
    const k = Math.min(1, 1024 / Math.max(bm.width, bm.height));
    small = k < 1 ? await createImageBitmap(bm, { resizeWidth: Math.round(bm.width * k), resizeHeight: Math.round(bm.height * k), resizeQuality: 'high' }) : bm;
    if (CUR() !== im) return null;
    const loc = locateReference(im, small);
    applyReference.last = loc && { score: +loc.score.toFixed(3), coarse: +loc.coarse.toFixed(3), o: loc.o, angle: +(loc.P.th * 180 / Math.PI).toFixed(2) };
    if (loc && loc.score > REF_SAME) {
      const tg = referenceTarget(small, loc);
      const vals = await fitCameraLook(im, null, () => CUR() !== im, { target: tg.canvas, crop: tg.crop }); if (CUR() !== im) return null;
      if (vals) {
        const keep = ['geo', 'masks', 'spots', 'sharpen', 'sharpenRadius', 'sharpenMask', 'nrLum', 'nrColor'], np = mergeLook(clone(defaultsFor(im)), vals);
        for (const key of keep) np[key] = clone(im.params[key]);
        np.lens = Object.assign({}, im.params.lens, { manVig: (vals.lens && vals.lens.manVig) || 0 });
        np.lutRef = ''; np.camColor = 0;
        if (vals._lut) { const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); await saveRefLut(id, vals._lut); np.lutRef = id; np.camColor = 100; }
        if (CUR() !== im) return null;
        im.params = np; im.presetId = null; refreshAll(); commit();
        return { same: true, loc, tg, info: fitCameraLook.last };
      }
    }
    const ref = refStyle(small); im.params = matchStyle(im, ref); im.presetId = null; refreshAll(); commit();
    return { same: false, loc, ref };
  } finally { if (small && small !== bm) small.close(); bm.close(); }
}
async function referenceJpegButton() {
  const im = CUR(); if (!im || !state.previewData || state.previewData.imId !== im.id) return;
  const file = await pickFile('image/*'); if (!file || CUR() !== im) return;
  status('比對參考照片…'); let r; try { r = await applyReference(im, file); } finally { status(''); }
  if (!r || CUR() !== im) return;
  if (r.same) {
    const c = r.tg.crop, moved = c.w * c.h < 0.9 || Math.abs(r.loc.P.th) > 0.004 || r.loc.o.rot || r.loc.o.flip;
    const info = r.info || {}, lut = im.params.lutRef ? '；「參考照片強度」控制顏色貼合的程度' : '';
    toast(`同一張照片${moved ? '（已找出它在畫面中的位置與角度）' : ''}：已對齊它的色調${info.curve ? '、曲線' : ''}${lut}`, 7000, { kind: 'ok', action: moved && !r.loc.o.flip && !r.loc.o.rot
      ? { label: '套用同樣裁切', fn: () => { if (CUR() !== im) return; im.params.geo = geoFromRef(im, r.loc); refreshAll(); fitView(); commit(); } }
      : { label: '復原', fn: undo } });
  } else toast('不同的照片：已把它的色調風格換成滑桿（曲線、色調分級、飽和度、HSL），可以再自行調整', 9000, { kind: 'ok', action: images.length > 1 ? { label: '套用到全部照片', fn: () => styleToAll(r.ref) } : { label: '復原', fn: undo } });
}
// the same reference style on every other open photo: each one is opened and measured, so it gets its own slider values
async function styleToAll(ref) {
  const start = cur; let n = 1;
  for (let i = 0; i < images.length; i++) {
    if (i === start) continue;
    await selectImage(i); const im = images[i];
    if (CUR() !== im || !state.previewData || state.previewData.imId !== im.id) continue; // could not be opened
    status(`套用參考風格 ${n + 1}／${images.length}…`);
    im.params = matchStyle(im, ref); im.presetId = null; refreshAll(); commit(); n++;
  }
  await selectImage(start); status('');
  toast(`已把參考風格套用到 ${n} 張照片（每張依自己的內容各別調整）`, 6000, { kind: 'ok' });
}
function camLookToast(im) {
  if (camLookToast.shown) return; camLookToast.shown = true;
  const ls = lookLines(im).map(t => t.replace(/（[^）]*）$/, '')), brief = ls.slice(0, 3).join('；') + (ls.length > 3 ? ` 等 ${ls.length} 項` : '');
  const msg = (im.lookSrc === 'camera' ? `已套用相機寫入的設定（${camSettingsName(im)}）` : '已從相機 JPEG 的色調開始') + (brief ? '：' + brief + '。完整清單在「光線」最上面' : '；這些滑桿歸零就是原始 RAW');
  toast(msg, 8000, { kind: 'ok', action: { label: '改用原始', fn: () => { if (CUR() !== im) return; clearCameraLook(im.params, im); im.presetId = null; refreshAll(); commit(); } } });
}

// ---------- uniforms ----------
// im (optional) supplies the lens metadata and image size; opts.export disables the on-screen mask overlay.
function uniformsFromParams(p, im, opts = {}) {
  const U = baseUniforms(profileParams(p));
  U.baseTone = im && !(im.file && im.file._isImage) && p.profile !== 'flat' ? 1 : 0; // display-referred JPEG/HEIC get no base tone
  if (im) { const L = lensFor(im, p.lens || DEFAULTS.lens); U.lensOn = L.on; U.lens = L.table; U.defringe = ((p.lens && p.lens.defringe) || 0) / 100; }
  packMasks(U, p.masks || []);
  { const pcs = (p.pointColors || []).slice(0, 4); U.nPC = pcs.length; if (pcs.length) { U.pcA = new Float32Array(16); U.pcB = new Float32Array(16);
    pcs.forEach((q, i) => { U.pcA.set([q.L, q.a, q.b, 0.03 + (q.range ?? 40) / 100 * 0.25], i * 4); U.pcB.set([(q.hue || 0) / 100, (q.sat || 0) / 100, (q.lum || 0) / 100, 0], i * 4); }); } }
  U.camLutAmt = (p.camColor || 0) / 100;
  { const f = p.film; if (f && f.id && f.amount > 0) { U.lutId = f.id; U.lutAmt = f.amount / 100; if (filmLUTState !== 'ready') loadFilmLUTs(); } }
  U.showMask = (!opts.export && im && im === CUR() && state.tab === 'local' && state.showMask && state.maskSel >= 0 && state.maskSel < U.nMasks) ? state.maskSel : -1;
  U.clipWarn = !opts.export && im && im === CUR() && state.clipWarn ? 1 : 0;
  return U;
}
// Colour-grading hue sliders use ordinary RGB hue (0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta, as drawn on
// the slider and as in Lightroom). The shader works in OkLab, so convert to the OkLab hue angle of that RGB colour.
const OK_HUE = (() => {
  const lin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const t = [];
  for (let i = 0; i < 360; i++) {
    const h = i / 60, x = 1 - Math.abs(h % 2 - 1); const [r, g, b] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, Bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    const n = Math.hypot(A, Bb); t.push([A / n, Bb / n]);
  }
  return t;
})();
function okHueRad(deg) { // interpolate unit vectors so the 359 -> 0 wrap is smooth
  const d = ((deg % 360) + 360) % 360, i = Math.floor(d), f = d - i, a = OK_HUE[i], b = OK_HUE[(i + 1) % 360];
  return Math.atan2(a[1] + (b[1] - a[1]) * f, a[0] + (b[0] - a[0]) * f);
}
function glowUniforms(g) {
  const s = glowStyle(g.style), range = g.range ?? 25;
  // threshold from Range: 0 = only the brightest highlights (about white), 100 = from about 2.5 EV under middle grey. Mist filters
  // scatter all the light (a tiny threshold keeps the soft step well defined).
  const thr = s.kind === 'mist' ? 1e-4 : 0.9 * Math.pow(2, -range / 100 * 4.5) * (s.thrMul || 1);
  return { glowOn: g.amount > 0, glowA: [g.amount / 100, s.id, (g.warmth || 0) / 100, thr], glowP: { style: s.id, key: s.k, kind: s.kind, thr, spread: g.spread ?? 50, warmth: g.warmth || 0, dir: g.dir || 0, soft: g.soft ?? 30 } };
}
function baseUniforms(p) {
  const t = p.temp / 100, ti = p.tint / 100;
  let wb = [1 + 0.45 * t, 1 - 0.25 * ti, 1 - 0.45 * t]; wb = wb.map(v => Math.max(0.05, v));
  const L = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2]; wb = wb.map(v => v / L);
  const g = r => { const a = okHueRad(r.h || 0), s = (r.s || 0) / 100 * 0.12; return [(r.l || 0) / 100 * 0.15, s * Math.cos(a), s * Math.sin(a)]; };
  const hsl = []; for (let i = 0; i < 8; i++) hsl.push(p.hsl.h[i] / 100, p.hsl.s[i] / 100, p.hsl.l[i] / 100);
  return {
    exposure: Math.pow(2, p.exposure), wb,
    contrast: p.contrast / 100, highlights: p.highlights / 100, shadows: p.shadows / 100, whites: p.whites / 100, blacks: p.blacks / 100,
    // D-Lighting: base contrast around middle grey reduced by up to 60 % (100), highlights at half that
    dl: [(p.dlighting || 0) / 100 * 0.6, 0.5, 0, 0],
    ...glowUniforms(p.glow || DEFAULTS.glow),
    vibrance: p.vibrance / 100, saturation: p.saturation / 100, hsl, bw: p.bw ? 1 : 0, bwmix: p.bwmix.map(v => v / 100),
    gradeS: g(p.grade.s), gradeM: g(p.grade.m), gradeH: g(p.grade.h), gradeBalance: p.grade.balance / 100,
    clarity: p.clarity / 100, dehaze: p.dehaze / 100, texture: p.texture / 100,
    sharpen: [p.sharpen / 100, p.sharpenRadius], nr: [p.nrLum / 100, p.nrColor / 100],
    vignette: [p.vignette / 100, p.vigMid / 100, p.vigFeather / 100], grain: [p.grain / 100, p.grainSize / 100], fade: p.fade / 100,
    gradeG: g(p.grade.g || {}), gradeBlend: (p.grade.blend ?? 50) / 100,
    calib: calibMatrix(p.calib), shadowTint: ((p.calib && p.calib.shadow) || 0) / 100,
    vig2: [(p.vigRound || 0) / 100, (p.vigHi || 0) / 100], grainRough: (p.grainRough ?? 50) / 100, sharpMask: (p.sharpenMask || 0) / 100,
  };
}
const DEFAULT_U = uniformsFromParams(defaultParams());

// ---------- UI schema ----------
const fmt = { ev: v => (v > 0 ? '+' : '') + v.toFixed(2), int: v => (v > 0 ? '+' : '') + Math.round(v), pos: v => Math.round(v), dec: v => v.toFixed(1), deg: v => Math.round(v) + '°' };
const TABS = [
  { id: 'light', name: '光線' }, { id: 'color', name: '顏色' }, { id: 'hsl', name: 'HSL' }, { id: 'curve', name: '曲線' }, { id: 'grade', name: '色調' },
  { id: 'local', name: '局部' }, { id: 'heal', name: '修復' }, { id: 'fx', name: '效果' }, { id: 'detail', name: '細節' }, { id: 'lens', name: '鏡頭' }, { id: 'crop', name: '裁切' }, { id: 'presets', name: '預設' }, { id: 'info', name: '資訊' },
];
const SL = {
  light: [['exposure', '曝光', -5, 5, 0.01, fmt.ev], ['contrast', '對比', -100, 100, 1, fmt.int], ['highlights', '亮部', -100, 100, 1, fmt.int], ['shadows', '暗部', -100, 100, 1, fmt.int], ['whites', '白色', -100, 100, 1, fmt.int], ['blacks', '黑色', -100, 100, 1, fmt.int], ['dlighting', '局部提亮（D-Lighting）', 0, 100, 1, fmt.pos]],
  color: [['temp', '色溫', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#3f78ff,#888,#ffb347)'], ['tint', '色調', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#4fd64f,#888,#ff5cc8)'], ['vibrance', '鮮豔度', -100, 100, 1, fmt.int], ['saturation', '飽和度', -100, 100, 1, fmt.int]],
  fx: [['clarity', '清晰度', -100, 100, 1, fmt.int], ['texture', '紋理', -100, 100, 1, fmt.int], ['dehaze', '去朦朧', -100, 100, 1, fmt.int], ['fade', '褪色（霧面）', 0, 100, 1, fmt.pos], ['vignette', '暈影', -100, 100, 1, fmt.int], ['vigMid', '暈影中點', 0, 100, 1, fmt.pos], ['vigFeather', '暈影羽化', 0, 100, 1, fmt.pos], ['vigRound', '暈影圓度', -100, 100, 1, fmt.int], ['vigHi', '亮部優先', 0, 100, 1, fmt.pos], ['grain', '顆粒', 0, 100, 1, fmt.pos], ['grainSize', '顆粒大小', 0, 100, 1, fmt.pos], ['grainRough', '顆粒粗糙度', 0, 100, 1, fmt.pos]],
  detail: [['sharpen', '銳利化', 0, 150, 1, fmt.pos], ['sharpenRadius', '銳利化半徑', 1, 3, 0.1, fmt.dec], ['sharpenMask', '銳利化遮色（只銳化邊緣）', 0, 100, 1, fmt.pos], ['nrLum', '明度降噪', 0, 100, 1, fmt.pos], ['nrColor', '色彩降噪', 0, 100, 1, fmt.pos]],
};
const sliders = new Map(); // path -> {update()}
const getPath = (o, path) => path.split('.').reduce((a, k) => a[k], o);
const setPath = (o, path, v) => { const ks = path.split('.'); const last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };

// Slider paths: 'M.xxx' -> active local mask, 'T.xxx' -> brush tool settings, otherwise image params.
function sliderTarget(path) {
  if (path.startsWith('M.')) return [activeMask(), path.slice(2), MASK_DEFAULTS];
  if (path.startsWith('T.')) return [state.tool, path.slice(2), TOOL_DEFAULTS];
  if (path.startsWith('PC.')) { const [, i, k] = path.split('.'); return [CUR() ? (CUR().params.pointColors || [])[+i] : null, k, PC_DEFAULTS]; }
  if (path.startsWith('S.')) { const s = CUR() && (CUR().params.spots || [])[healUI.sel]; return [s ? Object.assign({ size: 25 }, s) : null, path.slice(2), SPOT_DEFAULTS]; }
  return [CUR() ? CUR().params : null, path, defaultsFor(CUR())];
}
let lastScrollT = 0; document.addEventListener('scroll', () => { lastScrollT = Date.now(); }, { capture: true, passive: true }); // any panel scroll (sliders ignore the tap that stops it)
function makeSlider(path, label, min, max, step, format, grad) {
  // design-system slider: bipolar fill from 0 with a tick, relative drag (mouse: jump when pressed far from the knob),
  // double tap resets, tap the value to type it, keyboard (arrows, Shift = x10, Home/End, Backspace = reset), modified value in amber
  const [, sub0, defs] = sliderTarget(path); const def = getPath(defs, sub0);
  const root = el('div', { class: 'sl' + (grad ? ' colorful' : ''), style: grad ? `--grad:${grad}` : '', role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': String(min), 'aria-valuemax': String(max) });
  const lbl = el('span', { class: 'lbl' }, label), val = el('span', { class: 'val' });
  const track = el('div', { class: 'track' }), fill = el('div', { class: 'fill' }), knob = el('div', { class: 'knob' });
  const zero = min < def && def < max ? el('div', { class: 'zero' }) : null;
  if (zero) track.append(zero); track.append(fill, knob); root.append(lbl, val, track);
  const cur = () => { const [obj, sub] = sliderTarget(path); let v = def; try { if (obj) v = getPath(obj, sub) ?? def; } catch { } return v; };
  const update = () => {
    const v = cur(); val.textContent = format(v); val.classList.toggle('changed', Math.abs(v - def) > 1e-9);
    const t = (v - min) / (max - min), d = (def - min) / (max - min);
    knob.style.left = (t * 100) + '%'; fill.style.left = (Math.min(t, d) * 100) + '%'; fill.style.width = (Math.abs(t - d) * 100) + '%'; if (zero) zero.style.left = (d * 100) + '%';
    root.setAttribute('aria-valuenow', String(v)); root.setAttribute('aria-valuetext', format(v));
  };
  const put = (v, commitNow) => { v = clamp(Math.round(v / step) * step, min, max); setParam(path, +v.toFixed(4), commitNow); };
  // touch: nothing changes until the finger clearly moves sideways; a vertical move is left to the panel (touch-action: pan-y),
  // a single tap never changes the value (it is often just stopping a scroll). Mouse: press far from the knob jumps there.
  let drag = null, lastTap = null, lastClickT = 0, prevSide = 0;
  const side = v => Math.sign(Math.round((v - def) / step));
  const setFromClient = cx => { const r = track.getBoundingClientRect(); put(min + clamp((cx - r.left) / r.width, 0, 1) * (max - min), false); };
  const begin = e => { drag.on = true; drag.v = cur(); prevSide = side(drag.v); try { track.setPointerCapture(e.pointerId); } catch { } root.classList.add('dragging'); };
  track.addEventListener('pointerdown', e => {
    const [obj] = sliderTarget(path); if (!CUR() || !obj || drag) return;
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: Date.now(), mouse: e.pointerType === 'mouse', on: false };
    if (!drag.mouse) return;
    e.preventDefault();
    const now = Date.now(); if (now - lastClickT < 320) { lastClickT = 0; drag = null; setParam(path, def, true); return; } lastClickT = now; // double click resets
    const r = track.getBoundingClientRect(), kx = r.left + (cur() - min) / (max - min) * r.width;
    if (Math.abs(e.clientX - kx) > 16) setFromClient(e.clientX); // far from the knob: jump there, then drag relatively
    begin(e);
  });
  track.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.on) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { drag = null; return; } // scrolling the panel
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 2) return;
      begin(e);
    }
    const r = track.getBoundingClientRect(); const fine = e.shiftKey ? 0.25 : 1; put(drag.v + dx / r.width * (max - min) * fine, false);
    const sd = side(cur()); if (sd !== prevSide && navigator.vibrate) { try { navigator.vibrate(8); } catch { } } prevSide = sd; // light tick when crossing the default (Android)
  });
  track.addEventListener('touchmove', e => { if (drag && drag.on) e.preventDefault(); }, { passive: false }); // once dragging, the panel must not start scrolling (iOS)
  const end = (e, cancelled) => {
    if (!drag || e.pointerId !== drag.id) return; const d = drag; drag = null;
    if (d.on) { root.classList.remove('dragging'); commit(); return; }
    if (cancelled || d.mouse) return;
    // two quick taps on the same spot reset; ignored right after the panel scrolled (that tap only stops the scroll)
    const now = Date.now(); if (now - d.t0 > 300 || Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 10 || now - lastScrollT < 400) { lastTap = null; return; }
    if (lastTap && now - lastTap.t < 350 && Math.abs(e.clientX - lastTap.x) < 30) { lastTap = null; setParam(path, def, true); } else lastTap = { t: now, x: e.clientX };
  };
  track.addEventListener('pointerup', e => end(e, false)); track.addEventListener('pointercancel', e => end(e, true));
  lbl.addEventListener('dblclick', () => setParam(path, def, true));
  root.addEventListener('keydown', e => {
    if (e.target !== root) return; const k = e.key, m = e.shiftKey ? 10 : 1, v = cur();
    if (k === 'ArrowRight' || k === 'ArrowUp') put(v + step * m, true); else if (k === 'ArrowLeft' || k === 'ArrowDown') put(v - step * m, true);
    else if (k === 'Home') put(min, true); else if (k === 'End') put(max, true); else if (k === 'Backspace' || k === 'Delete') setParam(path, def, true); else return;
    e.preventDefault(); e.stopPropagation();
  });
  val.addEventListener('click', () => { // type a value
    const [obj] = sliderTarget(path); if (!CUR() || !obj) return;
    const inp = el('input', { class: 'valin', type: 'text', inputmode: 'decimal', value: String(+cur().toFixed(4)) }); val.replaceWith(inp); inp.focus(); inp.select();
    let done = false; const fin = ok => { if (done) return; done = true; if (ok) { const n = parseFloat(String(inp.value).replace(/[^\d.+-]/g, '')); if (isFinite(n)) put(n, true); } inp.replaceWith(val); update(); };
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') fin(true); else if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
  });
  sliders.set(path, { update, root }); update();
  return root;
}
function setParam(path, v, doCommit) {
  const im = CUR(); if (!im) return;
  if (path.startsWith('T.')) { setPath(state.tool, path.slice(2), v); const s = sliders.get(path); if (s) s.update(); drawOverlay(); return; }
  if (path.startsWith('M.')) {
    const m = activeMask(); if (!m) return; setPath(m, path.slice(2), v); const s = sliders.get(path); if (s) s.update();
    if (path.startsWith('M.adj.') && state.showMask) { state.showMask = false; refreshLocalUI(); } // show the effect, not the red overlay, while adjusting
    requestRender(true); if (doCommit) commit(); else { clearTimeout(setParam.t); setParam.t = setTimeout(() => updateMaskChips(), 200); } return;
  }
  if (path.startsWith('S.')) { const s = (im.params.spots || [])[healUI.sel]; if (!s) return; const k = path.slice(2); s[k] = v; if (k === 'size') s.r = spotRadiusIso(v) * (s.mode === 'redeye' || s.mode === 'pet' ? 1.4 : 1);
    const sl = sliders.get(path); if (sl) sl.update(); drawOverlay(); clearTimeout(healUI.st); healUI.st = setTimeout(() => refreshSpotSource(im), 120); if (doCommit) commit(); return; }
  if (path.startsWith('PC.')) { const [, i, k] = path.split('.'); const q = (im.params.pointColors || [])[+i]; if (!q) return; q[k] = v; const s = sliders.get(path); if (s) s.update(); requestRender(true); if (doCommit) commit(); return; }
  setPath(im.params, path, v);
  const s = sliders.get(path); if (s) s.update();
  if (path === '_presetAmount') { if (im.presetObj && im.presetId) applyPresetUI(im.presetObj, im.presetId, true); return; }
  if (path.startsWith('pcurve.')) renderer.setCurveLUT(curveLUTFor(im.params));
  if (path.startsWith('geo')) { requestRender(false); } else requestRender(true);
  if (doCommit) commit();
}
function hdr(title, ...btns) { return el('div', { class: 'hdr' }, el('span', {}, title), el('span', {}, ...btns)); }

function buildPanels() {
  const tabs = $('#tabs'), panel = $('#panel');
  for (const t of TABS) {
    const sec = el('div', { class: 'sec', id: 'sec-' + t.id }); panel.append(sec);
    if (SL[t.id]) { const h = hdr(t.name, el('button', { onclick: () => resetGroup(SL[t.id].map(s => s[0])) }, '重設')); nav.sections.push({ el: h, keys: SL[t.id].map(s => s[0]) }); sec.append(h); for (const s of SL[t.id]) sec.append(makeSlider(...s)); }
    if (t.id === 'fx') {
      // glow: style buttons and sliders; Direction / Softness only for the directional styles (as in Lightroom)
      const gh = hdr('光暈', el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.glow = clone(DEFAULTS.glow); refreshAll(); commit(); } }, '重設'));
      sec.append(gh); nav.sections.push({ el: gh, keys: ['glow'] });
      const seg = el('div', { class: 'seg full glowseg' }); glowUI.seg = seg;
      GLOW_STYLES.forEach(({ k, n }) => seg.append(el('button', { 'data-s': k, onclick: () => { const im = CUR(); if (!im) return; im.params.glow = Object.assign({}, im.params.glow || DEFAULTS.glow, { style: k }); refreshGlowUI(); requestRender(true); commit(); } }, n)));
      sec.append(el('div', { class: 'row', style: 'margin:6px 0' }, seg));
      glowUI.rangeBox = makeSlider('glow.range', '範圍（越高越多色調發光）', 0, 100, 1, fmt.pos);
      sec.append(makeSlider('glow.amount', '強度', 0, 100, 1, fmt.pos), glowUI.rangeBox,
        makeSlider('glow.spread', '擴散', 0, 100, 1, fmt.pos), makeSlider('glow.warmth', '色溫', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#6fa8ff,#888,#ffb347)'));
      glowUI.dirBox = el('div', {}, makeSlider('glow.dir', '方向', 0, 180, 1, fmt.deg), makeSlider('glow.soft', '柔和度', 0, 100, 1, fmt.pos)); sec.append(glowUI.dirBox);
      sec.append(el('div', { class: 'hint' }, '白柔、黑柔：依真實柔焦鏡的散射模擬，所有光都會散射（不用「範圍」）；強度 25／50／75／100 對應 1/8、1/4、1/2、1 號濾鏡。白柔是一層粉彩光霧、暗部變淡；黑柔光暈集中在亮處周圍、黑色維持深黑；色溫調整光暈外圈的冷暖。漫射：Lightroom 的作法，夢幻、顏色變濃。綻放：亮光溢到周圍暗處。暈光：像底片，亮光旁的紅色版被曝光，邊緣自然泛紅（色溫：橘 ↔ 紅）。動態、光芒：沿一個方向拉出光。局部遮罩也能單獨調光暈強度。'));
    }
    if (t.id === 'light') {
      const pr = el('div', { class: 'chips profchips' }); profileUI.chips = pr;
      for (const [k, n] of PROFILE_LIST) pr.append(el('button', { 'data-p': k, onclick: () => { const im = CUR(); if (!im) return; im.params.profile = k; refreshAll(); commit(); } }, n));
      const auto = el('button', { class: 'primary', title: 'AI 依它自己的喜好修這張照片（在這台裝置上跑，不上傳）；模型載入不了時改用公式調整曝光與亮暗部', onclick: () => aiRetouch() }, 'AI 自動');
      const cam = el('button', { title: '讓顏色和亮度接近相機拍出來的 JPEG', onclick: () => cameraLookButton() }, '相機色調');
      const ref = el('button', { title: '選一張照片：同一張照片（裁切、轉正、修過都可以）就逐格對齊它的顏色；不同的照片就套用它的色調風格', onclick: () => referenceJpegButton() }, '參考照片');
      const lut = makeSlider('camColor', lutLabel(''), 0, 100, 1, v => Math.round(v) + '%'); profileUI.lut = lut;
      profileUI.look = el('details', { class: 'lookinfo', style: 'display:none' });
      sec.insertBefore(el('div', {}, hdr('一鍵調色'), el('div', { class: 'startrow' }, auto, cam, ref), profileUI.look, lut, hdr('描述檔'), pr, makeSlider('profileAmt', '描述檔強度', 0, 200, 1, v => Math.round(v) + '%')), sec.children[0]);
    }
    if (t.id === 'color') {
      const wbBar = el('div', { class: 'toolbar wbbar' }, el('span', { class: 'hint' }, '白平衡'),
        el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.temp = 0; im.params.tint = 0; refreshAll(); commit(); } }, '原廠'),
        el('button', { onclick: () => autoWB() }, '自動'),
        el('button', { id: 'wbPick', onclick: () => { state.pickWB = !state.pickWB; $('#wbPick').classList.toggle('on', state.pickWB); if (state.pickWB) toast('點一下照片中原本應該是白色或灰色的地方', 3500); } }, '吸管'));
      sec.insertBefore(wbBar, sec.children[1]);
      sec.append(hdr('黑白'));
      const bwBtn = el('button', { id: 'bwToggle', onclick: () => { setParam('bw', !CUR().params.bw, true); refreshBW(); } }, '轉為黑白');
      sec.append(el('div', { class: 'toolbar' }, bwBtn));
      const mix = el('div', { id: 'bwmix' }); sec.append(mix);
      HSL_NAMES.forEach((n, i) => mix.append(makeSlider('bwmix.' + i, n + '色亮度', -100, 100, 1, fmt.int, `linear-gradient(90deg,#222,${HSL_COLORS[i]})`)));
    }
    if (t.id === 'color') {
      const CK = ['calib.shadow', 'calib.rh', 'calib.rs', 'calib.gh', 'calib.gs', 'calib.bh', 'calib.bs'];
      sec.append(hdr('相機校正', el('button', { onclick: () => resetGroup(CK) }, '重設')));
      sec.append(makeSlider('calib.shadow', '陰影色調', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#4fd64f,#888,#ff5cc8)'));
      for (const [c, n, g1, g2] of [['r', '紅', '#ff4fa0', '#ffa040'], ['g', '綠', '#c8e040', '#40e0b0'], ['b', '藍', '#40c8ff', '#9a60ff']]) {
        sec.append(makeSlider(`calib.${c}h`, n + '原色 色相', -100, 100, 1, fmt.int, `linear-gradient(90deg,${g1},${g2})`));
        sec.append(makeSlider(`calib.${c}s`, n + '原色 飽和度', -100, 100, 1, fmt.int));
      }
    }
    if (t.id === 'hsl') {
      sec.append(hdr('點顏色', el('button', { id: 'pcPick', onclick: () => { const im = CUR(); if (!im) return; if ((im.params.pointColors || []).length >= 4) { toast('最多 4 個點顏色'); return; } state.pickPC = !state.pickPC; $('#pcPick').classList.toggle('on', state.pickPC); if (state.pickPC) toast('點一下照片上要調整的顏色', 3000); } }, '＋ 吸取顏色')));
      sec.append(el('div', { id: 'pcList' }));
      sec.append(hdr('HSL / 顏色', el('button', { onclick: () => resetGroup(['hsl']) }, '重設')));
      const bands = el('div', { class: 'hslbands' }); sec.append(bands);
      let band = 0; const mode = el('div', { class: 'seg' }); let modeSel = 'all';
      const rows = el('div');
      const render = () => {
        rows.innerHTML = '';
        if (modeSel === 'all') {
          const names = ['色相', '飽和度', '明度'];
          'hsl'.split('').forEach((c, ci) => rows.append(makeSlider(`hsl.${c}.${band}`, HSL_NAMES[band] + ' ' + names[ci], -100, 100, 1, fmt.int, ci === 0 ? hueGrad(band) : ci === 1 ? `linear-gradient(90deg,#777,${HSL_COLORS[band]})` : `linear-gradient(90deg,#111,${HSL_COLORS[band]},#fff)`)));
        } else {
          HSL_NAMES.forEach((n, i) => rows.append(makeSlider(`hsl.${modeSel}.${i}`, n, -100, 100, 1, fmt.int, modeSel === 'h' ? hueGrad(i) : modeSel === 's' ? `linear-gradient(90deg,#777,${HSL_COLORS[i]})` : `linear-gradient(90deg,#111,${HSL_COLORS[i]},#fff)`)));
        }
        [...bands.children].forEach((b, i) => b.classList.toggle('on', i === band && modeSel === 'all'));
        [...mode.children].forEach(b => b.classList.toggle('on', b.dataset.m === modeSel));
      };
      HSL_COLORS.forEach((c, i) => bands.append(el('button', { style: `background:${c}`, title: HSL_NAMES[i], onclick: () => { band = i; modeSel = 'all'; render(); } })));
      [['all', '單色'], ['h', '色相'], ['s', '飽和度'], ['l', '明度']].forEach(([m, n]) => mode.append(el('button', { 'data-m': m, onclick: () => { modeSel = m; render(); } }, n)));
      sec.append(el('div', { class: 'row', style: 'margin:6px 0' }, mode), rows); render();
    }
    if (t.id === 'curve') {
      sec.append(hdr('色調曲線', el('button', { onclick: () => curveEd.reset() }, '重設此通道')));
      const seg = el('div', { class: 'seg' });
      [['rgb', 'RGB'], ['r', '紅'], ['g', '綠'], ['b', '藍']].forEach(([c, n]) => seg.append(el('button', { 'data-c': c, class: c === 'rgb' ? 'on' : '', onclick: () => { curveEd.channel = c; [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.c === c)); curveEd.draw(); } }, n)));
      curveEd.cv.id = 'curvecv';
      sec.append(el('div', { class: 'row', style: 'margin:6px 0' }, seg), curveEd.cv, el('div', { class: 'hint' }, '點擊新增控制點、拖曳調整；快速連點兩下控制點可刪除。'));
      const PC = ['pcurve.hi', 'pcurve.li', 'pcurve.da', 'pcurve.sh', 'pcurve.s1', 'pcurve.s2', 'pcurve.s3'];
      sec.append(hdr('區域曲線', el('button', { onclick: () => resetGroup(PC) }, '重設')));
      for (const [k, n] of [['hi', '亮部'], ['li', '亮調'], ['da', '暗調'], ['sh', '陰影']]) sec.append(makeSlider('pcurve.' + k, n, -100, 100, 1, fmt.int));
      for (const [k, n] of [['s1', '分界：陰影／暗調'], ['s2', '分界：暗調／亮調'], ['s3', '分界：亮調／亮部']]) sec.append(makeSlider('pcurve.' + k, n, 5, 95, 1, fmt.pos));
      sec.append(el('div', { class: 'hint' }, '區域曲線先套用，上面的點曲線再疊在它之上（和 Lightroom 一樣）。'));
    }
    if (t.id === 'grade') {
      sec.append(hdr('色調分離 / 分級', el('button', { onclick: () => { CUR().params.grade = clone(DEFAULTS.grade); refreshAll(); commit(); } }, '重設')));
      for (const [r, n] of [['s', '陰影'], ['m', '中間調'], ['h', '亮部']]) {
        sec.append(hdr(n));
        sec.append(makeSlider(`grade.${r}.h`, '色相', 0, 360, 1, fmt.deg, 'linear-gradient(90deg,#f66,#fc6,#cf6,#6f9,#6ff,#69f,#c6f,#f6c,#f66)'));
        sec.append(makeSlider(`grade.${r}.s`, '飽和度', 0, 100, 1, fmt.pos));
        sec.append(makeSlider(`grade.${r}.l`, '明度', -100, 100, 1, fmt.int));
      }
      sec.append(hdr('整體色輪'));
      sec.append(makeSlider('grade.g.h', '色相', 0, 360, 1, fmt.deg, 'linear-gradient(90deg,#f66,#fc6,#cf6,#6f9,#6ff,#69f,#c6f,#f6c,#f66)'));
      sec.append(makeSlider('grade.g.s', '飽和度', 0, 100, 1, fmt.pos)); sec.append(makeSlider('grade.g.l', '明度', -100, 100, 1, fmt.int));
      sec.append(hdr('混合與平衡')); sec.append(makeSlider('grade.blend', '混合（區域重疊）', 0, 100, 1, fmt.pos));
      sec.append(makeSlider('grade.balance', '平衡（陰影 ↔ 亮部）', -100, 100, 1, fmt.int));
    }
    if (t.id === 'local') buildLocalPanel(sec);
    if (t.id === 'heal') buildHealPanel(sec);
    if (t.id === 'lens') buildLensPanel(sec);
    if (t.id === 'crop') buildCropPanel(sec);
    if (t.id === 'presets') buildPresetPanel(sec);
    if (t.id === 'info') {
      sec.append(el('div', { class: 'info', id: 'infobox' }, '尚未開啟照片。'));
      sec.append(hdr('快照', el('button', { onclick: addSnapshot }, '＋ 建立快照')), el('div', { class: 'histlist', id: 'snapList' }));
      sec.append(hdr('歷史紀錄'), el('div', { class: 'histlist', id: 'histList' }));
    }
  }
  selectTab('light');
}
function hueGrad(i) { const c = HSL_COLORS; return `linear-gradient(90deg,${c[(i + 7) % 8]},${c[i]},${c[(i + 1) % 8]})`; }
function selectTab(id) {
  state.tab = id; updateNav(id);
  [...$('#panel').children].forEach(s => s.classList.toggle('on', s.id === 'sec-' + id));
  const wasLocal = !!selectTab.prevLocal; selectTab.prevLocal = id === 'local';
  const wasCrop = state.cropMode; state.cropMode = id === 'crop'; state.cursor = null;
  if (panelMode === 'auto') $('#side').classList.toggle('tall', id === 'curve' || id === 'hsl' || id === 'presets');
  if (id === 'curve') setTimeout(() => curveEd.draw(), 0);
  if (id === 'presets') schedulePresetThumbs();
  if (id === 'info') renderHistoryUI();
  if (wasCrop !== state.cropMode) { if (!state.cropMode) commit(); fitView(); requestRender(false); }
  else if (CUR() && wasLocal !== (id === 'local') && state.showMask && state.maskSel >= 0) requestRender(false); // red mask overlay on/off
  else drawOverlay(); // handles / crop frame only
  fitCanvas();
  if (CUR() && wasLocal !== (id === 'local') && state.scope) updateHistogram(); // the scope follows the selected mask only in the local tab
}
function resetGroup(keys) { const im = CUR(); if (!im) return; const st = startingParams(im); for (const k of keys) setPath(im.params, k, clone(getPath(st, k))); refreshAll(); commit(); }
function refreshBW() { const im = CUR(); const on = im && im.params.bw; const b = $('#bwToggle'); if (b) { b.classList.toggle('on', !!on); b.textContent = on ? '黑白：開（點擊關閉）' : '轉為黑白'; } $('#bwmix').style.display = on ? '' : 'none'; }
function refreshAll() { refreshNavDots(); refreshHealUI(); if (CUR()) refreshSpotSource(CUR()); refreshProfileUI(); refreshGlowUI(); refreshPointColorUI(); if (CUR()) syncLut(CUR()); refreshLocalUI(); refreshLensUI(); for (const s of sliders.values()) s.update(); refreshBW(); if (CUR()) { curveEd.setCurves(CUR().params.curves); renderer.setCurveLUT(curveLUTFor(CUR().params)); } renderHistoryUI(); refreshCropUI(); refreshPresetUI(); requestRender(false); }

// ---------- local adjustments panel ----------
const MASK_NAMES = { linear: '線性漸層', radial: '放射狀', brush: '筆刷', sky: '天空', subject: '主體', background: '背景', skin: '膚色' };
const MASK_ICON = { linear: '▤', radial: '◎', brush: '✎', sky: '☁', subject: '◉', background: '▢', skin: '☺' };
let localUI = {};
const activeMask = () => { const im = CUR(); return im && state.maskSel >= 0 ? im.params.masks[state.maskSel] || null : null; };
function buildLocalPanel(sec) {
  sec.append(hdr('局部調整', el('button', { onclick: () => { const im = CUR(); if (!im || !im.params.masks.length) return; if (!confirm('刪除這張照片的全部遮罩？')) return; im.params.masks = []; state.maskSel = -1; refreshAll(); commit(); } }, '全部刪除')));
  sec.append(el('div', { class: 'toolbar addmask' },
    el('button', { onclick: () => addMask('linear') }, '＋ ▤ 線性漸層'), el('button', { onclick: () => addMask('radial') }, '＋ ◎ 放射狀'), el('button', { onclick: () => addMask('brush') }, '＋ ✎ 筆刷'),
    el('button', { onclick: () => addMask('sky') }, '＋ ☁ 天空'), el('button', { onclick: () => addMask('subject') }, '＋ ◉ 主體（AI）'), el('button', { onclick: () => addMask('background') }, '＋ ▢ 背景（AI）'), el('button', { title: 'AI 找出人臉，依每張臉的膚色選取臉、脖子、手等皮膚；再用色溫、色調、色相把示波器上的膚色對到膚色線', onclick: () => addMask('skin') }, '＋ ☺ 膚色（AI）'), el('button', { title: 'AI 找出畫面的視覺重點（人、物、建築都可以）和最亮的光源方向，放一道光束', onclick: () => aiLightBeam() }, '＋ ☀ 光束（AI）')));
  localUI.chips = el('div', { class: 'chips maskchips' }); sec.append(localUI.chips);
  localUI.empty = el('div', { class: 'hint' }, '新增遮罩後，只有遮罩範圍內會套用下方的調整。線性漸層適合天空，放射狀適合主體或暗角，筆刷可以自由塗抹。');
  sec.append(localUI.empty);
  const ed = el('div', { class: 'maskedit' }); localUI.ed = ed; sec.append(ed);
  localUI.ops = el('div', { class: 'toolbar' },
    localUI.btnShow = el('button', { onclick: () => { state.showMask = !state.showMask; refreshLocalUI(); requestRender(false); } }, '顯示遮罩'),
    localUI.btnHide = el('button', { onclick: () => { const m = activeMask(); if (!m) return; m.hidden = !m.hidden; refreshLocalUI(); requestRender(false); commit(); } }, '停用'),
    localUI.btnInv = el('button', { onclick: () => { const m = activeMask(); if (!m) return; m.invert = !m.invert; refreshLocalUI(); requestRender(false); commit(); } }, '反轉'),
    el('button', { onclick: dupMask }, '複製'),
    el('button', { class: 'danger', onclick: delMask }, '刪除'));
  ed.append(localUI.ops);
  // geometry / brush tools
  localUI.geoRadial = el('div', {}, makeSlider('M.feather', '羽化', 0, 100, 1, fmt.pos), makeSlider('M.angle', '角度', -90, 90, 1, fmt.deg),
    el('div', { class: 'hint' }, '拖曳中心移動；拖曳邊上的圓點調整大小與角度。'));
  localUI.geoLinear = el('div', { class: 'hint' }, '實心圓點是效果最強處，空心圓點是效果消失處；拖曳中間的小圓點移動整條漸層。');
  const seg = el('div', { class: 'seg' }); localUI.brushSeg = seg;
  for (const [er, n] of [[false, '✎ 畫筆'], [true, '⌫ 橡皮擦']]) seg.append(el('button', { 'data-e': er ? 1 : 0, onclick: () => { state.tool.erase = er; refreshLocalUI(); } }, n));
  localUI.geoBrush = el('div', {}, el('div', { class: 'row', style: 'margin:6px 0;gap:8px' }, seg, el('button', { onclick: () => { const m = activeMask(); if (!m || !m.strokes.length) return; m.strokes = []; requestRender(false); commit(); } }, '清除筆觸')),
    makeSlider('T.size', '筆刷大小', 1, 100, 1, fmt.pos), makeSlider('T.feather', '筆刷羽化', 0, 100, 1, fmt.pos), makeSlider('T.flow', '流量', 5, 100, 1, fmt.pos),
    el('div', { class: 'hint' }, IS_TOUCH ? '單指塗抹，雙指縮放／移動畫面。' : '拖曳塗抹，滾輪縮放；按住空白鍵或用滑鼠中鍵拖曳可移動畫面。'));
  ed.append(localUI.geoRadial, localUI.geoLinear, localUI.geoBrush);
  ed.append(hdr('調整', el('button', { onclick: () => { const m = activeMask(); if (!m) return; m.adj = clone(MASK_DEFAULTS.adj); refreshAll(); commit(); } }, '重設')));
  const AS = [['exposure', '曝光', -4, 4, 0.01, fmt.ev], ['contrast', '對比'], ['highlights', '亮部'], ['shadows', '暗部'], ['whites', '白色'], ['blacks', '黑色'],
    ['temp', '色溫', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#3f78ff,#888,#ffb347)'], ['tint', '色調', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#4fd64f,#888,#ff5cc8)'],
    ['saturation', '飽和度'], ['hue', '色相（微調）', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#ff5c8a,#888,#7cd65f)'], ['clarity', '清晰度'], ['dehaze', '去朦朧'], ['texture', '紋理'], ['sharpen', '銳利度'], ['noise', '降噪', 0, 100, 1, fmt.pos], ['glow', '光暈', 0, 100, 1, fmt.pos], ['colorHue', '色彩：色相', 0, 360, 1, fmt.deg, 'linear-gradient(90deg,#f66,#fc6,#cf6,#6f9,#6ff,#69f,#c6f,#f6c,#f66)'], ['colorSat', '色彩：濃度', 0, 100, 1, fmt.pos]];
  for (const [k, n, mn = -100, mx = 100, st = 1, f = fmt.int, g] of AS) ed.append(makeSlider('M.adj.' + k, n, mn, mx, st, f, g));
  ed.append(makeSlider('M.amount', '整體強度', 0, 200, 1, v => Math.round(v) + '%'));
  ed.append(hdr('範圍'));
  localUI.crRow = el('div', { class: 'crrow' },
    el('div', { class: 'toolbar' }, el('button', { id: 'crPick', onclick: () => { state.pickCR = !state.pickCR; $('#crPick').classList.toggle('on', state.pickCR); if (state.pickCR) toast('點一下照片上要選取的顏色', 3000); } }, '顏色範圍：吸取'),
      el('span', { class: 'crsw', id: 'crSwatch' }), el('button', { onclick: () => { const m = activeMask(); if (!m || !m.colorRange) return; m.colorRange.on = false; refreshLocalUI(); requestRender(false); commit(); } }, '清除顏色範圍')),
    makeSlider('M.colorRange.amt', '顏色範圍寬度', 1, 100, 1, fmt.pos));
  ed.append(localUI.crRow);
  ed.append(makeSlider('M.lumLo', '亮度範圍：下限', 0, 100, 1, fmt.pos, 'linear-gradient(90deg,#000,#fff)'), makeSlider('M.lumHi', '亮度範圍：上限', 0, 100, 1, fmt.pos, 'linear-gradient(90deg,#000,#fff)'), makeSlider('M.opacity', '遮罩強度', 0, 100, 1, fmt.pos));
}
function updateMaskChips() {
  const im = CUR(); const box = localUI.chips; if (!box) return; box.innerHTML = '';
  const ms = im ? im.params.masks : [];
  ms.forEach((m, i) => box.append(el('button', { class: (i === state.maskSel ? 'on' : '') + (m.hidden ? ' off' : ''), onclick: () => selectMask(i) }, `${MASK_ICON[m.type]} ${i + 1} ${MASK_NAMES[m.type]}${m.invert ? '（反轉）' : ''}`)));
}
function refreshLocalUI() {
  ensureSkinMasks(CUR());
  if (localUI.crRow) { const m = activeMask(); const on = !!(m && m.colorRange && m.colorRange.on); localUI.crRow.querySelector('.sl').style.display = on ? '' : 'none'; const sw = $('#crSwatch'); if (sw) { sw.style.display = on ? '' : 'none'; if (on) sw.style.background = m.colorRange.css || '#888'; } }
  if (!localUI.ed) return; const im = CUR();
  if (im && state.maskSel >= im.params.masks.length) state.maskSel = im.params.masks.length - 1;
  const m = activeMask();
  updateMaskChips();
  localUI.ed.style.display = m ? '' : 'none'; localUI.empty.style.display = m ? 'none' : '';
  if (!m) return;
  localUI.geoRadial.style.display = m.type === 'radial' ? '' : 'none'; localUI.geoLinear.style.display = m.type === 'linear' ? '' : 'none'; localUI.geoBrush.style.display = isRaster(m.type) ? '' : 'none';
  localUI.btnShow.classList.toggle('on', state.showMask); localUI.btnHide.classList.toggle('on', !!m.hidden); localUI.btnHide.textContent = m.hidden ? '已停用' : '停用'; localUI.btnInv.classList.toggle('on', !!m.invert);
  [...localUI.brushSeg.children].forEach(b => b.classList.toggle('on', (b.dataset.e === '1') === !!state.tool.erase));
  for (const [k, s] of sliders) if (k.startsWith('M.')) s.update();
}
function selectMask(i) { const sm = CUR() && CUR().params.masks[i]; if (sm && sm.type === 'skin' && AI.skinFail) AI.skinFail.delete(skinKey(CUR(), sm)); state.maskSel = i; state.cursor = null; refreshLocalUI(); requestRender(false); }
function newId() { return Math.random().toString(36).slice(2, 9); }
function addMask(type) {
  const im = CUR(); if (!im || !im.fullW) return; const ms = im.params.masks;
  if (ms.length >= 8) { toast('最多 8 個遮罩'); return; }
  const G = currentGeometry(), Lm = Math.max(im.fullW, im.fullH);
  const iso = (fx, fy) => { const p = mapPt(G.m, fx * G.outW, fy * G.outH); return [p[0] / Lm, p[1] / Lm]; };
  const m = Object.assign(clone(MASK_DEFAULTS), { id: newId(), type });
  if (type === 'linear') { const a = iso(0.5, 0.15), b = iso(0.5, 0.55); Object.assign(m, { x0: a[0], y0: a[1], x1: b[0], y1: b[1] }); }
  else if (type === 'radial') { const c = iso(0.5, 0.5), e = iso(0.5 + 0.22 * Math.min(G.outW, G.outH) / G.outW, 0.5); const r = Math.hypot(e[0] - c[0], e[1] - c[1]); Object.assign(m, { cx: c[0], cy: c[1], rx: r * 1.25, ry: r, angle: 0 }); }
  else { const used = new Set(ms.filter(x => isRaster(x.type)).map(x => x.ch)); const ch = [0, 1, 2, 3].find(c => !used.has(c)); if (ch === undefined) { toast('筆刷／天空／主體／背景／膚色遮罩合計最多 4 個'); return; } Object.assign(m, { ch, strokes: [] }, type === 'brush' ? {} : { base: { kind: type, ev: im.params.exposure || 0 } }); }
  ms.push(m); state.maskSel = ms.length - 1; state.showMask = true;
  refreshAll(); commit();
  if (type === 'subject' || type === 'background') upgradeSubjectMask(m);
  if (type === 'skin') return; // refreshAll -> ensureSkinMasks has started the AI
  toast(type === 'brush' ? '在照片上塗抹要調整的區域' : type === 'sky' ? '已選取天空。可以用畫筆加入、橡皮擦減去範圍' : type === 'subject' || type === 'background' ? '先用一般演算法選取，AI 正在分析…' : '拖曳圓點調整範圍，再調整下方滑桿');
}
function dupMask() {
  const im = CUR(), m = activeMask(); if (!m) return; const ms = im.params.masks; if (ms.length >= 8) { toast('最多 8 個遮罩'); return; }
  const c = clone(m); c.id = newId();
  if (isRaster(c.type)) { const used = new Set(ms.filter(x => isRaster(x.type)).map(x => x.ch)); const ch = [0, 1, 2, 3].find(k => !used.has(k)); if (ch === undefined) { toast('最多 4 個筆刷遮罩'); return; } c.ch = ch; }
  ms.splice(state.maskSel + 1, 0, c); state.maskSel++; refreshAll(); commit();
}
function delMask() { const im = CUR(); if (!activeMask()) return; im.params.masks.splice(state.maskSel, 1); state.maskSel = Math.min(state.maskSel, im.params.masks.length - 1); refreshAll(); commit(); }

// ---------- lens panel ----------
let lensUI = {};
function buildLensPanel(sec) {
  sec.append(hdr('鏡頭校正', el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.lens = clone(DEFAULTS.lens); refreshAll(); commit(); } }, '重設')));
  lensUI.info = el('div', { class: 'info lensinfo' }); sec.append(lensUI.info);
  lensUI.auto = el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.lens.auto = !im.params.lens.auto; refreshAll(); commit(); } }, '');
  lensUI.ca = el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.lens.ca = !(im.params.lens.ca !== false); refreshAll(); commit(); } }, '色差校正');
  lensUI.jpg = el('button', { title: '資料裡沒有扭曲校正時，量出相機 JPEG 做了多少校正，照著做', onclick: () => { const im = CUR(); if (!im) return; im.params.lens.jpeg = im.params.lens.jpeg === false; refreshAll(); commit(); } }, '');
  sec.append(el('div', { class: 'toolbar' }, lensUI.auto, lensUI.ca, lensUI.jpg));
  lensUI.sDist = makeSlider('lens.dist', '扭曲校正量', 0, 150, 1, v => Math.round(v) + '%'); lensUI.sVig = makeSlider('lens.vig', '暗角校正量', 0, 150, 1, v => Math.round(v) + '%');
  sec.append(el('div', {}, lensUI.sDist, lensUI.sVig));
  sec.append(hdr('手動校正'));
  sec.append(makeSlider('lens.manDist', '扭曲（＋修正桶狀）', -100, 100, 1, fmt.int), makeSlider('lens.manVig', '暗角（＋提亮四角）', -100, 100, 1, fmt.int),
    makeSlider('lens.caR', '色差：紅／青', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#3fd0d0,#888,#ff4d4d)'), makeSlider('lens.caB', '色差：藍／黃', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#ffe04d,#888,#4d7cff)'),
    makeSlider('lens.defringe', '去紫邊', 0, 100, 1, fmt.pos, 'linear-gradient(90deg,#777,#a35cff)'));
  sec.append(el('div', { class: 'hint' }, 'Sony、Fujifilm 與帶校正資料的 DNG 會自動讀取相機內嵌的鏡頭描述檔（扭曲、暗角、色差）；Nikon、Canon 等沒有內嵌資料的檔案，改從內建的 lensfun 鏡頭資料庫依鏡頭名稱與焦距找。資料庫裡有些鏡頭只有其中幾項，上面會列出這張實際用到哪些。沒有扭曲資料時，會量出檔案裡的相機 JPEG 做了多少校正，照著做（相機關掉自動變形控制的話就量不到）。其餘請用手動校正。放大到 100% 檢查邊緣色差最準。'));
}
function refreshLensUI() {
  if (!lensUI.info) return; const im = CUR(); const L = im ? im.params.lens : DEFAULTS.lens; const md = im && im.lensMD;
  const names = { sony: 'Sony 內嵌鏡頭描述檔', fuji: 'Fujifilm 內嵌鏡頭描述檔', dng: 'DNG 內嵌校正（OpcodeList）', lensfun: 'lensfun 鏡頭資料庫' };
  const has = lensHas(md), raw = !!im && !im.file._isImage, wj = wantsLensJ(im), j = im && im.lensJ, jOn = wj && L.jpeg !== false, jUse = jOn && jlOK(j), loaded = !!im && im.lensMD !== undefined;
  const head = !im ? '尚未開啟照片。' : md ? `偵測到：${names[md.type]}${md.type === 'lensfun' ? '（' + md.name + '）' : im.meta && im.meta.lens ? '（' + im.meta.lens + '）' : ''}` : !loaded ? '讀取中…' : !raw ? '這不是 RAW 檔，沒有鏡頭校正資料；需要的話用下方手動校正。' : '這個檔案沒有內嵌鏡頭校正資料，資料庫裡也找不到這支鏡頭。';
  lensUI.info.innerHTML = ''; lensUI.info.append(el('div', {}, head));
  if (loaded && raw) { // the three corrections, each with where it comes from for this photo
    const off = L.auto ? '' : '（自動校正已關）', row = (name, ok, t) => lensUI.info.append(el('div', { class: 'lensrow' + (ok ? ' ok' : '') }, el('b', {}, name), el('span', {}, t)));
    const why = { zero: '相機 JPEG 沒有做扭曲校正（或這支鏡頭幾乎不變形）', weak: '和相機 JPEG 對不準，量不出來；可用手動扭曲', small: '檔案裡的相機 JPEG 太小，量不出來；可用手動扭曲', aspect: '相機 JPEG 的長寬比不同，量不出來；可用手動扭曲' };
    row('扭曲', has.dist || jUse, has.dist ? '鏡頭資料' + off : !wj ? '沒有資料；可用手動扭曲' : !jOn ? '沒有資料（依相機 JPEG：關）' : j === undefined ? '資料裡沒有，正在比對相機 JPEG…' : jlOK(j) ? `資料裡沒有，改依相機 JPEG：${jlText(j)}${off}` : '資料裡沒有；' + (why[j.none] || why.weak));
    row('色差', has.ca, has.ca ? '鏡頭資料' + (L.auto && L.ca === false ? '（色差校正已關）' : off) : '沒有資料；可用下方的色差滑桿與去紫邊');
    const lv = im.look && im.look.lens && im.look.lens.manVig;
    row('暗角', has.vig || !!(lv && L.manVig === lv), has.vig ? '鏡頭資料' + off : lv && L.manVig === lv ? `資料裡沒有，改依相機 JPEG 的四角亮度：手動暗角 ${fmt.int(lv)}` : '沒有資料；可用手動暗角');
  }
  const any = !!md || jUse, dim = (r, on) => { r.style.opacity = on ? '' : '.45'; r.style.pointerEvents = on ? '' : 'none'; };
  lensUI.auto.textContent = L.auto ? '自動校正：開' : '自動校正：關'; lensUI.auto.classList.toggle('on', !!L.auto); lensUI.auto.disabled = !any;
  lensUI.ca.classList.toggle('on', L.ca !== false && has.ca); lensUI.ca.disabled = !has.ca || !L.auto;
  lensUI.jpg.style.display = wj ? '' : 'none'; lensUI.jpg.textContent = jOn ? '依相機 JPEG：開' : '依相機 JPEG：關'; lensUI.jpg.classList.toggle('on', jOn); lensUI.jpg.disabled = !L.auto;
  dim(lensUI.sDist, L.auto && (has.dist || jUse)); dim(lensUI.sVig, L.auto && has.vig);
  // switched on for a photo that has no measurement yet (edits from before this existed, a reset, pasted settings)
  if (jOn && L.auto && j === undefined && !im._jlP && state.previewData && state.previewData.imId === im.id && !state.busy) ensureLensJ(im, null, () => CUR() !== im).then(() => { if (CUR() === im && im.lensJ !== undefined) { refreshAll(); requestRender(false); } });
}


// ---------- crop panel ----------
const ASPECTS = [['free', '自由'], ['orig', '原始'], ['1:1', '1:1'], ['3:2', '3:2'], ['4:3', '4:3'], ['16:9', '16:9'], ['16:10', '16:10'], ['4:5', '4:5'], ['5:7', '5:7'], ['1.85:1', '1.85:1 電影'], ['2.39:1', '2.39:1 寬銀幕']];
// crop guides (overlay only)
const CROP_GUIDES = [['thirds', '三分法'], ['grid', '格線'], ['golden', '黃金比例'], ['diagonal', '對角線'], ['triangle', '三角形'], ['none', '無']];
state.cropGuide = (() => { try { return localStorage.getItem('rawedit:guide') || 'thirds'; } catch { return 'thirds'; } })();
function drawCropGuides(ctx, x0, y0, x1, y1, dpr) {
  const w = x1 - x0, h = y1 - y0, k = state.cropGuide, L = (ax, ay, bx, by) => { ctx.moveTo(x0 + ax * w, y0 + ay * h); ctx.lineTo(x0 + bx * w, y0 + by * h); };
  ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1 * dpr; ctx.beginPath();
  if (k === 'thirds') for (let i = 1; i < 3; i++) { L(i / 3, 0, i / 3, 1); L(0, i / 3, 1, i / 3); }
  else if (k === 'grid') for (let i = 1; i < 8; i++) { L(i / 8, 0, i / 8, 1); L(0, i / 8, 1, i / 8); }
  else if (k === 'golden') for (const t of [0.382, 0.618]) { L(t, 0, t, 1); L(0, t, 1, t); }
  else if (k === 'diagonal') { L(0, 0, 1, 1); L(1, 0, 0, 1); const m = Math.min(w, h) / Math.max(w, h); if (w > h) { L(0, 0, m, 1); L(1, 0, 1 - m, 1); L(0, 1, m, 0); L(1, 1, 1 - m, 0); } else { L(0, 0, 1, m); L(0, 1, 1, 1 - m); } }
  else if (k === 'triangle') { L(0, 1, 1, 0); const t = h * h / (w * w + h * h); L(0, 0, t, 1 - t); L(1, 1, 1 - t, t); }
  ctx.stroke();
}
let cropUI = {};
function buildCropPanel(sec) {
  sec.append(hdr('裁切與旋轉', el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.geo = clone(DEFAULTS.geo); refreshAll(); fitView(); commit(); } }, '重設')));
  const tools = el('div', { class: 'croptools' },
    el('button', { onclick: () => rot(-1) }, '↺ 逆時針 90°'), el('button', { onclick: () => rot(1) }, '↻ 順時針 90°'),
    el('button', { id: 'flipH', onclick: () => { CUR().params.geo.flipH = !CUR().params.geo.flipH; refreshAll(); commit(); } }, '⇋ 水平翻轉'),
    el('button', { id: 'flipV', onclick: () => { CUR().params.geo.flipV = !CUR().params.geo.flipV; refreshAll(); commit(); } }, '⇅ 垂直翻轉'));
  sec.append(tools);
  sec.append(makeSlider('geo.angle', '拉直角度', -45, 45, 0.1, v => v.toFixed(1) + '°'));
  sec.append(el('div', { class: 'toolbar' }, el('button', { onclick: () => autoStraighten() }, '自動拉直')));
  sec.append(hdr('變形（透視校正）', el('button', { onclick: () => { const g = CUR().params.geo; g.tr = clone(DEFAULTS.geo.tr); g.upright = null; g.uprightMode = 'off'; refreshAll(); fitView(); commit(); } }, '重設')));
  const up = el('div', { class: 'chips' }); cropUI.upright = up;
  for (const [k, n] of [['off', '關閉'], ['auto', '自動'], ['level', '水平'], ['vertical', '垂直'], ['full', '完整']]) up.append(el('button', { 'data-u': k, onclick: () => computeUpright(k) }, n));
  sec.append(el('div', { class: 'hint' }, 'Upright：自動找出照片裡的直線，把建築拉正。'), up);
  for (const [k, n, mn, mx, st, f] of [['v', '垂直', -100, 100, 1, fmt.int], ['h', '水平', -100, 100, 1, fmt.int], ['rot', '旋轉', -10, 10, 0.1, v => v.toFixed(1) + '°'], ['asp', '長寬比', -100, 100, 1, fmt.int], ['scale', '縮放', 50, 150, 1, fmt.pos], ['ox', 'X 位移', -100, 100, 1, fmt.int], ['oy', 'Y 位移', -100, 100, 1, fmt.int]]) sec.append(makeSlider('geo.tr.' + k, n, mn, mx, st, f));
  cropUI.constrain = el('button', { onclick: () => { const g = CUR().params.geo; g.constrain = g.constrain === false; refreshAll(); fitView(); commit(); } }, '限制裁切');
  sec.append(el('div', { class: 'toolbar' }, cropUI.constrain), el('div', { class: 'hint' }, '「限制裁切」開著時會自動放大，避免變形後露出空白邊。'));
  sec.append(hdr('長寬比'));
  const chips = el('div', { class: 'chips' }); cropUI.chips = chips;
  for (const [k, n] of ASPECTS) chips.append(el('button', { 'data-a': k, onclick: () => setAspect(k) }, n));
  chips.append(el('button', { onclick: () => { const g = CUR().params.geo; g.aspectSwap = !g.aspectSwap; setAspect(g.aspect); } }, '⟲ 直/橫'));
  sec.append(chips, el('div', { class: 'hint' }, '在畫面上拖曳邊框或角落調整裁切範圍，拖曳中間可移動。'));
  sec.append(hdr('參考線')); const gch = el('div', { class: 'chips' });
  const syncG = () => [...gch.children].forEach(b => b.classList.toggle('on', b.dataset.g === state.cropGuide));
  for (const [k, n] of CROP_GUIDES) gch.append(el('button', { 'data-g': k, onclick: () => { state.cropGuide = k; try { localStorage.setItem('rawedit:guide', k); } catch { } syncG(); drawOverlay(); } }, n));
  sec.append(gch); syncG();
  function rot(d) { const im = CUR(); if (!im) return; const g = im.params.geo; g.rot = (g.rot + d + 4) % 4; const c = g.crop; g.crop = d > 0 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w }; refreshAll(); fitView(); commit(); }
}
function aspectValue(g, Wr, Hr) {
  let a = null; if (g.aspect === 'orig') a = Wr / Hr; else if (g.aspect && g.aspect !== 'free') { const [x, y] = g.aspect.split(':').map(Number); a = x / y; }
  if (a && g.aspectSwap) a = 1 / a; return a;
}
function setAspect(k) {
  const im = CUR(); if (!im) return; const g = im.params.geo; g.aspect = k;
  const G = geometry(g, im.fullW, im.fullH, true); const a = aspectValue(g, G.Wr, G.Hr);
  if (a) { // fit a centred rect of this aspect inside current crop
    const c = g.crop; const cw = c.w * G.Wr, ch = c.h * G.Hr; let nw = cw, nh = cw / a; if (nh > ch) { nh = ch; nw = ch * a; }
    g.crop = { x: c.x + (cw - nw) / 2 / G.Wr, y: c.y + (ch - nh) / 2 / G.Hr, w: nw / G.Wr, h: nh / G.Hr };
  }
  refreshAll(); commit();
}
function refreshCropUI() {
  if (cropUI.upright) { const g = CUR() ? CUR().params.geo : DEFAULTS.geo; [...cropUI.upright.children].forEach(b => b.classList.toggle('on', b.dataset.u === (g.uprightMode || 'off'))); cropUI.constrain.classList.toggle('on', g.constrain !== false); } const im = CUR(); if (!im || !cropUI.chips) return; const g = im.params.geo; [...cropUI.chips.children].forEach(b => b.classList.toggle('on', b.dataset.a === g.aspect)); $('#flipH').classList.toggle('on', g.flipH); $('#flipV').classList.toggle('on', g.flipV); }

// ---------- camera calibration ----------
// Red/green/blue primaries rotated towards their neighbours (hue) and pushed from/to grey (saturation) in linear RGB, then
// rows rescaled so white stays white. Returns a column-major mat3.
function calibMatrix(k) {
  if (!k || !(k.rh || k.rs || k.gh || k.gs || k.bh || k.bs)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const f = v => (v || 0) / 100, Y = [0.2126, 0.7152, 0.0722], H = 0.35;
  const rh = f(k.rh), gh = f(k.gh), bh = f(k.bh);
  const P = [ // red: + towards orange/yellow, - towards magenta; green: + towards cyan, - towards yellow; blue: + towards purple, - towards cyan
    [1, Math.max(0, rh) * H, Math.max(0, -rh) * H],
    [Math.max(0, -gh) * H, 1, Math.max(0, gh) * H],
    [Math.max(0, bh) * H, Math.max(0, -bh) * H, 1]];
  [f(k.rs), f(k.gs), f(k.bs)].forEach((s, i) => { const p = P[i], y = p[0] * Y[0] + p[1] * Y[1] + p[2] * Y[2]; for (let c = 0; c < 3; c++) p[c] = y + (p[c] - y) * (1 + s * 0.6); });
  const w = [0, 1, 2].map(r => P[0][r] + P[1][r] + P[2][r]);
  const m = []; for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m.push(P[c][r] / w[r]);
  return m;
}

// ---------- tone curve LUT: parametric (region) curve, then the point curves ----------
function paramCurve(x, pc) {
  if (!pc || !(pc.hi || pc.li || pc.da || pc.sh)) return x;
  const sp = [pc.s1 ?? 25, pc.s2 ?? 50, pc.s3 ?? 75].map(v => Math.min(0.95, Math.max(0.05, v / 100))).sort((a, b) => a - b);
  const edges = [0, sp[0], sp[1], sp[2], 1], amt = [pc.sh, pc.da, pc.li, pc.hi].map(v => (v || 0) / 100);
  let y = x;
  for (let i = 0; i < 4; i++) {
    if (!amt[i]) continue;
    const a = edges[i], b = edges[i + 1], c = (a + b) / 2, hw = Math.max(b - a, 0.05); // raised-cosine bump spanning the region and half of each neighbour
    const t = (x - c) / hw; if (Math.abs(t) >= 1) continue;
    y += amt[i] * 0.22 * (0.5 + 0.5 * Math.cos(Math.PI * t)) * Math.sqrt(Math.max(0, 4 * x * (1 - x))); // ends stay pinned
  }
  return y;
}
function curveLUTFor(p) {
  const L = ['rgb', 'r', 'g', 'b'].map(k => curveLUT(p.curves[k]));
  const o = new Float32Array(256 * 4); let prev = 0;
  for (let i = 0; i < 256; i++) {
    let y = Math.min(1, Math.max(prev, paramCurve(i / 255, p.pcurve))); prev = y; // monotone: no tonal inversions
    const fpos = y * 255, j = Math.min(254, Math.floor(fpos)), t = fpos - j;
    o[i * 4] = L[0][j] * (1 - t) + L[0][j + 1] * t;
    for (let c = 1; c < 4; c++) o[i * 4 + c] = L[c][i];
  }
  return o;
}

// ---------- white balance: eyedropper and auto ----------
// temp/tint (-100..100) that make linear (R,G,B) neutral with the editor's WB model wb = [1+0.45t, 1-0.25ti, 1-0.45t]
function wbFromRGB(R, G, B) {
  const q = B / Math.max(R, 1e-6), t = (q - 1) / (0.45 * (q + 1));
  const ti = (1 - (R / Math.max(G, 1e-6)) * (1 + 0.45 * t)) / 0.25;
  const cl = v => Math.round(Math.max(-100, Math.min(100, v * 100)));
  return [cl(t), cl(ti), Math.abs(t) > 1 || Math.abs(ti) > 1];
}
function previewSample(cx, cy, r) { // mean linear RGB of the decoded preview around full-image px (cx, cy)
  const pd = state.previewData; if (!pd) return null;
  const px = Math.round(cx / pd.scale), py = Math.round(cy / pd.scale); let R = 0, G = 0, B = 0, n = 0, clip = 0;
  for (let y = py - r; y <= py + r; y++) for (let x = px - r; x <= px + r; x++) {
    if (x < 0 || y < 0 || x >= pd.w || y >= pd.h) continue; const i = (y * pd.w + x) * 3;
    const a = pd.data[i], b = pd.data[i + 1], c = pd.data[i + 2]; if (Math.max(a, b, c) > 64000) { clip++; continue; }
    R += a; G += b; B += c; n++;
  }
  return n ? { R: R / n, G: G / n, B: B / n, clip } : { clip };
}
function applyWB(t, ti, out) {
  const im = CUR(); if (!im) return; im.params.temp = t; im.params.tint = ti; refreshAll(); commit();
  toast(out ? `白平衡已設為 色溫 ${t}、色調 ${ti}（超出範圍，已到滑桿極限）` : `白平衡：色溫 ${t > 0 ? '+' : ''}${t}、色調 ${ti > 0 ? '+' : ''}${ti}`);
}
function pickWBAt(e) {
  const im = CUR(); if (!im || !state.previewData) return;
  const [sx, sy] = canvasPt(e); const iso = canvasToIso(sx, sy), Lm = Math.max(im.fullW, im.fullH);
  const s = previewSample(iso[0] * Lm, iso[1] * Lm, 4);
  if (!s || !s.R) { toast(s && s.clip ? '這裡過曝了，請點一個沒有過曝的白色或灰色區域' : '請點在照片上'); return; }
  const [t, ti, out] = wbFromRGB(s.R, s.G, s.B);
  state.pickWB = false; const b = $('#wbPick'); if (b) b.classList.remove('on');
  applyWB(t, ti, out);
}
// Auto white balance (LightCraft's weighting, MIT): average the as-shot linear colour, weighted towards low-chroma mid tones
// around 2^-2.5 of white; the white balance that makes that average neutral is the answer.
function autoWB() {
  const im = CUR(), pd = state.previewData; if (!im || !pd || pd.imId !== im.id) return;
  const d = pd.data, n = pd.w * pd.h, step = Math.max(1, Math.floor(n / 250000)); let R = 0, G = 0, B = 0, W = 0;
  for (let p = 0; p < n; p += step) {
    const i = p * 3, r = d[i] / 65535, g = d[i + 1] / 65535, b = d[i + 2] / 65535, y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y < 0.01 || y > 2) continue;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), ch = (mx - mn) / (mx + 1e-6);
    const w = (1 - ch) ** 2 * (1 - Math.min(Math.abs((Math.log2(y) + 2.5) / 4), 1)); if (w <= 0) continue;
    R += r * w; G += g * w; B += b * w; W += w;
  }
  if (W <= 0) { toast('這張照片沒有足夠的中性區域可以自動判斷'); return; }
  const [t, ti, out] = wbFromRGB(R / W, G / W, B / W); applyWB(t, ti, out);
}
$('#histo').addEventListener('click', () => {
  state.clipWarn = !state.clipWarn; $('#histo').classList.toggle('clip', state.clipWarn);
  toast(state.clipWarn ? '剪裁警告：開（紅色＝亮部過曝，藍色＝暗部全黑）' : '剪裁警告：關'); requestRender(false);
});

// ---------- history list and snapshots ----------
const PARAM_NAMES = (() => {
  const o = { hsl: 'HSL', curves: '點曲線', pcurve: '區域曲線', grade: '色調分級', masks: '局部調整', lens: '鏡頭校正', geo: '裁切／旋轉', film: '膠片模擬',
    bw: '黑白', bwmix: '黑白混色', calib: '相機校正', profile: '描述檔', profileAmt: '描述檔強度', spots: '污點修復' };
  for (const list of Object.values(SL)) for (const s of list) o[s[0]] = s[1];
  return o;
})();
function histLabel(a, b) {
  const ch = Object.keys(b).filter(k => k !== '_presetAmount' && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  if (!ch.length) return '（沒有變更）';
  if (ch.length > 3) return `${ch.length} 項設定（預設集或貼上）`;
  return ch.map(k => { const n = PARAM_NAMES[k] || k, v = b[k]; return typeof v === 'number' ? `${n} ${k === 'exposure' ? fmt.ev(v) : fmt.int(v)}` : n; }).join('、');
}
const snapKey = im => 'rawedit:snap:' + im.key;
function loadSnaps(im) { if (!im.snaps) { try { im.snaps = JSON.parse(KV.get(snapKey(im)) || '[]'); } catch { im.snaps = []; } } return im.snaps; }
function saveSnaps(im) { try { KV.set(snapKey(im), JSON.stringify(im.snaps || [])); } catch { toast('儲存空間不足，快照沒有存起來'); } }
function addSnapshot() {
  const im = CUR(); if (!im) return; const list = loadSnaps(im);
  const name = prompt('快照名稱：', '快照 ' + (list.length + 1)); if (!name) return;
  list.push({ name, t: Date.now(), params: stripAmount(im.params) }); saveSnaps(im); renderHistoryUI(); toast('已建立快照');
}
function renderHistoryUI() {
  const hl = $('#histList'), sl = $('#snapList'); if (!hl || !sl) return; const im = CUR();
  hl.innerHTML = ''; sl.innerHTML = ''; if (!im) return;
  const snaps = loadSnaps(im);
  if (!snaps.length) sl.append(el('div', { class: 'hint' }, '把目前的調整存成快照，之後可以隨時切回來比較。'));
  snaps.forEach((s, i) => sl.append(el('button', {
    onclick: () => { const geo = im.params.geo; im.params = mergeParams(s.params); im.presetId = null; refreshAll(); commit(); toast('已套用快照「' + s.name + '」'); },
    oncontextmenu: e => { e.preventDefault(); if (confirm('刪除快照「' + s.name + '」？')) { snaps.splice(i, 1); saveSnaps(im); renderHistoryUI(); } }
  }, el('span', {}, s.name), el('small', {}, new Date(s.t).toLocaleString() + ' · 長按刪除'))));
  const H = im.hist.map(j => JSON.parse(j));
  for (let i = H.length - 1; i >= 0; i--) {
    const label = i === 0 ? '開啟（起點）' : histLabel(H[i - 1], H[i]);
    hl.append(el('button', { class: (i === im.hi ? 'on' : '') + (i > im.hi ? ' future' : ''), onclick: () => { im.hi = i; im.params = JSON.parse(im.hist[i]); im.presetId = null; refreshAll(); updateUndoButtons(); saveEdits(im); } },
      el('span', {}, label), el('small', {}, '#' + i)));
  }
}

// ---------- selective copy / paste ----------
// [id, name, param keys, checked by default]
const COPY_GROUPS = [
  ['wb', '白平衡', ['temp', 'tint'], true], ['light', '光線', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dlighting'], true],
  ['presence', '鮮豔度／飽和度', ['vibrance', 'saturation'], true], ['profile', '描述檔／膠片', ['profile', 'profileAmt', 'film', 'camColor', 'lutRef'], true],
  ['hsl', 'HSL', ['hsl'], true], ['bw', '黑白', ['bw', 'bwmix'], true], ['curve', '曲線', ['curves', 'pcurve'], true], ['grade', '色調分級', ['grade'], true],
  ['fx', '效果', ['clarity', 'dehaze', 'texture', 'fade', 'vignette', 'vigMid', 'vigFeather', 'vigRound', 'vigHi', 'grain', 'grainSize', 'grainRough', 'glow'], true],
  ['detail', '細節', ['sharpen', 'sharpenRadius', 'sharpenMask', 'nrLum', 'nrColor'], true], ['calib', '相機校正', ['calib'], true], ['lens', '鏡頭校正', ['lens'], true],
  ['masks', '局部調整（遮罩）', ['masks'], false], ['spots', '污點修復', ['spots'], false], ['geo', '裁切與旋轉', ['geo'], false]];
function lastPasteGroups() {
  try { const g = JSON.parse(localStorage.getItem('rawedit:pastegroups') || 'null'); if (Array.isArray(g)) return g; } catch { }
  return COPY_GROUPS.filter(g => g[3]).map(g => g[0]);
}
function pasteSettings(all, groups) {
  const src = state.clipboard; if (!src) { toast('請先在「⋯」選單按「複製設定」'); return; }
  const keys = COPY_GROUPS.filter(g => groups.includes(g[0])).flatMap(g => g[2]);
  const targets = all ? images : [CUR()].filter(Boolean); let n = 0;
  for (const im of targets) {
    const np = clone(im.params); for (const k of keys) if (k in src) np[k] = clone(src[k]);
    if (JSON.stringify(np) === JSON.stringify(im.params)) continue;
    im.params = np; im.presetId = null; n++;
    if (im === CUR()) commit();
    else { const snap = JSON.stringify(np); im.hist = im.hist.slice(0, im.hi + 1); im.hist.push(snap); if (im.hist.length > 60) im.hist.shift(); im.hi = im.hist.length - 1; im.edited = true; saveEdits(im); }
  }
  refreshAll(); updateFilmstrip(); toast(n ? `已貼到 ${n} 張照片` : '沒有需要變更的照片');
}
function openPasteDialog(all) {
  if (!state.clipboard) { toast('請先在「⋯」選單按「複製設定」'); return; }
  $('#modalMenu').classList.remove('on');
  let m = $('#modalPaste');
  if (!m) { m = el('div', { class: 'modal', id: 'modalPaste' }); document.body.append(m); m.addEventListener('click', e => { if (e.target === m) m.classList.remove('on'); }); }
  const sel = new Set(lastPasteGroups()); const list = el('div', { class: 'pastelist' });
  for (const [id, name] of COPY_GROUPS) { const cb = el('input', { type: 'checkbox' }); cb.checked = sel.has(id); cb.onchange = () => cb.checked ? sel.add(id) : sel.delete(id); list.append(el('label', {}, cb, name)); }
  const go = a => { const g = [...sel]; try { localStorage.setItem('rawedit:pastegroups', JSON.stringify(g)); } catch { } m.classList.remove('on'); pasteSettings(a, g); };
  m.innerHTML = '';
  m.append(el('div', { class: 'sheet' }, el('h3', {}, '貼上哪些設定？'), list,
    el('div', { class: 'toolbar' }, el('button', { class: all ? '' : 'primary', onclick: () => go(false) }, '貼到這張'),
      el('button', { class: all ? 'primary' : '', onclick: () => go(true) }, `貼到全部 ${images.length} 張`), el('button', { onclick: () => m.classList.remove('on') }, '取消')),
    el('div', { class: 'hint' }, '貼上不會清掉照片原本的復原紀錄。快速鍵 Ctrl+V 會用上次勾選的項目。')));
  m.classList.add('on');
}

// ---------- colour pickers: point colour and mask colour range ----------
function linToOklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const srgbToLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
// colour as displayed (after all adjustments): read back the rendered result around the tapped point
function displayedColorAt(sx, sy) {
  const R = renderer.result, G = currentGeometry(); if (!R) return null;
  const f = screenToFrame(sx, sy); const x = Math.round(f[0] * R.w / G.outW), y = Math.round(f[1] * R.h / G.outH);
  if (x < 2 || y < 2 || x > R.w - 3 || y > R.h - 3) return null;
  const gl = renderer.gl, px = new Uint8Array(5 * 5 * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, R.fb); gl.readPixels(x - 2, y - 2, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let r = 0, g = 0, b = 0; for (let i = 0; i < 100; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
  return [r / 25, g / 25, b / 25];
}
function pickColorAt(e) {
  const im = CUR(); if (!im) return; const [sx, sy] = canvasPt(e);
  if (state.pickPC) {
    const c = displayedColorAt(sx, sy); if (!c) { toast('請點在照片上'); return; }
    const lab = linToOklab(srgbToLin(c[0]), srgbToLin(c[1]), srgbToLin(c[2]));
    im.params.pointColors = (im.params.pointColors || []).concat([{ L: lab[0], a: lab[1], b: lab[2], css: `rgb(${c.map(Math.round).join(',')})`, hue: 0, sat: 0, lum: 0, range: 40 }]);
    state.pickPC = false; const b = $('#pcPick'); if (b) b.classList.remove('on');
    refreshAll(); commit(); toast('已加入點顏色，拉下面的滑桿調整');
  } else if (state.pickCR) {
    const m = activeMask(); if (!m) { state.pickCR = false; return; }
    const iso = canvasToIso(sx, sy), Lm = Math.max(im.fullW, im.fullH); const s = previewSample(iso[0] * Lm, iso[1] * Lm, 3);
    if (!s || !s.R) { toast('請點在照片上'); return; }
    const U = baseUniforms(im.params), k = U.exposure / 65535; const lin = [s.R * k * U.wb[0], s.G * k * U.wb[1], s.B * k * U.wb[2]];
    const lab = linToOklab(...lin); const d = displayedColorAt(sx, sy);
    m.colorRange = Object.assign({ amt: 40 }, m.colorRange || {}, { on: true, L: lab[0], a: lab[1], b: lab[2], css: d ? `rgb(${d.map(Math.round).join(',')})` : '#888' });
    state.pickCR = false; const b = $('#crPick'); if (b) b.classList.remove('on');
    refreshLocalUI(); requestRender(false); commit(); toast('遮罩只會影響相近的顏色；用「顏色範圍寬度」調整');
  }
}
function refreshPointColorUI() {
  const box = $('#pcList'); if (!box) return; const im = CUR(); const list = im ? (im.params.pointColors || []) : [];
  for (const k of [...sliders.keys()]) if (k.startsWith('PC.')) sliders.delete(k);
  box.innerHTML = '';
  if (!list.length) { box.append(el('div', { class: 'hint' }, '用「＋ 吸取顏色」點照片上的某個顏色（例如膚色、天空、衣服），再單獨調整它的色相、飽和度和明度。')); return; }
  list.forEach((q, i) => {
    const del = el('button', { onclick: () => { im.params.pointColors = list.filter((_, j) => j !== i); refreshAll(); commit(); } }, '刪除');
    box.append(el('div', { class: 'pcitem' }, hdr('', del),
      makeSlider(`PC.${i}.hue`, '色相', -100, 100, 1, fmt.int, 'linear-gradient(90deg,#ff5c8a,#888,#7cd65f)'), makeSlider(`PC.${i}.sat`, '飽和度', -100, 100, 1, fmt.int),
      makeSlider(`PC.${i}.lum`, '明度', -100, 100, 1, fmt.int), makeSlider(`PC.${i}.range`, '範圍', 1, 100, 1, fmt.pos)));
    const h = box.lastChild.querySelector('.hdr span'); h.append(el('span', { class: 'pcsw', style: `background:${q.css || '#888'}` }), ' 點顏色 ' + (i + 1));
  });
  for (const k of sliders.keys()) if (k.startsWith('PC.')) sliders.get(k).update();
}

// ---------- spot removal (heal / clone), red eye, dust detection ----------
// Algorithms adapted from LightCraft (https://github.com/storytold/lightcraft), Copyright (c) 2026 ArtCraft Team and the
// LightCraft contributors, MIT License. Spots are applied on the CPU to a copy of the decoded source (scene-linear, before
// the shader), so the preview, histogram, thumbnails and the export all see them. Geometry is stored in "iso" units like masks.
// spot: { mode: 'heal'|'clone'|'redeye'|'pet', x, y, r, ox, oy, feather, opacity }  (r, offsets: fraction of the long edge)
const spotRadiusIso = s => 0.003 + Math.pow(s / 100, 1.5) * 0.08;
const healUI = { sel: -1 };
function healGeom(im) { // iso -> source px mapping helpers for the current source buffer
  const Lm = Math.max(im.fullW, im.fullH); const L = lensFor(im, im.params.lens || DEFAULTS.lens);
  const toSrcFull = (ix, iy) => L.on ? lensSourcePts(L.table, ix * Lm, iy * Lm, im.fullW, im.fullH)[0] : [ix * Lm, iy * Lm];
  return { Lm, toSrcFull };
}
function bilinear3(d, w, h, x, y, out) {
  x = Math.min(w - 1.001, Math.max(0, x - 0.5)); y = Math.min(h - 1.001, Math.max(0, y - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i00 = (y0 * w + x0) * 3, i10 = i00 + 3, i01 = i00 + w * 3, i11 = i01 + 3;
  for (let c = 0; c < 3; c++) out[c] = (d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) + (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy;
  return out;
}
function boxBlurInPlace(a, w, h, r) { // separable box blur with clamped edges (3 passes ~ Gaussian)
  if (r < 1) return; const t = new Float32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) { let s = 0; const o = y * w; for (let k = -r; k <= r; k++) s += a[o + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) { t[x] = s / (2 * r + 1); s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; } for (let x = 0; x < w; x++) a[o + x] = t[x]; }
  for (let x = 0; x < w; x++) { let s = 0; for (let k = -r; k <= r; k++) s += a[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) { t[y] = s / (2 * r + 1); s += a[Math.min(h - 1, y + r + 1) * w + x] - a[Math.max(0, y - r) * w + x]; } for (let y = 0; y < h; y++) a[y * w + x] = t[y]; }
}
const gauss3 = (a, w, h, sigma) => { const r = Math.max(1, Math.round(Math.sqrt(12 * sigma * sigma / 3 + 1) / 2)); for (let i = 0; i < 3; i++) boxBlurInPlace(a, w, h, r); };
// Heal / clone one circular spot in place. cx, cy, r, ox, oy in source px.
function healSpot(d, w, h, cx, cy, r, ox, oy, feather, opacity, heal) {
  const pad = r, x0 = Math.max(0, Math.floor(cx - r - pad)), y0 = Math.max(0, Math.floor(cy - r - pad)), x1 = Math.min(w, Math.ceil(cx + r + pad)), y1 = Math.min(h, Math.ceil(cy + r + pad));
  const bw = x1 - x0, bh = y1 - y0; if (bw < 2 || bh < 2) return;
  const n = bw * bh, alpha = new Float32Array(n), src = new Float32Array(n * 3), inner = r * (1 - feather / 100 * 0.8), tmp = [0, 0, 0];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const px = x0 + x + 0.5, py = y0 + y + 0.5, dd = Math.hypot(px - cx, py - cy), i = y * bw + x;
    const t = Math.min(1, Math.max(0, (dd - inner) / Math.max(r - inner, 1e-6))); alpha[i] = (1 - t * t * (3 - 2 * t)) * opacity / 100;
    bilinear3(d, w, h, px + ox, py + oy, tmp); src[i * 3] = tmp[0]; src[i * 3 + 1] = tmp[1]; src[i * 3 + 2] = tmp[2];
  }
  let low = null;
  if (heal) { // tone from the surroundings only: normalised convolution of (target - source) outside the spot
    const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = alpha[i] < 0.02 ? 1 : 0;
    const g = new Float32Array(out); const sig = Math.max(0.6 * r, 1); gauss3(g, bw, bh, sig); low = [];
    for (let c = 0; c < 3; c++) {
      const diff = new Float32Array(n); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const i = y * bw + x; diff[i] = (d[((y0 + y) * w + x0 + x) * 3 + c] - src[i * 3 + c]) * out[i]; }
      gauss3(diff, bw, bh, sig); for (let i = 0; i < n; i++) diff[i] /= Math.max(g[i], 1e-4); low.push(diff);
    }
  }
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = y * bw + x, a = alpha[i]; if (a <= 0) continue; const o = ((y0 + y) * w + x0 + x) * 3;
    for (let c = 0; c < 3; c++) { const tg = d[o + c], v = src[i * 3 + c] + (low ? low[c][i] : 0); d[o + c] = Math.max(0, Math.min(65535, Math.round(tg + (v - tg) * a))); }
  }
}
// Automatic source: compare the ring around the spot with rings around 48 candidates (3 distances x 16 angles).
function autoSpotSource(d, w, h, cx, cy, r, bad) { // bad(x, y): this place may not be the source
  const ring = (x, y, r0, r1) => { const o = []; const t = [0, 0, 0];
    for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2; for (const rr of [r0, (r0 + r1) / 2, r1]) { const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr; if (px < 0 || py < 0 || px >= w || py >= h) return null; bilinear3(d, w, h, px, py, t); o.push(t[0] / 65535, t[1] / 65535, t[2] / 65535); } }
    return o; };
  const A = ring(cx, cy, 1.05 * r, 1.6 * r); let best = null, bs = Infinity;
  for (const k of [2.4, 3.2, 4.2]) for (let i = 0; i < 16; i++) {
    const a = i / 16 * Math.PI * 2, ox = Math.cos(a) * k * r, oy = Math.sin(a) * k * r; if (!A) break; if (bad && bad(cx + ox, cy + oy)) continue;
    const B = ring(cx + ox, cy + oy, 1.05 * r, 1.6 * r); if (!B) continue;
    let S = 0; for (let j = 0; j < A.length; j++) { const q = Math.sqrt(Math.max(A[j], 0)) - Math.sqrt(Math.max(B[j], 0)); S += q * q; }
    const I = ring(cx + ox, cy + oy, 0.2 * r, 0.9 * r);
    if (I) { let mA = 0, cnt = 0; for (let j = 1; j < A.length; j += 3) { mA += Math.sqrt(A[j]); cnt++; } mA /= cnt; let v = 0, ci = 0; for (let j = 1; j < I.length; j += 3) { const q = Math.sqrt(I[j]) - mA; v += q * q; ci++; } S += v / ci * A.length * 0.5; }
    if (S < bs) { bs = S; best = [ox, oy]; }
  }
  return best || [2.5 * r, 0];
}
// Red eye / pet eye inside an ellipse (cx, cy, rx, ry in source px): detect the pupil, then neutralise it.
function fixEye(d, w, h, cx, cy, rx, ry, pet, darken, pupil) {
  let tot = 0, sx = 0, sy = 0, ns = 0, ymax = 0, ysum = 0; const S = [];
  for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) {
    const dx = (i + 0.5) / 40 * 2 - 1, dy = (j + 0.5) / 40 * 2 - 1; if (dx * dx + dy * dy > 1) continue;
    const px = Math.round(cx + dx * rx), py = Math.round(cy + dy * ry); if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const o = (py * w + px) * 3, R = d[o] / 65535, G = d[o + 1] / 65535, B = d[o + 2] / 65535, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B; ns++;
    S.push([px, py, R, G, B, Y]); ymax = Math.max(ymax, Y); ysum += Y;
  }
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (const [px, py, R, G, B, Y] of S) {
    let wgt = 0;
    if (pet) { if (ymax > 1e-6 && ymax >= 1.5 * ysum / Math.max(ns, 1)) wgt = sm(0.5, 0.8, Y / ymax); }
    else wgt = R > 1e-3 ? sm(0.22, 0.42, (R - Math.max(G, B)) / (R + G + B + 1e-6)) : 0;
    tot += wgt; sx += wgt * px; sy += wgt * py;
  }
  let pc = [cx, cy], pr = 0.5 * Math.min(rx, ry);
  if (tot >= 3) { pc = [sx / tot, sy / tot]; pr = Math.sqrt(tot / ns * rx * ry); }
  pr = Math.max(0.5, Math.min(pr * (0.5 + pupil / 100), Math.max(rx, ry) * 1.1));
  const k = darken / 100, x0 = Math.max(0, Math.floor(pc[0] - pr * 1.4)), x1 = Math.min(w, Math.ceil(pc[0] + pr * 1.4)), y0 = Math.max(0, Math.floor(pc[1] - pr * 1.4)), y1 = Math.min(h, Math.ceil(pc[1] + pr * 1.4));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const dd = Math.hypot(x + 0.5 - pc[0], y + 0.5 - pc[1]) / pr, o = (y * w + x) * 3; let R = d[o], G = d[o + 1], B = d[o + 2];
    if (pet) { const m = 1 - sm(0.95, 1.2, dd); const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B; const t = Math.min(Y, 0.04 * 65535) * (1 - 0.85 * k); R += (t - R) * m; G += (t - G) * m; B += (t - B) * m; }
    else { const m = 1 - sm(1.0, 1.35, dd); const red = (R - Math.max(G, B)) / Math.max(R, 1); const a = m * sm(0.25, 0.5, red); const nv = 0.5 * (G + B) * (1 - 0.9 * k); R += (nv - R) * a; G += (nv - G) * a; B += (nv - B) * a; }
    d[o] = Math.max(0, Math.round(R)); d[o + 1] = Math.max(0, Math.round(G)); d[o + 2] = Math.max(0, Math.round(B));
  }
}
// Apply every spot, in order, to a source buffer (w x h, full px = source px * scale).
function applySpotsToBuffer(d, w, h, scale, spots, im) {
  const { Lm, toSrcFull } = healGeom(im);
  for (const sp of spots) {
    const c = toSrcFull(sp.x, sp.y), cx = c[0] / scale, cy = c[1] / scale, r = Math.max(1, sp.r * Lm / scale);
    if (sp.mode === 'redeye' || sp.mode === 'pet') { fixEye(d, w, h, cx, cy, r, r * 0.8, sp.mode === 'pet', sp.darken ?? 50, sp.pupil ?? 50); continue; }
    const s = toSrcFull(sp.x + sp.ox, sp.y + sp.oy);
    healSpot(d, w, h, cx, cy, r, s[0] / scale - cx, s[1] / scale - cy, sp.feather ?? 50, sp.opacity ?? 100, sp.mode !== 'clone');
  }
}
// Re-apply spots to the preview source when they changed (keeps the decoded original untouched in state.previewData).
function refreshSpotSource(im, force) {
  const pd = state.previewData; if (!im || !pd || pd.imId !== im.id) return;
  const spots = im.params.spots || [], sig = JSON.stringify(spots);
  if (!force && sig === healUI.sig && healUI.imId === im.id) return;
  healUI.sig = sig; healUI.imId = im.id;
  let data = pd.data; if (spots.length) { data = new Uint16Array(pd.data); applySpotsToBuffer(data, pd.w, pd.h, pd.scale, spots, im); }
  if (!renderer.updateSourceData(data, pd.w, pd.h)) renderer.setSource(data, pd.w, pd.h, pd.scale, im.fullW, im.fullH);
  requestRender(false);
}
function addSpotAt(ix, iy) {
  const im = CUR(), pd = state.previewData; if (!im || !pd) return;
  const mode = state.tool.healMode || 'heal'; const r = spotRadiusIso(state.tool.spotSize ?? 25);
  const sp = { mode, x: ix, y: iy, r, ox: 0, oy: 0, feather: state.tool.spotFeather ?? 50, opacity: 100, size: state.tool.spotSize ?? 25 };
  if (mode === 'redeye' || mode === 'pet') { sp.r = r * 1.4; sp.darken = 50; sp.pupil = 50; }
  else { // pick the source once on the preview and store it, so preview and export agree
    const { Lm, toSrcFull } = healGeom(im); const c = toSrcFull(ix, iy);
    const o = autoSpotSource(pd.data, pd.w, pd.h, c[0] / pd.scale, c[1] / pd.scale, Math.max(1, r * Lm / pd.scale));
    sp.ox = o[0] * pd.scale / Lm; sp.oy = o[1] * pd.scale / Lm;
  }
  im.params.spots = (im.params.spots || []).concat([sp]); healUI.sel = im.params.spots.length - 1;
  refreshSpotSource(im); refreshHealUI(); commit(); drawOverlay();
}
// Dust detection on the rendered image (useful for film scans): small dark blobs on smooth surroundings become heal spots.
function detectDust(sens = 50) {
  const im = CUR(); if (!im || !renderer.src) return;
  const HU = uniformsFromParams(im.params, im); HU.showMask = -1; HU.clipWarn = 0;
  const G = geometry(im.params.geo, im.fullW, im.fullH, true); const { px, w, h } = renderer.readSmall(HU, G, 1600, 'dust');
  const n = w * h, l = new Float32Array(n); for (let i = 0; i < n; i++) l[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  const long = Math.max(w, h), around = new Float32Array(l); gauss3(around, w, h, Math.max(0.012 * long, 2));
  const tex = new Float32Array(n); for (let i = 0; i < n; i++) tex[i] = Math.abs(l[i] - around[i]); gauss3(tex, w, h, Math.max(0.02 * long, 3));
  const minDark = 0.03 - 0.022 * sens / 100, cand = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const dk = Math.max(around[i] - l[i], 0); cand[i] = dk > minDark && dk > 3 * tex[i] && l[i] > 0.08 ? 1 : 0; }
  const seen = new Uint8Array(n), found = [], maxN = Math.pow(0.02 * long, 2) * 4;
  for (let s = 0; s < n; s++) {
    if (!cand[s] || seen[s]) continue; const st = [s]; seen[s] = 1; let cnt = 0, mx = 0, my = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, peak = 0, big = false;
    while (st.length) { const p = st.pop(), x = p % w, y = (p - x) / w; cnt++; mx += x; my += y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); peak = Math.max(peak, around[p] - l[p]);
      if (cnt > maxN) { big = true; } for (const q of [p - 1, p + 1, p - w, p + w]) { if (q < 0 || q >= n || seen[q] || !cand[q]) continue; if (Math.abs((q % w) - x) > 1) continue; seen[q] = 1; if (!big) st.push(q); } }
    if (big) continue; const bw = x1 - x0 + 1, bh = y1 - y0 + 1, r = Math.max(bw, bh) / 2;
    if (r < 0.0015 * long || r > 0.02 * long || Math.max(bw, bh) / Math.min(bw, bh) > 1.8 || cnt < 0.45 * bw * bh) continue;
    // the surroundings must be smooth: a ring at 1.6r..3r around the blob may vary much less than the blob is dark (rejects twigs, texture)
    { const cx0 = mx / cnt, cy0 = my / cnt; let m = 0, m2 = 0, k = 0;
      for (let a = 0; a < 32; a++) for (const rr of [1.6 * r + 1, 2.3 * r + 1.5, 3 * r + 2]) { const x = Math.round(cx0 + Math.cos(a / 32 * 6.2832) * rr), y = Math.round(cy0 + Math.sin(a / 32 * 6.2832) * rr); if (x < 0 || y < 0 || x >= w || y >= h) continue; const v = l[y * w + x]; m += v; m2 += v * v; k++; }
      if (k < 40) continue; m /= k; const sd = Math.sqrt(Math.max(0, m2 / k - m * m)); if (sd > peak * 0.2) continue;
      // a line (twig, wire, edge) crossing the blob shows up as dark samples on the ring; real dust is an isolated speck
      let hits = 0; for (let a = 0; a < 32; a++) for (const rr of [2.3 * r + 1.5, 3 * r + 2]) { const x = Math.round(cx0 + Math.cos(a / 32 * 6.2832) * rr), y = Math.round(cy0 + Math.sin(a / 32 * 6.2832) * rr); if (x >= 0 && y >= 0 && x < w && y < h && l[y * w + x] < m - 0.5 * peak) hits++; }
      if (hits >= 2) continue; }
    found.push({ fx: (mx / cnt + 0.5) / w, fy: (my / cnt + 0.5) / h, r: r / long * 1.6, s: peak });
  }
  found.sort((a, b) => b.s - a.s); const top = found.slice(0, 60);
  if (!top.length) { toast('沒有找到明顯的灰塵'); return 0; }
  const Lm = Math.max(im.fullW, im.fullH), pd = state.previewData, { toSrcFull } = healGeom(im); const add = [];
  for (const f of top) { // detected on the uncropped output frame -> iso
    const p = mapPt(G.m, f.fx * G.outW, f.fy * G.outH), ix = p[0] / Lm, iy = p[1] / Lm, r = f.r * Math.max(G.outW, G.outH) / Lm;
    const c = toSrcFull(ix, iy), o = autoSpotSource(pd.data, pd.w, pd.h, c[0] / pd.scale, c[1] / pd.scale, Math.max(1, r * Lm / pd.scale));
    add.push({ mode: 'heal', x: ix, y: iy, r, ox: o[0] * pd.scale / Lm, oy: o[1] * pd.scale / Lm, feather: 50, opacity: 100, dust: 1 });
  }
  im.params.spots = (im.params.spots || []).concat(add); refreshSpotSource(im); refreshHealUI(); commit(); drawOverlay();
  toast(`找到並修掉 ${add.length} 個灰塵點，可以點選個別的點調整或刪除`); return add.length;
}
function healHit(sx, sy) {
  const im = CUR(); if (!im) return null; const sp = im.params.spots || []; const R = 14 * dprNow();
  for (let i = sp.length - 1; i >= 0; i--) {
    const s = sp[i], c = isoToCanvas(s.x, s.y), e = isoToCanvas(s.x + s.r, s.y), rr = Math.max(R, Math.hypot(e[0] - c[0], e[1] - c[1]));
    if (s.mode === 'heal' || s.mode === 'clone') { const q = isoToCanvas(s.x + s.ox, s.y + s.oy); if (Math.hypot(sx - q[0], sy - q[1]) < rr) return { i, part: 'src' }; }
    if (Math.hypot(sx - c[0], sy - c[1]) < rr) return { i, part: 'dst' };
  }
  return null;
}
function drawHealOverlay(ctx) {
  const im = CUR(); const sp = im.params.spots || []; const dpr = dprNow();
  sp.forEach((s, i) => {
    const c = isoToCanvas(s.x, s.y), e = isoToCanvas(s.x + s.r, s.y), rr = Math.hypot(e[0] - c[0], e[1] - c[1]); const on = i === healUI.sel;
    ctx.lineWidth = (on ? 2 : 1.2) * dpr; ctx.strokeStyle = on ? '#fff' : 'rgba(255,255,255,0.7)';
    ctx.beginPath(); ctx.arc(c[0], c[1], rr, 0, Math.PI * 2); ctx.stroke();
    if (s.mode === 'heal' || s.mode === 'clone') {
      const q = isoToCanvas(s.x + s.ox, s.y + s.oy); ctx.setLineDash([4 * dpr, 3 * dpr]); ctx.strokeStyle = on ? '#7fb6ff' : 'rgba(127,182,255,0.6)';
      ctx.beginPath(); ctx.arc(q[0], q[1], rr, 0, Math.PI * 2); ctx.stroke();
      const dx = q[0] - c[0], dy = q[1] - c[1], dl = Math.hypot(dx, dy) || 1; ctx.beginPath(); ctx.moveTo(c[0] + dx / dl * rr, c[1] + dy / dl * rr); ctx.lineTo(q[0] - dx / dl * rr, q[1] - dy / dl * rr); ctx.stroke(); ctx.setLineDash([]);
    } else { ctx.strokeStyle = on ? '#ff6b6b' : 'rgba(255,107,107,0.7)'; ctx.beginPath(); ctx.arc(c[0], c[1], rr * 0.5, 0, Math.PI * 2); ctx.stroke(); }
  });
}
const HEAL_MODES = [['heal', '修復'], ['clone', '仿製'], ['redeye', '紅眼'], ['pet', '寵物眼']];
function buildHealPanel(sec) {
  sec.append(hdr('污點修復', el('button', { onclick: () => { const im = CUR(); if (!im || !(im.params.spots || []).length) return; if (!confirm('清除這張照片的全部修復點？')) return; im.params.spots = []; healUI.sel = -1; refreshSpotSource(im); refreshHealUI(); commit(); drawOverlay(); } }, '全部清除')));
  const seg = el('div', { class: 'seg' }); healUI.seg = seg;
  for (const [k, n] of HEAL_MODES) seg.append(el('button', { 'data-m': k, onclick: () => { state.tool.healMode = k; refreshHealUI(); } }, n));
  sec.append(el('div', { class: 'row', style: 'margin:6px 0' }, seg));
  sec.append(makeSlider('T.spotSize', '新增點的大小', 1, 100, 1, fmt.pos), makeSlider('T.spotFeather', '新增點的羽化', 0, 100, 1, fmt.pos));
  sec.append(el('div', { class: 'hint' }, IS_TOUCH ? '點一下照片放修復點，來源會自動挑選；拖曳白圈移動位置，拖曳藍色虛線圈換來源。雙指可縮放。' : '點一下照片放修復點，來源會自動挑選；拖曳白圈移動位置，拖曳藍色虛線圈換來源。滾輪縮放。'));
  healUI.edit = el('div', {}); sec.append(healUI.edit);
  sec.append(hdr('皮膚瑕疵（AI）'), el('div', { class: 'toolbar' }, el('button', { title: 'AI 找出臉上的痘痘與斑點，各放一個修復點（在這台裝置上跑，不上傳）', onclick: () => aiBlemish() }, '去除瑕疵（AI）')), makeSlider('T.blemSens', '偵測靈敏度', 0, 100, 1, fmt.pos),
    el('div', { class: 'hint' }, '第一次要下載約 36 MB 的模型，每張臉要算幾秒到十幾秒。調整靈敏度後再按一次會馬上重算；每個點都可以點選後刪除或移動。'));
  sec.append(hdr('灰塵（底片掃描）'), el('div', { class: 'toolbar' }, el('button', { onclick: () => detectDust(state.tool.dustSens ?? 30) }, '自動偵測灰塵')), makeSlider('T.dustSens', '偵測靈敏度', 0, 100, 1, fmt.pos));
  refreshHealUI();
}
function refreshHealUI() {
  if (!healUI.seg) return; const im = CUR(); const mode = state.tool.healMode || 'heal';
  [...healUI.seg.children].forEach(b => b.classList.toggle('on', b.dataset.m === mode));
  for (const k of [...sliders.keys()]) if (k.startsWith('S.')) sliders.delete(k);
  healUI.edit.innerHTML = ''; const sp = im ? (im.params.spots || []) : [];
  if (healUI.sel >= sp.length) healUI.sel = -1;
  if (!sp.length) return; healUI.edit.append(el('div', { class: 'hint' }, `共 ${sp.length} 個修復點${healUI.sel >= 0 ? '，正在編輯第 ' + (healUI.sel + 1) + ' 個' : '，點一下圓圈可以編輯'}`));
  if (healUI.sel < 0) return; const s = sp[healUI.sel];
  healUI.edit.append(hdr('選取的點', el('button', { class: 'danger', onclick: () => { im.params.spots = sp.filter((_, j) => j !== healUI.sel); healUI.sel = -1; refreshSpotSource(im); refreshHealUI(); commit(); drawOverlay(); } }, '刪除')));
  healUI.edit.append(makeSlider('S.size', '大小', 1, 100, 1, fmt.pos));
  if (s.mode === 'heal' || s.mode === 'clone') healUI.edit.append(makeSlider('S.feather', '羽化', 0, 100, 1, fmt.pos), makeSlider('S.opacity', '不透明度', 0, 100, 1, fmt.pos));
  else healUI.edit.append(makeSlider('S.pupil', '瞳孔大小', 0, 100, 1, fmt.pos), makeSlider('S.darken', '變暗', 0, 100, 1, fmt.pos));
  for (const k of sliders.keys()) if (k.startsWith('S.')) sliders.get(k).update();
}

// ---------- perspective transform, Upright, auto straighten ----------
// Adapted from LightCraft (https://github.com/storytold/lightcraft), Copyright (c) 2026 ArtCraft Team and the LightCraft
// contributors, MIT License. Homographies act on centred coordinates q = (p - centre) / (long edge / 2) of the oriented,
// lens-corrected image and map lens-corrected -> transformed (rendering samples with the inverse). Row-major 3x3 arrays.
const H3 = {
  I: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  mul: (A, B) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]; return o; },
  inv: A => { const [a, b, c, d, e, f, g, h, i] = A; const C = [e * i - f * h, -(b * i - c * h), b * f - c * e, -(d * i - f * g), a * i - c * g, -(a * f - c * d), d * h - e * g, -(a * h - b * g), a * e - b * d]; const det = a * C[0] + b * C[3] + c * C[6]; return C.map(v => v / det); },
  ap: (H, x, y) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; },
  isI: H => !H || H.every((v, i) => Math.abs(v - H3.I[i]) < 1e-9),
};
const diag3 = (a, b, c) => [a, 0, 0, 0, b, 0, 0, 0, c];
function recentreH(H) { // keep the centre fixed and preserve local area there
  const o = H3.ap(H, 0, 0); const T = H3.mul([1, 0, -o[0], 0, 1, -o[1], 0, 0, 1], H);
  const e = 1e-4, p0 = H3.ap(T, 0, 0), px = H3.ap(T, e, 0), py = H3.ap(T, 0, e);
  const J = [(px[0] - p0[0]) / e, (py[0] - p0[0]) / e, (px[1] - p0[1]) / e, (py[1] - p0[1]) / e];
  const s = 1 / Math.sqrt(Math.abs(J[0] * J[3] - J[1] * J[2])); return H3.mul(diag3(s, s, 1), T);
}
const rotHom = (R, f) => H3.mul(H3.mul(diag3(f, f, 1), R), diag3(1 / f, 1 / f, 1));
const rotX3 = a => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const rotY3 = a => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const TR_F = 1.5, TR_KMAX = 0.5;
function manualH(tr) {
  if (!tr) return H3.I; let H = H3.I; const v = tr.v || 0, h = tr.h || 0;
  if (v || h) H = recentreH(rotHom(H3.mul(rotY3(h / 100 * TR_KMAX), rotX3(-v / 100 * TR_KMAX)), TR_F));
  if (tr.rot) { const a = tr.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); H = H3.mul([c, -s, 0, s, c, 0, 0, 0, 1], H); }
  if (tr.asp) { const k = Math.pow(2, tr.asp / 200); H = H3.mul(diag3(1 / k, k, 1), H); }
  const sc = Math.max(0.1, Math.min(10, (tr.scale ?? 100) / 100)); if (sc !== 1) H = H3.mul(diag3(sc, sc, 1), H);
  if (tr.ox || tr.oy) H = H3.mul([1, 0, (tr.ox || 0) / 100 * 0.5, 0, 1, -(tr.oy || 0) / 100 * 0.5, 0, 0, 1], H);
  return H;
}
// Pixel-space homography (column-major, for mmul): transformed oriented px -> lens-corrected oriented px; null if identity.
function perspPx(geo, Wr, Hr) {
  const Ht = H3.mul(manualH(geo.tr), geo.upright || H3.I); if (H3.isI(Ht)) return null;
  const L = Math.max(Wr, Hr) / 2, cx = Wr / 2, cy = Hr / 2;
  const P = H3.mul(H3.mul([L, 0, cx, 0, L, cy, 0, 0, 1], H3.inv(Ht)), [1 / L, 0, -cx / L, 0, 1 / L, -cy / L, 0, 0, 1]);
  return [P[0], P[3], P[6], P[1], P[4], P[7], P[2], P[5], P[8]];
}

// --- analysis image + line segments (CPU, ~1024 px) ---
function uprightImage(im) {
  const g0 = Object.assign({}, im.params.geo, { angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, tr: null, upright: null });
  const G = geometry(g0, im.fullW, im.fullH, true); const U = uniformsFromParams(im.params, im); U.showMask = -1; U.clipWarn = 0;
  const maxW = Math.round(1024 * G.outW / Math.max(G.outW, G.outH)); const { px, w, h } = renderer.readSmall(U, G, maxW, 'upright');
  const v = new Float32Array(w * h); for (let i = 0; i < w * h; i++) v[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  return { v, w, h };
}
function detectSegments(img) {
  const { w, h } = img, n = w * h, v = new Float32Array(img.v); gauss3(v, w, h, 0.8);
  const mag = new Float32Array(n), ang = new Float32Array(n), vals = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, a = v[i - w - 1], b = v[i - w], c = v[i - w + 1], d = v[i - 1], f = v[i + 1], g = v[i + w - 1], hh = v[i + w], k = v[i + w + 1];
    const gx = (c + 2 * f + k) - (a + 2 * d + g), gy = (g + 2 * hh + k) - (a + 2 * b + c);
    mag[i] = Math.hypot(gx, gy) / 8; let an = Math.atan2(gy, gx) + Math.PI / 2; an = ((an % Math.PI) + Math.PI) % Math.PI; ang[i] = an; if (mag[i] > 1e-4) vals.push(mag[i]);
  }
  if (vals.length < 32) return [];
  vals.sort((p, q) => p - q); const thr = Math.max(0.35 * vals[Math.floor(vals.length * 0.9)], 0.008);
  const seeds = []; for (let i = 0; i < n; i++) if (mag[i] > thr) seeds.push(i); seeds.sort((p, q) => mag[q] - mag[p]);
  const used = new Uint8Array(n), segs = [], long = Math.max(w, h), L = long / 2, TOL = 22.5 * Math.PI / 180;
  for (const s of seeds) {
    if (used[s]) continue; used[s] = 1; const reg = [s]; let C2 = Math.cos(2 * ang[s]) * mag[s], S2 = Math.sin(2 * ang[s]) * mag[s];
    for (let q = 0; q < reg.length; q++) {
      const p = reg[q], x = p % w, y = (p - x) / w; const mean = 0.5 * Math.atan2(S2, C2);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue; const xx = x + dx, yy = y + dy; if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) continue;
        const j = yy * w + xx; if (used[j] || mag[j] <= thr) continue;
        let df = Math.abs(ang[j] - mean) % Math.PI; if (df > Math.PI / 2) df = Math.PI - df; if (df > TOL) continue;
        used[j] = 1; reg.push(j); C2 += Math.cos(2 * ang[j]) * mag[j]; S2 += Math.sin(2 * ang[j]) * mag[j];
      }
    }
    if (reg.length < 12) continue;
    let W = 0, mx = 0, my = 0; for (const p of reg) { const x = p % w, y = (p - x) / w; W += mag[p]; mx += mag[p] * x; my += mag[p] * y; } mx /= W; my /= W;
    let sxx = 0, syy = 0, sxy = 0; for (const p of reg) { const x = p % w - mx, y = (p - (p % w)) / w - my; sxx += mag[p] * x * x; syy += mag[p] * y * y; sxy += mag[p] * x * y; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th); let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of reg) { const x = p % w - mx, y = (p - (p % w)) / w - my, along = x * ux + y * uy, across = -x * uy + y * ux; a0 = Math.min(a0, along); a1 = Math.max(a1, along); b0 = Math.min(b0, across); b1 = Math.max(b1, across); }
    const len = a1 - a0, wid = b1 - b0; if (len < 0.04 * long || len / Math.max(wid, 1) < 5) continue;
    const P0 = [(mx + a0 * ux + 0.5 - w / 2) / L, (my + a0 * uy + 0.5 - h / 2) / L], P1 = [(mx + a1 * ux + 0.5 - w / 2) / L, (my + a1 * uy + 0.5 - h / 2) / L];
    const lh = [P0[1] - P1[1], P1[0] - P0[0], P0[0] * P1[1] - P1[0] * P0[1]], nn = Math.hypot(lh[0], lh[1]);
    const dx = P1[0] - P0[0], dy = P1[1] - P0[1], sl = Math.hypot(dx, dy);
    segs.push({ p0: P0, p1: P1, m: [(P0[0] + P1[0]) / 2, (P0[1] + P1[1]) / 2], d: [dx / sl, dy / sl], len: sl, l: lh.map(t => t / nn), tilt: Math.acos(Math.min(1, Math.abs(dy) / sl)) * 180 / Math.PI });
  }
  return segs;
}
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return a.map(t => t / n); };
function vpErr(s, v) { // degrees between the segment and the direction from its midpoint to the vanishing point
  let dx, dy; if (Math.abs(v[2]) > 1e-9) { dx = v[0] / v[2] - s.m[0]; dy = v[1] / v[2] - s.m[1]; } else { dx = v[0]; dy = v[1]; }
  const n = Math.hypot(dx, dy); if (n < 1e-12) return 90; return Math.acos(Math.min(1, Math.abs((dx * s.d[0] + dy * s.d[1]) / n))) * 180 / Math.PI;
}
function smallestEigvec3(A) { // Jacobi on a symmetric 3x3
  const a = [[A[0], A[1], A[2]], [A[3], A[4], A[5]], [A[6], A[7], A[8]]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 50; it++) {
    let p = 0, q = 1; if (Math.abs(a[0][2]) > Math.abs(a[p][q])) { p = 0; q = 2; } if (Math.abs(a[1][2]) > Math.abs(a[p][q])) { p = 1; q = 2; }
    if (Math.abs(a[p][q]) < 1e-14) break; const th = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
    for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
    for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
  }
  let m = 0; for (let i = 1; i < 3; i++) if (a[i][i] < a[m][m]) m = i; return [V[0][m], V[1][m], V[2][m]];
}
function findVP(fam, vertical) {
  const top = fam.slice().sort((a, b) => b.len - a.len).slice(0, 60); if (top.length < 2) return null;
  let best = null, bs = 0;
  for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
    const v = norm3(cross3(top[i].l, top[j].l)); let sc = 0; for (const s of fam) if (vpErr(s, v) < 1.5) sc += s.len; if (sc > bs) { bs = sc; best = v; }
  }
  if (!best) return null; const inl = fam.filter(s => vpErr(s, best) < 3); if (inl.length < 2) return null;
  const A = new Array(9).fill(0); for (const s of inl) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) A[r * 3 + c] += s.len * s.l[r] * s.l[c];
  const v = smallestEigvec3(A); const inl2 = fam.filter(s => vpErr(s, v) < 3); const famLen = fam.reduce((a, s) => a + s.len, 0), inLen = inl2.reduce((a, s) => a + s.len, 0);
  const ms = inl2.map(s => vertical ? s.m[0] : s.m[1]); const spread = ms.length ? Math.max(...ms) - Math.min(...ms) : 0;
  const finiteNear = Math.abs(v[2]) > 1e-9 && Math.abs(v[0] / v[2]) < 2 && Math.abs(v[1] / v[2]) < 2;
  const reliable = inl2.length >= 3 && inLen >= 0.5 && spread >= 0.4 && inLen >= 0.6 * famLen && !finiteNear;
  return { v, reliable, inliers: inl2 };
}
function rotBetween(a, b) { // Rodrigues: minimal rotation taking unit a onto unit b
  const k = cross3(a, b), s = Math.hypot(k[0], k[1], k[2]), c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; if (s < 1e-12) return H3.I.slice();
  const K = [0, -k[2], k[1], k[2], 0, -k[0], -k[1], k[0], 0], K2 = H3.mul(K, K), f = (1 - c) / (s * s);
  return H3.I.map((v, i) => v + K[i] + K2[i] * f);
}
const rotAngleDeg = R => Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) * 180 / Math.PI;
const vdir = (v, f) => norm3([v[0] / f, v[1] / f, v[2]]);
function levelAngle(segs, maxDev = 45, minLines = 2) { // length-weighted median deviation, with a consensus test
  const hz = segs.filter(s => s.tilt > 60), vt = segs.filter(s => s.tilt < 30), sl = a => a.reduce((t, s) => t + s.len, 0);
  const useH = sl(hz) >= 0.5 * sl(vt), fam = useH ? hz : vt; if (fam.length < minLines) return null;
  const dev = fam.map(s => { let d = useH ? Math.atan2(s.d[1], s.d[0]) * 180 / Math.PI : -Math.atan2(s.d[0], s.d[1]) * 180 / Math.PI; while (d > 90) d -= 180; while (d <= -90) d += 180; return { d, len: s.len }; }).filter(o => Math.abs(o.d) <= maxDev);
  if (dev.length < minLines) return null; dev.sort((a, b) => a.d - b.d); const tot = sl(dev); let acc = 0, med = dev[0].d; for (const o of dev) { acc += o.len; if (acc >= tot / 2) { med = o.d; break; } }
  const agree = dev.filter(o => Math.abs(o.d - med) <= 2).reduce((t, o) => t + o.len, 0); if (agree < 0.5 * tot) return null; return -med;
}
const rotH = deg => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
function solveUpright(segs, mode) {
  const vt = segs.filter(s => s.tilt < 30), hz = segs.filter(s => s.tilt > 60);
  const V = findVP(vt, true), Hh = findVP(hz, false);
  const vertical = () => { if (!V || !V.reliable) return null; let d = vdir(V.v, TR_F); if (d[1] < 0) d = d.map(t => -t); const R = rotBetween(d, [0, 1, 0]); return { H: recentreH(rotHom(R, TR_F)), ang: rotAngleDeg(R) }; };
  const full = () => {
    if (!V || !V.reliable || !Hh || !Hh.reliable) return null; const v = V.v, h = Hh.v; let f = TR_F;
    if (Math.abs(v[2]) > 0.02 && Math.abs(h[2]) > 0.02) { const f2 = -((v[0] / v[2]) * (h[0] / h[2]) + (v[1] / v[2]) * (h[1] / h[2])); if (f2 > 0 && Math.sqrt(f2) >= 0.5 && Math.sqrt(f2) <= 6) f = Math.sqrt(f2); }
    let dv = vdir(v, f); if (dv[1] < 0) dv = dv.map(t => -t); let dh = vdir(h, f); if (dh[0] < 0) dh = dh.map(t => -t);
    const k = dh[0] * dv[0] + dh[1] * dv[1] + dh[2] * dv[2], r1 = norm3([dh[0] - k * dv[0], dh[1] - k * dv[1], dh[2] - k * dv[2]]), r3 = cross3(r1, dv);
    const R = [...r1, ...dv, ...r3]; return { H: recentreH(rotHom(R, f)), ang: rotAngleDeg(R) };
  };
  const level = () => { const a = levelAngle(segs); return a == null ? null : { H: rotH(a), ang: Math.abs(a), deg: a }; };
  if (mode === 'level') return level(); if (mode === 'vertical') return vertical() || level(); if (mode === 'full') return full() || vertical() || level();
  if (mode === 'auto') { const f = full(); if (f && f.ang < 20) return f; const v = vertical(); if (v && v.ang < 25) return v; const l = level(); if (l && Math.abs(l.deg) <= 5) return l; return null; }
  return null;
}
function computeUpright(mode) {
  const im = CUR(); if (!im || !renderer.src) return; const g = im.params.geo;
  if (mode === 'off') { g.upright = null; g.uprightMode = 'off'; refreshAll(); fitView(); commit(); return; }
  const t0 = performance.now(); const segs = detectSegments(uprightImage(im)); const r = solveUpright(segs, mode);
  if (!r) { toast('找不到足夠可靠的直線，這張照片不適合自動校正'); return; }
  g.upright = r.H; g.uprightMode = mode; if (g.constrain === undefined) g.constrain = true; refreshAll(); fitView(); commit();
  toast(`Upright：已校正（偵測到 ${segs.length} 條線，${Math.round(performance.now() - t0)} ms）`);
}
// Auto straighten: plumb lines, then long lines, then a horizon search; result is the crop angle (max 5 degrees).
function horizonAngle(img) {
  const { w, h } = img, v = new Float32Array(img.v); gauss3(v, w, h, 1.5); const k = 4; if (w < 32 || h < 4 * k + 8) return null;
  const cols = []; for (let x = 0; x < w; x += 4) cols.push(x);
  const P = new Float32Array((h + 1) * cols.length); cols.forEach((x, ci) => { let s = 0; for (let y = 0; y < h; y++) { P[ci * (h + 1) + y] = s; s += v[y * w + x]; } P[ci * (h + 1) + h] = s; });
  const diff = (ci, y) => { const o = ci * (h + 1); return ((P[o + y] - P[o + y - k]) - (P[o + y + k] - P[o + y])) / k; };
  const all = []; for (let ci = 0; ci < cols.length; ci += 2) for (let y = k; y < h - k; y += 2) { const d = Math.abs(diff(ci, y)); if (d > 0) all.push(d); }
  if (all.length < 100) return null; all.sort((a, b) => a - b); const norm = Math.max(all[Math.floor(all.length * 0.99)], 1e-4);
  const y0 = Math.max(Math.ceil(0.05 * h), k), y1 = Math.min(Math.floor(0.95 * h), h - k), buf = new Float32Array(cols.length);
  const score = (tn, b, sg) => { let n = 0; for (let ci = 0; ci < cols.length; ci++) { const y = Math.round(b + tn * (cols[ci] - w / 2)); if (y < y0 || y >= y1) continue; buf[n++] = sg * diff(ci, y); } if (n * 5 < cols.length * 4) return -Infinity; const a = buf.subarray(0, n).sort(); return a[Math.floor(n * 0.3)]; };
  let best = -Infinity, bd = 0, bb = 0, bsg = 1;
  for (const sg of [1, -1]) for (let deg = -10; deg <= 10; deg += 0.25) { const tn = Math.tan(deg * Math.PI / 180); for (let b = y0; b < y1; b += 4) { const s = score(tn, b, sg); if (s > best) { best = s; bd = deg; bb = b; bsg = sg; } } }
  for (let deg = bd - 0.3; deg <= bd + 0.3; deg += 0.02) { const tn = Math.tan(deg * Math.PI / 180); for (let b = bb - 3; b <= bb + 3; b += 0.5) { const s = score(tn, b, bsg); if (s > best) { best = s; bd = deg; bb = b; } } }
  return best / norm >= 0.3 && Math.abs(bd) <= 5 ? -bd : null;
}
function autoStraighten() {
  const im = CUR(); if (!im || !renderer.src) return; const img = uprightImage(im), segs = detectSegments(img);
  let roll = null; const vt = segs.filter(s => s.tilt < 20);
  if (vt.length >= 8) { const V = findVP(vt, true); if (V) { const inl = vt.filter(s => vpErr(s, V.v) < 2), tl = inl.reduce((a, s) => a + s.len, 0), xs = inl.map(s => s.m[0]);
    const finiteNear = Math.abs(V.v[2]) > 1e-9 && Math.abs(V.v[0] / V.v[2]) < 2 && Math.abs(V.v[1] / V.v[2]) < 2;
    if (inl.length >= 8 && tl >= 1.5 && xs.length && Math.max(...xs) - Math.min(...xs) >= 0.6 && !finiteNear) { let d = V.v[1] < 0 ? V.v.map(t => -t) : V.v; let r = Math.atan2(d[0], d[1]) * 180 / Math.PI; while (r > 90) r -= 180; while (r <= -90) r += 180; if (Math.abs(r) <= 5) roll = r; } } }
  let ang = roll;
  if (ang == null) { const l = levelAngle(segs, 10, 3), hz = horizonAngle(img); if (hz != null && l != null) ang = Math.abs(hz - l) <= 1 ? hz : null; else if (hz != null) ang = hz; else if (l != null && Math.abs(l) <= 5) ang = l; }
  if (ang == null) { toast('找不到可以拉直的水平線或垂直線'); return; }
  im.params.geo.angle = Math.round(-ang * 10) / 10 || 0; refreshAll(); fitView(); commit(); toast(`已自動拉直 ${im.params.geo.angle.toFixed(1)}°`);
}

// ---------- smart masks: sky, subject, background ----------
// Raster masks like the brush (one channel of the brush texture each), refined with the same brush/eraser. Sky and the
// fallback subject are LightCraft's heuristics (MIT); "subject" uses the U^2-Net-P model (Apache-2.0 weights, rembg ONNX export
// MIT) through onnxruntime-web (MIT) when it can be downloaded, running entirely on this device.
const isRaster = t => t === 'brush' || t === 'sky' || t === 'subject' || t === 'background' || t === 'skin';
const smoothJ = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const AI = { ort: null, sess: null, loading: null, cache: new Map() };
// oriented-frame coordinates (0..1, ignoring crop and straighten) for every texel of the W x H brush texture
function orientedGrid(im, W, H, geo) {
  const g0 = Object.assign({}, geo || im.params.geo, { angle: 0, tr: null, upright: null }), G0 = geometry(g0, im.fullW, im.fullH, true);
  const nx = new Float32Array(W * H), ny = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = invMap(G0.m, (x + 0.5) / W * im.fullW, (y + 0.5) / H * im.fullH); nx[y * W + x] = o[0] / G0.outW; ny[y * W + x] = o[1] / G0.outH; }
  return { nx, ny, G0 };
}
function logLumGrid(pd, W, H, ev) { const gain = Math.pow(2, ev || 0), n = W * H, logL = new Float32Array(n), blue = new Float32Array(n);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = Math.min(pd.w - 1, Math.floor((x + 0.5) / W * pd.w)), py = Math.min(pd.h - 1, Math.floor((y + 0.5) / H * pd.h)), o = (py * pd.w + px) * 3;
    const R = pd.data[o] / 65535 * gain, G = pd.data[o + 1] / 65535 * gain, B = pd.data[o + 2] / 65535 * gain, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, i = y * W + x;
    logL[i] = Math.log2(Math.max(Y, 1e-7) / 0.18); blue[i] = Math.max(B - R, 0) / (B + 1e-4);
  }
  return { logL, blue };
}
// two-image guided filter (Gaussian windows): snaps a soft mask to the edges of the guide I
function guidedCross(I, p, W, H, sigma, eps) {
  const n = W * H, mI = new Float32Array(I), mp = new Float32Array(p), II = new Float32Array(n), Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  for (const a of [mI, mp, II, Ip]) gauss3(a, W, H, sigma);
  const A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = II[i] - mI[i] * mI[i]; A[i] = (Ip[i] - mI[i] * mp[i]) / (v + eps); B[i] = mp[i] - A[i] * mI[i]; }
  gauss3(A, W, H, sigma); gauss3(B, W, H, sigma);
  const q = new Float32Array(n); for (let i = 0; i < n; i++) q[i] = Math.min(1, Math.max(0, A[i] * I[i] + B[i])); return q;
}
// alpha (0..1, W x H) for a smart mask, or null while an AI result is still being decoded
function smartAlpha(im, m, W, H, src) {
  const pd = src || (state.previewData && state.previewData.imId === im.id ? state.previewData : null); if (!pd) return null;
  const b = m.base || { kind: m.type }, S = Math.max(W, H), kind = b.kind;
  const { logL, blue } = logLumGrid(pd, W, H, b.ev);
  let a;
  if (kind === 'skin' && !b.ai) return new Float32Array(W * H); // nothing until the faces have been looked at
  if (kind === 'sky') {
    const { ny } = orientedGrid(im, W, H); a = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) { const top = 1 - smoothJ(0.25, 0.7, ny[i]); a[i] = top * smoothJ(-3.5, -1.0, logL[i]) * (0.4 + 0.6 * Math.max(smoothJ(0, 0.3, blue[i]), smoothJ(0, 1.5, logL[i]))); }
    gauss3(a, W, H, Math.max(0.01 * S, 0.5));
  } else if (b.ai) {
    const map = AI.cache.get(b.ai.z); if (!map) { decodeAIMask(b.ai.z, b.ai.w, b.ai.h); return null; }
    const { nx, ny } = orientedGrid(im, W, H, b.ai.geo); a = new Float32Array(W * H); const aw = b.ai.w, ah = b.ai.h;
    for (let i = 0; i < W * H; i++) { // bilinear lookup of the model output in the oriented frame
      const fx = Math.min(aw - 1.001, Math.max(0, nx[i] * aw - 0.5)), fy = Math.min(ah - 1.001, Math.max(0, ny[i] * ah - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, o = y0 * aw + x0;
      a[i] = ((map[o] * (1 - tx) + map[o + 1] * tx) * (1 - ty) + (map[o + aw] * (1 - tx) + map[o + aw + 1] * tx) * ty) / 255;
    }
    const q = guidedCross(logL, a, W, H, Math.max(0.006 * S, 1), 0.02); for (let i = 0; i < a.length; i++) a[i] = 0.35 * a[i] + 0.65 * q[i];
    if (kind === 'background') for (let i = 0; i < a.length; i++) a[i] = 1 - a[i];
  } else { // heuristic subject: centre-weighted, favouring local contrast
    const { nx, ny } = orientedGrid(im, W, H); const bl = new Float32Array(logL); gauss3(bl, W, H, Math.max(0.03 * S, 1)); a = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) { const d = Math.hypot((nx[i] - 0.5) / 0.35, (ny[i] - 0.55) / 0.4), con = Math.abs(logL[i] - bl[i]); a[i] = (1 - smoothJ(0.6, 1, d)) * (0.5 + 0.5 * smoothJ(0.05, 0.6, con)); }
    gauss3(a, W, H, Math.max(0.015 * S, 0.5));
    if (kind === 'background') for (let i = 0; i < a.length; i++) a[i] = 1 - a[i];
  }
  return a;
}
async function decodeAIMask(z, w, h) {
  if (AI.cache.has(z) || AI['dec_' + z]) return; AI['dec_' + z] = 1;
  try {
    const bin = Uint8Array.from(atob(z), c => c.charCodeAt(0));
    const raw = new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    AI.cache.set(z, raw); BR.sig = ['', '', '', '']; if (CUR()) { syncBrush(CUR()); requestRender(false); }
  } catch (e) { console.error(e); }
}
// lazily load onnxruntime-web (wasm, single thread) and the U^2-Net-P model; the model file is cached for offline use
async function loadSubjectModel(onProgress) {
  if (AI.sess) return AI.sess; if (AI.loading) return AI.loading;
  AI.loading = (async () => {
    const BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
    onProgress && onProgress('下載 AI 執行環境…');
    const ort = AI.ort || (AI.ort = await import(BASE + 'esm/ort.wasm-core.min.js'));
    ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
    const URL_ = 'https://huggingface.co/BritishWerewolf/U-2-Netp/resolve/7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8/onnx/model.onnx';
    let buf = null; try { const c = await caches.open('raw-editor-models'); const hit = await c.match(URL_); if (hit) buf = await hit.arrayBuffer(); } catch { }
    if (!buf) { onProgress && onProgress('下載主體模型（約 4.6 MB，只需一次）…'); const r = await fetch(URL_); if (!r.ok) throw new Error('模型下載失敗 ' + r.status); buf = await r.clone().arrayBuffer(); try { (await caches.open('raw-editor-models')).put(URL_, r); } catch { } }
    AI.sess = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] }); return AI.sess;
  })();
  try { return await AI.loading; } catch (e) { AI.loading = null; throw e; }
}
async function runSubjectAI(im) {
  const sess = await loadSubjectModel(msg => status(msg)); const ort = AI.ort; status('AI 分析主體…');
  const g0 = Object.assign({}, im.params.geo, { angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, tr: null, upright: null }), G0 = geometry(g0, im.fullW, im.fullH, true);
  const U = uniformsFromParams(im.params, im); U.showMask = -1; U.clipWarn = 0; const { px, w, h } = renderer.readSmall(U, G0, 640, 'ai');
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer.slice(0)), w, h), 0, 0);
  const c2 = document.createElement('canvas'); c2.width = 320; c2.height = 320; const g2 = c2.getContext('2d'); g2.drawImage(cv, 0, 0, 320, 320);
  const d = g2.getImageData(0, 0, 320, 320).data; const inp = new Float32Array(3 * 320 * 320); let mx = 1;
  for (let i = 0; i < 320 * 320; i++) mx = Math.max(mx, d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) for (let i = 0; i < 320 * 320; i++) inp[c * 320 * 320 + i] = (d[i * 4 + c] / mx - mean[c]) / std[c];
  await new Promise(r => setTimeout(r, 30)); // let the status message paint before the blocking run
  const t0 = performance.now(); const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, 320, 320]) });
  const o = out[sess.outputNames[0]].data; let lo = Infinity, hi = -Infinity; for (const v of o) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const map = new Uint8Array(320 * 320); for (let i = 0; i < map.length; i++) map[i] = Math.round((o[i] - lo) / Math.max(hi - lo, 1e-6) * 255);
  const z = new Uint8Array(await new Response(new Blob([map]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  let s = ''; for (let i = 0; i < z.length; i += 32768) s += String.fromCharCode.apply(null, z.subarray(i, i + 32768));
  const zz = btoa(s); AI.cache.set(zz, map); status('');
  return { z: zz, w: 320, h: 320, ms: Math.round(performance.now() - t0), geo: { rot: im.params.geo.rot, flipH: im.params.geo.flipH, flipV: im.params.geo.flipV } };
}
// ---------- 「去除瑕疵（AI）」: skin blemishes found by a network, removed by the ordinary heal spots ----------
// As Lightroom's Blemish Removal: the AI only says where, the repair is the content-aware heal that is already here. Faces: YuNet
// (OpenCV Zoo, MIT, 0.2 MB). Blemishes: the local detection U-Net of ABPN (Lei et al., CVPR 2022; Alibaba DAMO ModelScope
// cv_unet_skin_retouching, Apache-2.0; ONNX export after github.com/aoguai/skin-retouching-onnxruntime), weights stored as float16
// (36 MB). It is given each face as that pipeline does: a square 1.5 x the face box, at 768 px, RGB in -1..1; its output is a mask.
async function aiModelFile(name, label) { // a file of models/, from the cache when it is there; label: shown with the progress
  const url = new URL(RETOUCH_URL + name, location.href).href;
  try { const c = await caches.open('raw-editor-models'), hit = await c.match(url); if (hit) return await hit.arrayBuffer(); } catch { }
  const r = await fetch(url); if (!r.ok) throw new Error('模型下載失敗 ' + r.status);
  const total = +r.headers.get('content-length') || 0, rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (label) status(`${label} ${(got / 1048576).toFixed(0)}${total ? ' / ' + (total / 1048576).toFixed(0) : ''} MB`); }
  const buf = await new Blob(parts).arrayBuffer();
  try { await (await caches.open('raw-editor-models')).put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })); } catch { }
  return buf;
}
async function loadBlemishModels() {
  if (AI.blem) return AI.blem;
  const BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  const ort = AI.ort || (AI.ort = await import(BASE + 'esm/ort.wasm-core.min.js'));
  ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
  const f = await aiModelFile('yunet.onnx'), b = await aiModelFile('blemish.onnx', '下載瑕疵偵測模型…');
  status('準備瑕疵偵測模型…'); await new Promise(r => setTimeout(r, 30));
  return AI.blem = { face: await ort.InferenceSession.create(f, { executionProviders: ['wasm'] }), det: await ort.InferenceSession.create(b, { executionProviders: ['wasm'] }) };
}
const rgbaCanvas = r => { const c = document.createElement('canvas'); c.width = r.w; c.height = r.h; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.px.buffer.slice(0)), r.w, r.h), 0, 0); return c; };
// faces of a picture (a canvas): [{x, y, w, h, score}] as fractions of the picture, largest first
async function findFaces(sess, cv) {
  const ort = AI.ort, S = 640, k = S / Math.max(cv.width, cv.height), c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.drawImage(cv, 0, 0, cv.width * k, cv.height * k);
  const d = g.getImageData(0, 0, S, S).data, x = new Float32Array(3 * S * S); for (let i = 0; i < S * S; i++) for (let ch = 0; ch < 3; ch++) x[ch * S * S + i] = d[i * 4 + 2 - ch]; // BGR, 0..255
  const o = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, S, S]) }), all = [];
  for (const st of [8, 16, 32]) { // as OpenCV's FaceDetectorYN: score = sqrt(cls * obj), box = cell + offset, size = exp() cells
    const n = S / st, cls = o['cls_' + st].data, obj = o['obj_' + st].data, bb = o['bbox_' + st].data;
    for (let i = 0; i < n * n; i++) {
      const sc = Math.sqrt(Math.max(cls[i], 0) * Math.max(obj[i], 0)); if (sc < 0.6) continue;
      const cx = (i % n + bb[i * 4]) * st, cy = (Math.floor(i / n) + bb[i * 4 + 1]) * st, w = Math.exp(bb[i * 4 + 2]) * st, h = Math.exp(bb[i * 4 + 3]) * st;
      all.push({ score: sc, x: (cx - w / 2) / k / cv.width, y: (cy - h / 2) / k / cv.height, w: w / k / cv.width, h: h / k / cv.height });
    }
  }
  all.sort((a, b) => b.score - a.score); const keep = [];
  for (const f of all) if (!keep.some(q => { const ix = Math.max(0, Math.min(f.x + f.w, q.x + q.w) - Math.max(f.x, q.x)), iy = Math.max(0, Math.min(f.y + f.h, q.y + q.h) - Math.max(f.y, q.y)); return ix * iy / (f.w * f.h + q.w * q.h - ix * iy) > 0.3; })) keep.push(f);
  return keep.sort((a, b) => b.w * b.h - a.w * a.h);
}
const BLEM_S = 768, BLEM_FACES = 6, BLEM_R = 0.02; // BLEM_R: the largest single spot, as a share of the face crop
const blemKey = im => im.id + '|' + JSON.stringify(im.params.geo) + '|' + JSON.stringify((im.params.spots || []).filter(s => !s.blem));
async function aiBlemish() {
  const im = CUR(), pd = state.previewData; if (!im || !pd || pd.imId !== im.id || aiBlemish.busy) return; aiBlemish.busy = true;
  try {
    const had = (im.params.spots || []).some(s => s.blem);
    if (had) { im.params.spots = im.params.spots.filter(s => !s.blem); healUI.sel = -1; refreshSpotSource(im); } // the earlier answer is replaced
    const key = blemKey(im); let C = aiBlemish.cache;
    if (!C || C.key !== key) { // the masks are kept: another sensitivity only thresholds them again
      status('AI 找瑕疵…（第一次要下載約 36 MB 的模型）'); const M = await loadBlemishModels(), ort = AI.ort; if (CUR() !== im) return;
      const U = uniformsFromParams(im.params, im); U.showMask = -1; U.clipWarn = 0;
      const G = geometry(im.params.geo, im.fullW, im.fullH, true); status('AI 找臉…'); await new Promise(r => setTimeout(r, 30));
      const faces = (await findFaces(M.face, rgbaCanvas(renderer.readSmall(U, G, 640, 'ai')))).slice(0, BLEM_FACES); C = { key, faces: [] };
      for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi], side = Math.max(f.w * G.outW, f.h * G.outH) * 1.5, cx = (f.x + f.w / 2) * G.outW, cy = (f.y + f.h / 2) * G.outH;
        const x0 = Math.max(0, cx - side / 2), y0 = Math.max(0, cy - side / 2), x1 = Math.min(G.outW, cx + side / 2), y1 = Math.min(G.outH, cy + side / 2);
        const Gf = geometry(Object.assign({}, im.params.geo, { crop: { x: x0 / G.outW, y: y0 / G.outH, w: (x1 - x0) / G.outW, h: (y1 - y0) / G.outH } }), im.fullW, im.fullH);
        status(`AI 找瑕疵…第 ${fi + 1} / ${faces.length} 張臉（每張要幾秒到十幾秒）`); await new Promise(r => setTimeout(r, 30));
        const S = BLEM_S, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high';
        g.drawImage(rgbaCanvas(renderer.readSmall(U, Gf, S, 'ai')), 0, 0, S, S);
        const d = g.getImageData(0, 0, S, S).data, x = new Float32Array(3 * S * S); for (let i = 0; i < S * S; i++) for (let ch = 0; ch < 3; ch++) x[ch * S * S + i] = d[i * 4 + ch] / 127.5 - 1;
        const lg = (await M.det.run({ image: new ort.Tensor('float32', x, [1, 3, S, S]) })).mask_logits.data; if (CUR() !== im) return;
        C.faces.push({ Gf, lg: new Float32Array(lg), facePx: Math.round(Math.max(f.w * G.outW, f.h * G.outH) / pd.scale) });
      }
      aiBlemish.cache = C;
    }
    if (!C.faces.length) { toast('沒有找到臉：這個功能只找臉上的瑕疵', 5000); if (had) { refreshHealUI(); commit(); drawOverlay(); } return 0; }
    // sensitivity 0..100 -> probability 0.8..0.2 (the model's own pipeline uses 0.5), as a logit
    const sens = state.tool.blemSens ?? 50, pr = 0.8 - 0.6 * sens / 100, thr = Math.log(pr / (1 - pr)), S = BLEM_S, Lm = Math.max(im.fullW, im.fullH), { toSrcFull } = healGeom(im), found = [];
    for (const F of C.faces) {
      const lg = F.lg, seen = new Uint8Array(S * S), one = [];
      for (let s0 = 0; s0 < S * S; s0++) {
        if (seen[s0] || lg[s0] < thr) continue; const st = [s0], pix = []; seen[s0] = 1; let cnt = 0, mx = 0, my = 0, bx0 = S, bx1 = 0, by0 = S, by1 = 0, peak = -1e9;
        while (st.length) { const q = st.pop(), qx = q % S, qy = (q - qx) / S; pix.push(q); cnt++; mx += qx; my += qy; bx0 = Math.min(bx0, qx); bx1 = Math.max(bx1, qx); by0 = Math.min(by0, qy); by1 = Math.max(by1, qy); peak = Math.max(peak, lg[q]);
          for (const t of [q - 1, q + 1, q - S, q + S]) { if (t < 0 || t >= S * S || seen[t] || lg[t] < thr || Math.abs(t % S - qx) > 1) continue; seen[t] = 1; st.push(t); } }
        const r = Math.max(bx1 - bx0 + 1, by1 - by0 + 1) / 2; if (cnt < 8 || r > 0.09 * S) continue; // a speck of noise; a whole patch is left alone
        const put = (x, y, r) => { const p = mapPt(F.Gf.m, (x + 0.5) / S * F.Gf.outW, (y + 0.5) / S * F.Gf.outH); one.push({ x: p[0] / Lm, y: p[1] / Lm, r: Math.max(r * 1.35 + 1, 3) / S * (F.Gf.outW + F.Gf.outH) / 2 / Lm, peak }); };
        if (r <= BLEM_R * S) { put(mx / cnt, my / cnt, r); continue; }
        // blemishes that run together: one big circle would take its source from far away (an eye, the hair), so the blob is
        // covered by small spots, one per cell of a grid
        const cell = Math.round(BLEM_R * S * 1.6), cells = new Map();
        for (const q of pix) { const qx = q % S, qy = (q - qx) / S, k = Math.floor(qx / cell) + ',' + Math.floor(qy / cell); let c = cells.get(k); if (!c) cells.set(k, c = [0, 0, 0, S, 0, S, 0]); c[0]++; c[1] += qx; c[2] += qy; c[3] = Math.min(c[3], qx); c[4] = Math.max(c[4], qx); c[5] = Math.min(c[5], qy); c[6] = Math.max(c[6], qy); }
        for (const c of cells.values()) if (c[0] >= 6) put(c[1] / c[0], c[2] / c[0], Math.max(c[4] - c[3] + 1, c[6] - c[5] + 1) / 2);
      }
      one.sort((a, b) => b.peak - a.peak); found.push(...one.slice(0, 80));
    }
    const P = found.map(f => { const c = toSrcFull(f.x, f.y); return [c[0] / pd.scale, c[1] / pd.scale, Math.max(1, f.r * Lm / pd.scale)]; }), add = [];
    found.forEach((f, i) => { // the source is taken from clean skin: not on another blemish
      const [cx, cy, r] = P[i], o = autoSpotSource(pd.data, pd.w, pd.h, cx, cy, r, (x, y) => P.some((q, j) => j !== i && Math.hypot(q[0] - x, q[1] - y) < q[2] + r));
      add.push({ mode: 'heal', x: f.x, y: f.y, r: f.r, ox: o[0] * pd.scale / Lm, oy: o[1] * pd.scale / Lm, feather: 60, opacity: 100, blem: 1 });
    });
    aiBlemish.last = { faces: C.faces.length, spots: add.length, facePx: C.faces.map(f => f.facePx) };
    if (!add.length && !had) { toast(`找到 ${C.faces.length} 張臉，沒有發現明顯的瑕疵；可以把靈敏度調高再按一次`, 5000); return 0; }
    im.params.spots = (im.params.spots || []).concat(add); refreshSpotSource(im); refreshHealUI(); commit(); drawOverlay();
    const small = Math.min(...C.faces.map(f => f.facePx)) < 250 ? '；臉在畫面裡很小，可能會漏抓' : '';
    toast(`${C.faces.length} 張臉，修掉 ${add.length} 個瑕疵。可以點個別的點刪除，或調整靈敏度再按一次${small}`, 7000, { kind: 'ok', action: { label: '復原', fn: undo } }); return add.length;
  } catch (e) { console.error(e); toast('去除瑕疵無法使用（' + (e.message || e) + '）', 5000, { kind: 'err' }); }
  finally { aiBlemish.busy = false; status(''); }
}
// ---------- 「AI 修圖」: the photo retouched to the model's own taste, on this device ----------
// Image-Adaptive 3D LUT (Zeng et al., TPAMI 2020; code and weights Apache-2.0, github.com/HuiZeng/Image-Adaptive-3DLUT): a small CNN
// looks at the picture at 256 px and mixes three learned 33^3 colour LUTs into one for this picture. Trained on MIT-Adobe FiveK
// (plain renderings -> a professional retoucher's version), so it is given our plain rendering, not the camera look. The LUT goes
// where a reference photo's LUT goes (params.lutRef; 「色彩對齊」 is its strength), every slider stays free. 2.4 MB, cached for offline use.
const RETOUCH_URL = (/^https?:/.test(location.protocol) ? '' : 'https://marinchen99097.github.io/raw-editor/') + 'models/';
async function loadRetouchModel() {
  if (AI.retouch) return AI.retouch;
  const BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  const ort = AI.ort || (AI.ort = await import(BASE + 'esm/ort.wasm-core.min.js'));
  ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
  const get = async name => {
    const url = new URL(RETOUCH_URL + name, location.href).href; let buf = null;
    try { const c = await caches.open('raw-editor-models'), hit = await c.match(url); if (hit) buf = await hit.arrayBuffer(); } catch { }
    if (!buf) { const r = await fetch(url); if (!r.ok) throw new Error('模型下載失敗 ' + r.status); buf = await r.clone().arrayBuffer(); try { (await caches.open('raw-editor-models')).put(url, r); } catch { } }
    return buf;
  };
  const [m, b] = await Promise.all([get('ai3dlut.onnx'), get('ai3dlut.bin')]);
  return AI.retouch = { sess: await ort.InferenceSession.create(m, { executionProviders: ['wasm'] }), luts: new Float32Array(b) }; // luts: [3 LUTs][3 channels][b][g][r]
}
async function aiRetouch() {
  const im = CUR(); if (!im || !state.previewData || state.previewData.imId !== im.id) return;
  status('自動修圖中…（第一次要下載約 2.4 MB 的模型）');
  try {
    const M = await loadRetouchModel(), ort = AI.ort, N = CAM_LUT_N, NN = N * N * N; if (CUR() !== im) return;
    const np = clone(defaultsFor(im)); for (const k of ['geo', 'masks', 'spots', 'lens', 'sharpen', 'sharpenRadius', 'sharpenMask', 'nrLum', 'nrColor']) np[k] = clone(im.params[k]);
    np.camColor = 0; np.lutRef = '';
    const q = clone(np); q.masks = []; const G = geometry(q.geo, im.fullW, im.fullH), U = uniformsFromParams(q, im, {}); U.showMask = -1; U.clipWarn = 0;
    renderer.setCurveLUT(curveLUTFor(q)); const r = renderer.readSmall(U, G, 256, 'ai3');
    const cv = document.createElement('canvas'); cv.width = r.w; cv.height = r.h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.px), r.w, r.h), 0, 0);
    const c2 = document.createElement('canvas'); c2.width = c2.height = 256; const g2 = c2.getContext('2d', { willReadFrequently: true }); g2.drawImage(cv, 0, 0, 256, 256);
    const d = g2.getImageData(0, 0, 256, 256).data, inp = new Float32Array(3 * 65536); for (let i = 0; i < 65536; i++) for (let c = 0; c < 3; c++) inp[c * 65536 + i] = d[i * 4 + c] / 255;
    const w = (await M.sess.run({ input: new ort.Tensor('float32', inp, [1, 3, 256, 256]) })).w.data; if (CUR() !== im) return;
    const L = new Float32Array(NN * 3); let mx = 0;
    for (let k = 0; k < NN; k++) for (let c = 0; c < 3; c++) { let v = 0; for (let i = 0; i < 3; i++) v += w[i] * M.luts[(i * 3 + c) * NN + k]; v = Math.min(1, Math.max(0, v)); L[k * 3 + c] = v; mx = Math.max(mx, Math.abs(v - lutIdentity(N, k, c))); }
    const id = 'ai' + Date.now().toString(36); await saveRefLut(id, L, Math.max(REF_CAP, mx * 1.01)); if (CUR() !== im) return;
    np.lutRef = id; np.camColor = 100; im.params = np; im.presetId = null; refreshAll(); commit();
    aiRetouch.last = { w: Array.from(w).map(v => +v.toFixed(3)), mx: +mx.toFixed(3) };
    toast('自動：AI 已依它的喜好修圖。用「AI 強度」調它的強弱，其他滑桿都可以再調', 7000, { kind: 'ok', action: { label: '復原', fn: undo } });
  } catch (e) { // no model (offline, blocked): the formula auto tone, which needs nothing downloaded
    console.error(e); if (CUR() === im) { autoTone(); toast('AI 模型載入不了（' + (e.message || e) + '），已改用公式調整曝光與亮暗部', 6000, { action: { label: '復原', fn: undo } }); }
  }
  finally { status(''); if (CUR()) renderer.setCurveLUT(curveLUTFor(CUR().params)); }
}
// 「光束（AI）」: a shaft of light as a radial mask. The saliency model finds what the picture is about (a person, an object, a building); the light
// comes from the brightest part of the frame away from it and falls across it. Inside: brighter, hazier (negative dehaze),
// glowing, a little warm and flat - stronger on a dark picture. An ordinary mask afterwards: drag, turn, change or delete it.
async function aiLightBeam() {
  const im = CUR(); if (!im || !im.fullW || !state.previewData || state.previewData.imId !== im.id) return;
  if (im.params.masks.length >= 8) { toast('最多 8 個遮罩'); return; }
  // the model may still have to be downloaded: after 40 s the beam goes to the middle of the frame instead of waiting on a slow network
  let ai = null; try { ai = await Promise.race([runSubjectAI(im), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 40000))]); } catch (e) { console.error(e); }
  status(''); if (CUR() !== im) return;
  const g0 = Object.assign({}, im.params.geo, { angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, tr: null, upright: null }), G0 = geometry(g0, im.fullW, im.fullH, true), Lm = Math.max(im.fullW, im.fullH);
  const U = uniformsFromParams(im.params, im); U.showMask = -1; U.clipWarn = 0; const r = renderer.readSmall(U, G0, 160, 'beam');
  let sx = 0.5, x0 = 0.35, x1 = 0.65, y0 = 0.3, y1 = 0.9, found = false;
  const map = ai && AI.cache.get(ai.z);
  if (map) {
    let n = 0, X = 0, a0 = 320, a1 = 0, b0 = 320, b1 = 0;
    for (let v = 0; v < 320; v++) for (let u = 0; u < 320; u++) if (map[v * 320 + u] > 128) { n++; X += u; a0 = Math.min(a0, u); a1 = Math.max(a1, u); b0 = Math.min(b0, v); b1 = Math.max(b1, v); }
    if (n > 320 * 320 * 0.01) { found = true; sx = (X / n + 0.5) / 320; x0 = a0 / 320; x1 = (a1 + 1) / 320; y0 = b0 / 320; y1 = (b1 + 1) / 320; }
  }
  // the light: the brightest part of the frame away from the target (16 x 16 cells of mean luminance, a little preference for above it);
  // the beam runs from just beyond it, through the target, to the target's far side - any direction
  const W = G0.outW, H = G0.outH, mn = Math.min(W, H), N = 16, cell = new Float64Array(N * N), cnt = new Float64Array(N * N); let mean = 0;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const i = (y * r.w + x) * 4, Y = 0.2126 * srgbToLin(r.px[i]) + 0.7152 * srgbToLin(r.px[i + 1]) + 0.0722 * srgbToLin(r.px[i + 2]), k = ((y * N / r.h) | 0) * N + ((x * N / r.w) | 0);
    mean += Math.pow(Y, 1 / 2.2); cell[k] += Y; cnt[k]++;
  }
  mean /= r.w * r.h;
  const T = [sx, (y0 + y1) / 2]; let S = [T[0], 0], best = -1;
  for (let k = 0; k < N * N; k++) {
    const cx = (k % N + 0.5) / N, cy = (((k / N) | 0) + 0.5) / N; if (Math.hypot((cx - T[0]) * W, (cy - T[1]) * H) / mn < 0.3) continue;
    if (found && map[Math.min(319, (cy * 320) | 0) * 320 + Math.min(319, (cx * 320) | 0)] > 128) continue; // part of the target itself (a white dress), not a light
    const sc = cell[k] / Math.max(cnt[k], 1) * (cy < T[1] ? 1 + (T[1] - cy) : 0.4); if (sc > best) { best = sc; S = [cx, cy]; } // light mostly comes from above
  }
  const dx = (T[0] - S[0]) * W, dy = (T[1] - S[1]) * H, L = Math.max(Math.hypot(dx, dy), 1), ux = dx / L, uy = dy / L, half = Math.hypot((x1 - x0) * W, (y1 - y0) * H) * 0.4, light = S.map(v => +v.toFixed(2));
  const E = [T[0] + ux * half / W, T[1] + uy * half / H]; S = [S[0] - ux * 0.12 * mn / W, S[1] - uy * 0.12 * mn / H];
  const iso = f => { const q = mapPt(G0.m, f[0] * W, f[1] * H); return [q[0] / Lm, q[1] / Lm]; }, A = iso(S), B = iso(E);
  const m = Object.assign(clone(MASK_DEFAULTS), { id: newId(), type: 'radial', cx: (A[0] + B[0]) / 2, cy: (A[1] + B[1]) / 2, rx: Math.hypot(B[0] - A[0], B[1] - A[1]) / 2 * 1.05,
    ry: clamp(Math.min((x1 - x0) * W, (y1 - y0) * H) * 0.45, 0.1 * mn, 0.22 * mn) / Lm, angle: Math.round(Math.atan2(B[1] - A[1], B[0] - A[0]) * 180 / Math.PI * 10) / 10, feather: 90 });
  m.adj = Object.assign({}, m.adj, { exposure: Math.round(clamp(1.35 - mean, 0.5, 1.2) * 100) / 100, dehaze: -35, glow: 50, contrast: -10, temp: 8 });
  im.params.masks.push(m); state.maskSel = im.params.masks.length - 1; state.showMask = false; refreshAll(); commit();
  aiLightBeam.last = { found, subject: [x0, y0, x1, y1].map(v => +v.toFixed(2)), light, angle: m.angle, exposure: m.adj.exposure };
  toast(found ? 'AI 已從畫面最亮的地方往視覺重點放了一道光束；可以拖曳移動、旋轉，或調下方滑桿' : '找不到明顯的視覺重點，光束先指向畫面中間；可以拖曳移動、旋轉', 6000, { kind: 'ok' });
}
// ---------- 「膚色」遮罩: the skin of the people in the picture ----------
// Where skin is: MediaPipe Selfie Multiclass (Google, Apache-2.0; ONNX export by senty-au, models/selfie_multiclass.onnx, 16 MB),
// whose classes include face skin and body skin, so a skin-coloured bag or wall beside the person is not skin. It sees 256 x 256 px,
// so it is run on a square around each face found by YuNet (the whole picture when there is none or there are many). Each face also
// gives its own skin colour (median chromaticity of the cheeks and nose), which only trims what the network marked: straps,
// jewellery, strands of hair. Without the network (offline, first use): that colour near each face, inside the U^2-Net subject.
function loadFaceModel() { // one load, shared by callers that ask while it is still running
  if (AI.blem) return Promise.resolve(AI.blem.face);
  return AI.faceP || (AI.faceP = loadFaceModel0().catch(e => { AI.faceP = null; throw e; }));
}
async function loadFaceModel0() {
  const BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  const ort = AI.ort || (AI.ort = await import(BASE + 'esm/ort.wasm-core.min.js'));
  ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
  return AI.face = await ort.InferenceSession.create(await aiModelFile('yunet.onnx'), { executionProviders: ['wasm'] });
}
function loadSkinSeg() { return AI.segP || (AI.segP = loadSkinSeg0().catch(e => { AI.segP = null; throw e; })); }
async function loadSkinSeg0() {
  const BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
  const ort = AI.ort || (AI.ort = await import(BASE + 'esm/ort.wasm-core.min.js'));
  ort.env.wasm.wasmPaths = BASE; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
  const buf = await aiModelFile('selfie_multiclass.onnx', '下載人像分割模型（只需一次）…');
  status('準備人像分割模型…'); await new Promise(r => setTimeout(r, 30));
  return AI.seg = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
}
// probability of skin (face skin + body skin) for the rectangle (sx, sy, sw, sh) of canvas cv, as 256 x 256 floats
const SEG_S = 256;
async function segSkin(sess, cv, sx, sy, sw, sh) {
  const S = SEG_S, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, sx, sy, sw, sh, 0, 0, S, S);
  const d = g.getImageData(0, 0, S, S).data, x = new Float32Array(S * S * 3); for (let i = 0; i < S * S; i++) for (let k = 0; k < 3; k++) x[i * 3 + k] = d[i * 4 + k] / 127.5 - 1; // NHWC, -1..1 as Google's metadata says (the export's card says 0..1; tried both on a portrait: both select the skin, this one with less haze on things beside the person)
  const o = (await sess.run({ [sess.inputNames[0]]: new AI.ort.Tensor('float32', x, [1, S, S, 3]) }))[sess.outputNames[0]].data, out = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) { // softmax over background, hair, body skin, face skin, clothes, others
    let mx = -Infinity; for (let k = 0; k < 6; k++) mx = Math.max(mx, o[i * 6 + k]); let sum = 0; for (let k = 0; k < 6; k++) sum += Math.exp(o[i * 6 + k] - mx);
    out[i] = (Math.exp(o[i * 6 + 2] - mx) + Math.exp(o[i * 6 + 3] - mx)) / sum;
  }
  return out;
}
// the network's skin probability over the whole w x h picture (canvas cv): the largest of the passes that cover a pixel
async function skinPrior(sess, cv, faces) {
  const w = cv.width, h = cv.height, P = new Float32Array(w * h), rects = [];
  for (const f of faces.slice(0, 4)) { // a square of 9 face heights, the face in its upper middle; kept inside the picture
    const fh = f.h * h, side = Math.min(w, h, Math.max(64, Math.round(9 * fh))), x = Math.round(Math.min(w - side, Math.max(0, (f.x + f.w / 2) * w - side / 2))), y = Math.round(Math.min(h - side, Math.max(0, f.y * h - 1.5 * fh)));
    if (!rects.some(r => Math.abs(r[0] - x) < side * 0.15 && Math.abs(r[1] - y) < side * 0.15 && Math.abs(r[2] - side) < side * 0.2)) rects.push([x, y, side, side]);
  }
  if (!faces.length || faces.length > 4) rects.push([0, 0, w, h]);
  for (let k = 0; k < rects.length; k++) {
    const [rx, ry, rw, rh] = rects[k]; status(`AI 分析皮膚… ${k + 1} / ${rects.length}`); await new Promise(r => setTimeout(r, 30));
    const m = await segSkin(sess, cv, rx, ry, rw, rh), S = SEG_S;
    for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
      const fx = Math.min(S - 1.001, Math.max(0, (x + 0.5 - rx) / rw * S - 0.5)), fy = Math.min(S - 1.001, Math.max(0, (y + 0.5 - ry) / rh * S - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, o = y0 * S + x0;
      const v = (m[o] * (1 - tx) + m[o + 1] * tx) * (1 - ty) + (m[o + S] * (1 - tx) + m[o + S + 1] * tx) * ty, i = y * w + x; if (v > P[i]) P[i] = v;
    }
  }
  return P;
}
const median = a => { const s = Float32Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
function skinMap(px, w, h, faces, subj, prior) { // -> Uint8Array w*h; prior: the network's skin probability, or null
  const n = w * h, cb = new Float32Array(n), cr = new Float32Array(n), Y = new Float32Array(n), p = new Float32Array(n);
  for (let i = 0; i < n; i++) { // chromaticity: Cb, Cr over luma, so skin in shade and in light fall together
    const r = px[i * 4] / 255, g = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, k = 1 / (y + 0.1);
    Y[i] = y; cb[i] = (-0.1146 * r - 0.3854 * g + 0.5 * b) * k; cr[i] = (0.5 * r - 0.4542 * g - 0.0458 * b) * k;
  }
  const models = [];
  for (const f of faces) {
    const x0 = Math.max(0, Math.floor((f.x + 0.25 * f.w) * w)), x1 = Math.min(w, Math.ceil((f.x + 0.75 * f.w) * w)), y0 = Math.max(0, Math.floor((f.y + 0.4 * f.h) * h)), y1 = Math.min(h, Math.ceil((f.y + 0.8 * f.h) * h));
    const a = [], c = [], l = []; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * w + x; a.push(cb[i]); c.push(cr[i]); l.push(Y[i]); }
    if (a.length < 4) continue;
    const mb = median(a), mr = median(c), mY = median(l), sg = Math.min(0.08, Math.max(0.03, 2.5 * median(a.map((v, i) => Math.hypot(v - mb, c[i] - mr)))));
    models.push({ mb, mr, mY, sg, cx: (f.x + f.w / 2) * w, cy: (f.y + f.h / 2) * h, fw: f.w * w, fh: f.h * h, f });
  }
  // the subject mask is used only when it covers the faces (a saliency model can pick something else)
  const sAt = (x, y) => subj.map[Math.min(subj.h - 1, Math.floor(y / h * subj.h)) * subj.w + Math.min(subj.w - 1, Math.floor(x / w * subj.w))] / 255;
  if (subj && models.length) { let s = 0; for (const m of models) s += sAt(m.cx, m.cy); if (s / models.length < 0.4) subj = null; }
  if (!models.length) { subj = null; models.push({ mb: -0.11, mr: 0.14, mY: 0.6, sg: 0.07, any: true }); }
  if (prior) { // the network says where; the faces' colour only trims it (things that are far from every face's skin colour)
    const ms = models.filter(m => !m.any);
    for (let i = 0; i < n; i++) {
      if (prior[i] < 0.02) continue; let c = ms.length ? 0 : 1;
      for (const m of ms) c = Math.max(c, (1 - smoothJ(m.sg * 1.6, m.sg * 3.5, Math.hypot(cb[i] - m.mb, cr[i] - m.mr))) * smoothJ(0.15, 0.35, Y[i] / Math.max(m.mY, 1e-3)));
      p[i] = prior[i] * (0.55 + 0.45 * c);
    }
  } else for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let best = 0;
    for (const m of models) {
      let v = (1 - smoothJ(m.sg, m.sg * 2.2, Math.hypot(cb[i] - m.mb, cr[i] - m.mr))) * smoothJ(0.3, 0.5, Y[i] / Math.max(m.mY, 1e-3)); if (v <= best) continue; // darker than skin in shade: hair, brows
      if (!m.any) { const dy = (y - m.cy) / m.fh; v *= (1 - smoothJ(3.5, 5, Math.abs(x - m.cx) / m.fw)) * smoothJ(-2.5, -1.5, dy) * (1 - smoothJ(7, 9, dy)); }
      if (v > best) best = v;
    }
    p[i] = subj && best > 0 ? best * smoothJ(0.15, 0.5, sAt(x, y)) : best;
  }
  gauss3(p, w, h, 1.2);
  const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = Math.round(smoothJ(0.3, 0.7, p[i]) * 255); return out;
}
async function runSkinAI(im) {
  const t0 = performance.now();
  const g0 = Object.assign({}, im.params.geo, { angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, tr: null, upright: null }), G0 = geometry(g0, im.fullW, im.fullH, true);
  const q = clone(im.params); q.masks = []; // the photo as developed, without the local adjustments (this mask's own included)
  const U = uniformsFromParams(q, im, {}); U.showMask = -1; U.clipWarn = 0; const r = renderer.readSmall(U, G0, 512, 'ai'), cv = rgbaCanvas(r);
  let faces = [], subj = null, prior = null;
  try { status('AI 尋找人臉…'); const sess = await loadFaceModel(); await new Promise(res => setTimeout(res, 30)); faces = (await findFaces(sess, cv)).slice(0, 12); } catch (e) { console.warn('skin: faces', e); }
  try { prior = await skinPrior(await loadSkinSeg(), cv, faces); } catch (e) { console.warn('skin: segmentation', e); }
  if (!prior && faces.length && CUR() === im) try { const ai = await runSubjectAI(im); subj = { map: AI.cache.get(ai.z), w: ai.w, h: ai.h }; } catch (e) { console.warn('skin: subject', e); }
  status('');
  const map = skinMap(r.px, r.w, r.h, faces, subj, prior);
  const z = new Uint8Array(await new Response(new Blob([map]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  let s = ''; for (let i = 0; i < z.length; i += 32768) s += String.fromCharCode.apply(null, z.subarray(i, i + 32768));
  const zz = btoa(s); AI.cache.set(zz, map);
  return { z: zz, w: r.w, h: r.h, faces: faces.length, seg: !!prior, ms: Math.round(performance.now() - t0), geo: { rot: im.params.geo.rot, flipH: im.params.geo.flipH, flipV: im.params.geo.flipV } };
}
// The result belongs to a photo and a mask id, not to a mask object: undo, redo and history replace the objects, and the user may
// have moved to another photo by the time it arrives. AI.skin keeps it (key: photo id : mask id) so a mask that comes back
// without one (redo, undo to the moment it was added) gets it again; ensureSkinMasks runs the AI for any that never got one.
const skinKey = (im, m) => im.id + ':' + m.id;
async function upgradeSkinMask(m, im = CUR()) {
  if (!im) return; const key = skinKey(im, m), id = m.id; AI.skin = AI.skin || new Map(); AI.skinBusy = AI.skinBusy || new Set(); AI.skinFail = AI.skinFail || new Set();
  if (AI.skinBusy.has(key)) return; AI.skinBusy.add(key);
  try {
    const ai = await runSkinAI(im), res = { z: ai.z, w: ai.w, h: ai.h, geo: ai.geo, im: im.id }; AI.skin.set(key, res);
    const mm = im.params.masks.find(x => x.id === id && x.type === 'skin'); if (!mm) return; // deleted or undone: kept in AI.skin for a redo
    mm.base = Object.assign({}, mm.base, { ai: res });
    if (CUR() !== im) { // the user moved on: record it for that photo without touching the screen
      const snap = JSON.stringify(im.params); if (im.hist[im.hi] !== snap) { im.hist = im.hist.slice(0, im.hi + 1); im.hist.push(snap); if (im.hist.length > 60) im.hist.shift(); im.hi = im.hist.length - 1; im.edited = true; saveEdits(im); }
      return;
    }
    BR.sig = ['', '', '', '']; syncBrush(im); requestRender(false); commit();
    toast(!ai.seg ? (ai.faces ? '人像分割模型無法載入，先依臉的膚色選取（旁邊顏色相近的東西可能被選到）。可以用橡皮擦修正。' : '人像分割模型無法載入，也找不到人臉；先選畫面中一般膚色範圍的顏色。')
      : ai.faces ? `已選取皮膚（${ai.faces} 張臉；臉、脖子、手臂、手）。用畫筆／橡皮擦修邊，再調色溫、色調、色相，讓示波器上的膚色靠到膚色線。` : '找不到人臉，已選取整張照片裡 AI 認出的皮膚。可以用畫筆／橡皮擦修正。', 7000, { kind: 'ok' });
  } catch (e) { console.error(e); status(''); AI.skinFail.add(key); if (CUR() === im) toast('膚色遮罩無法建立（' + (e.message || e) + '）。點一下這個遮罩可以再試一次。', 6000); }
  finally { AI.skinBusy.delete(key); }
}
// skin masks of the photo on screen that have no result, or one made for another photo (pasted settings): give them theirs
function ensureSkinMasks(im) {
  const pd = state.previewData; if (!im || !im.fullW || !renderer.src || !pd || pd.imId !== im.id || glDown()) return;
  let changed = false;
  for (const m of im.params.masks || []) {
    if (m.type !== 'skin') continue; const b = m.base || (m.base = { kind: 'skin' });
    if (b.ai && b.ai.im && b.ai.im !== im.id) delete b.ai;
    if (b.ai) continue; const key = skinKey(im, m), hit = AI.skin && AI.skin.get(key);
    if (hit) { b.ai = hit; changed = true; } // not a new history step: the step that had it is still there
    else if (!(AI.skinFail && AI.skinFail.has(key))) upgradeSkinMask(m, im);
  }
  if (changed) { BR.sig = ['', '', '', '']; requestRender(false); }
}
async function upgradeSubjectMask(m) {
  const im = CUR(); if (!im) return;
  try {
    const ai = await runSubjectAI(im); if (!im.params.masks.includes(m)) return;
    m.base = Object.assign({}, m.base, { ai }); BR.sig = ['', '', '', '']; syncBrush(im); requestRender(false); commit();
    toast(`AI 已選取主體（${ai.ms} ms）。可以用畫筆／橡皮擦修邊。`);
  } catch (e) { console.error(e); status(''); toast('AI 模型無法使用（' + (e.message || e) + '），先用一般演算法選取。', 5000); }
}

// ---------- design-system shell: grouped navigation, panel, gestures, theme ----------
// Eight groups in editing order (design system "ToolBar" / "Tabs"); groups with several sections get a segmented sub-nav.
const GROUPS = [
  { id: 'presets', name: '預設', icon: 'presets', tabs: [['presets', '預設集']] },
  { id: 'light', name: '光線', icon: 'light', tabs: [['light', '光線']] },
  { id: 'color', name: '顏色', icon: 'color', tabs: [['color', '基本'], ['hsl', 'HSL／點顏色'], ['grade', '色調分級']] },
  { id: 'curve', name: '曲線', icon: 'curve', tabs: [['curve', '曲線']] },
  { id: 'fx', name: '效果', icon: 'effects', tabs: [['fx', '效果']] },
  { id: 'detail', name: '細節', icon: 'detail', tabs: [['detail', '細節']] },
  { id: 'local', name: '局部', icon: 'mask', tabs: [['local', '遮罩'], ['heal', '修復']] },
  { id: 'geo', name: '幾何', icon: 'crop', tabs: [['crop', '裁切與變形'], ['lens', '鏡頭']] },
];
const GROUP_KEYS = {
  presets: ['film'], light: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dlighting', 'profile', 'profileAmt', 'camColor'],
  color: ['temp', 'tint', 'vibrance', 'saturation', 'hsl', 'pointColors', 'bw', 'bwmix', 'grade', 'calib'], curve: ['curves', 'pcurve'],
  fx: ['clarity', 'dehaze', 'texture', 'fade', 'vignette', 'vigMid', 'vigFeather', 'vigRound', 'vigHi', 'grain', 'grainSize', 'grainRough', 'glow'],
  detail: ['sharpen', 'sharpenRadius', 'sharpenMask', 'nrLum', 'nrColor'], local: ['masks', 'spots'], geo: ['geo', 'lens'],
};
const groupOf = tab => GROUPS.find(g => g.tabs.some(t => t[0] === tab));
const nav = { sub: {}, sections: [] }; // last sub-tab per group; [{el, keys}] section headers with a modified dot
function buildNav() {
  const tabs = $('#tabs'), tb = $('#toolbar'); tabs.innerHTML = ''; tb.innerHTML = '';
  for (const g of GROUPS) {
    const go = () => {
      const cur = groupOf(state.tab);
      if (cur === g && !app.classList.contains('desktop')) { setPanelMode($('#side').classList.contains('collapsed') ? 'auto' : 'collapsed'); return; } // tapping the current tool folds the panel
      selectTab(nav.sub[g.id] || g.tabs[0][0]); if ($('#side').classList.contains('collapsed')) setPanelMode('auto');
    };
    tabs.append(el('button', { 'data-group': g.id, 'data-tab': g.tabs[0][0], role: 'tab', onclick: go }, g.name, el('span', { class: 'dot' })));
    const b = el('button', { 'data-group': g.id, 'data-tab': g.tabs[0][0], role: 'tab', 'aria-label': g.name, onclick: go }); b.innerHTML = iconSVG(g.icon) + `<span>${g.name}</span><span class="dot"></span>`; tb.append(b);
  }
  updateNav(state.tab);
}
function updateNav(tab) {
  const g = groupOf(tab); if (g) nav.sub[g.id] = tab;
  for (const bar of [$('#tabs'), $('#toolbar')]) for (const b of bar.children) b.classList.toggle('on', !!g && b.dataset.group === g.id);
  const st = $('#subtabs'); st.innerHTML = '';
  if (g && g.tabs.length > 1) { for (const [id, name] of g.tabs) st.append(el('button', { class: id === tab ? 'on' : '', role: 'tab', onclick: () => selectTab(id) }, name)); st.classList.add('on'); }
  else st.classList.remove('on');
  for (const bar of [$('#tabs'), $('#toolbar')]) { const b = g && bar.querySelector(`[data-group="${g.id}"]`); if (b && (b.offsetLeft < bar.scrollLeft || b.offsetLeft + b.offsetWidth > bar.scrollLeft + bar.clientWidth)) bar.scrollTo({ left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' }); }
}
function refreshNavDots() {
  const im = CUR(); const d = im ? defaultsFor(im) : null; const p = im ? im.params : null;
  const differs = k => { if (!p) return false; const a = p[k], b = d[k]; if (k === 'masks' || k === 'spots' || k === 'pointColors') return !!(a && a.length); return JSON.stringify(a) !== JSON.stringify(b); };
  for (const bar of [$('#tabs'), $('#toolbar')]) for (const b of bar.children) b.classList.toggle('mod', (GROUP_KEYS[b.dataset.group] || []).some(differs));
  for (const s of nav.sections) s.el.classList.toggle('mod', s.keys.some(k => p && JSON.stringify(getPath(p, k)) !== JSON.stringify(getPath(d, k))));
}
// phone panel: peek (38vh) / tall (56vh) / collapsed (only the grab bar); drag the grab bar to snap
let panelMode = 'auto';
function setPanelMode(m) {
  panelMode = m; const side = $('#side');
  side.classList.toggle('collapsed', m === 'collapsed');
  if (m === 'peek') side.classList.remove('tall'); else if (m === 'tall') side.classList.add('tall');
  else if (m === 'auto') side.classList.toggle('tall', ['curve', 'hsl', 'presets'].includes(state.tab));
  side.style.height = '';
}
function initPanelDrag() {
  const side = $('#side'), grab = $('#grab'); let drag = null;
  grab.addEventListener('pointerdown', e => { if (app.classList.contains('desktop')) return; try { grab.setPointerCapture(e.pointerId); } catch { } drag = { y: e.clientY, h: side.getBoundingClientRect().height, moved: false }; side.classList.add('dragging'); });
  grab.addEventListener('pointermove', e => { if (!drag) return; const dy = drag.y - e.clientY; if (Math.abs(dy) > 4) drag.moved = true; side.classList.remove('collapsed'); side.style.height = Math.max(22, Math.min(innerHeight * 0.6, drag.h + dy)) + 'px'; });
  const end = () => { if (!drag) return; side.classList.remove('dragging');
    if (!drag.moved) { setPanelMode(side.classList.contains('collapsed') ? 'auto' : 'collapsed'); drag = null; return; }
    const h = side.getBoundingClientRect().height / innerHeight; drag = null;
    setPanelMode(h < 0.2 ? 'collapsed' : h < 0.47 ? 'peek' : 'tall'); };
  grab.addEventListener('pointerup', end); grab.addEventListener('pointercancel', end);
  // the photo area follows the panel live (drag, snap, collapse, first photo): refit and redraw in the same frame so it never stretches
  let rt = 0; new ResizeObserver(() => { const w = view.width, h = view.height; fitCanvas(); if (view.width !== w || view.height !== h) { draw(); clearTimeout(rt); rt = setTimeout(() => requestRender(false), 150); } }).observe($('#stage'));
}
// theme: dark (default) / light (outdoor); the photo surround follows the canvas token
function applyTheme(t) {
  document.documentElement.dataset.theme = t; try { localStorage.setItem('rawedit:theme', t); } catch { }
  const cs = getComputedStyle(document.documentElement);
  const hex = cs.getPropertyValue('--canvas').trim(); const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (m && renderer) { const v = parseInt(m[1], 16); renderer.bgColor = [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255]; draw(); }
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = cs.getPropertyValue('--surface').trim();
  for (const b of $('#themeSeg').children) b.classList.toggle('on', b.dataset.theme === t);
}
// one-line shooting info under the file name
function exifLine(im) {
  const m = im.meta || {}; const sh = m.shutter ? (m.shutter >= 1 ? m.shutter.toFixed(1) + 's' : '1/' + Math.round(1 / m.shutter) + 's') : '';
  const parts = [m.model || '', m.focal ? Math.round(m.focal) + 'mm' : '', m.aperture ? 'f/' + (+m.aperture.toFixed(1)) : '', sh, m.iso ? 'ISO ' + Math.round(m.iso) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : `${im.fullW}×${im.fullH}`;
}
function initDesignUI() {
  for (const b of document.querySelectorAll('[data-icon]')) { const lbl = b.dataset.label; b.innerHTML = iconSVG(b.dataset.icon, lbl ? 18 : 22) + (lbl ? `<span>${lbl}</span>` : ''); }
  buildNav(); initPanelDrag();
  const info = $('#sec-info'); if (info) { $('#menuInfo').append(info); info.classList.add('on'); }
  $('#mRedo').onclick = () => { $('#modalMenu').classList.remove('on'); redo(); };
  $('#mFilm').onclick = () => { $('#modalMenu').classList.remove('on'); $('#btnFilm').onclick(); };
  for (const b of $('#themeSeg').children) b.onclick = () => applyTheme(b.dataset.theme);
  let t = 'dark'; try { t = localStorage.getItem('rawedit:theme') || 'dark'; } catch { } applyTheme(t);
  // export format as a segmented control (the select stays the source of truth)
  const fs = $('#expFmtSeg'), sel = $('#expFmt');
  for (const o of sel.options) fs.append(el('button', { 'data-v': o.value, onclick: () => { sel.value = o.value; sel.dispatchEvent(new Event('change')); syncFmt(); } }, o.value === 'jpeg' ? 'JPEG' : o.value === 'tiff' ? 'TIFF 16 位元' : 'PNG 16 位元'));
  const syncFmt = () => { for (const b of fs.children) b.classList.toggle('on', b.dataset.v === sel.value); }; sel.addEventListener('change', syncFmt); syncFmt();
  // drag a file over the photo: dashed accent frame
  const stage = $('#stage'); let dz = 0;
  vw.addEventListener('dragenter', () => { dz++; stage.classList.add('dragover'); }); vw.addEventListener('dragleave', () => { if (--dz <= 0) { dz = 0; stage.classList.remove('dragover'); } });
  vw.addEventListener('drop', () => { dz = 0; stage.classList.remove('dragover'); });
  initPhotoGestures(); initSheets();
}
// sheets (export, more, paste): Esc closes, focus moves in on open and back on close, swipe the grab bar / title down to close (phone)
function initSheets() {
  const closeable = m => !(m.id === 'modalExport' && state.busy);
  const onToggle = m => {
    const on = m.classList.contains('on'); if (on === !!m._open) return; m._open = on;
    const sh = m.querySelector('.sheet'); if (!sh) return;
    if (on) {
      m._ret = document.activeElement; sh.style.transform = ''; sh.style.transition = '';
      if (!sh.querySelector(':scope > .sgrab')) sh.prepend(el('div', { class: 'sgrab', 'aria-hidden': 'true' }));
      const f = [...sh.querySelectorAll('button, select, input, [tabindex="0"]')].find(x => !x.disabled && x.offsetParent && !x.closest('.sgrab'));
      if (f) try { f.focus({ preventScroll: true }); } catch { }
    } else if (m._ret && m._ret.isConnected && m._ret.focus) { try { m._ret.focus({ preventScroll: true }); } catch { } m._ret = null; }
  };
  const watch = m => { if (m._watched) return; m._watched = true; new MutationObserver(() => onToggle(m)).observe(m, { attributes: true, attributeFilter: ['class'] }); };
  document.querySelectorAll('.modal').forEach(watch);
  new MutationObserver(ms => { for (const r of ms) for (const n of r.addedNodes) if (n.classList && n.classList.contains('modal')) watch(n); }).observe(document.body, { childList: true });
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return; const open = [...document.querySelectorAll('.modal.on')].pop(); if (!open || !closeable(open)) return;
    e.preventDefault(); e.stopPropagation(); open.classList.remove('on');
  }, true);
  document.addEventListener('pointerdown', e => {
    if (app.classList.contains('desktop') || e.button !== 0) return;
    const sh = e.target.closest && e.target.closest('.modal.on > .sheet'); if (!sh || !e.target.closest('.sgrab, .sheet > h3') || e.target.closest('button, input, select')) return;
    const m = sh.parentElement, y0 = e.clientY, t0 = Date.now(), H = sh.getBoundingClientRect().height; let dy = 0;
    sh.style.transition = 'none';
    const mv = ev => { dy = Math.max(0, ev.clientY - y0); sh.style.transform = dy ? `translateY(${dy}px)` : ''; };
    const up = () => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      sh.style.transition = 'transform 200ms ease-out';
      if ((dy > 90 || (dy > 40 && Date.now() - t0 < 250)) && closeable(m)) { sh.style.transform = `translateY(${H}px)`; setTimeout(() => m.classList.remove('on'), 190); }
      else sh.style.transform = '';
    };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
}
// press and hold the photo = original; swipe left/right = next/previous photo (when fitted and not in a tool that uses touches)
function initPhotoGestures() {
  let g = null;
  const busyTab = () => ['local', 'heal', 'crop'].includes(state.tab) || state.pickWB || state.pickPC || state.pickCR;
  view.addEventListener('pointerdown', e => {
    if (!CUR() || busyTab() || e.button !== 0) { g = null; return; }
    if (g && g.id !== e.pointerId) { clearTimeout(g.t); if (g.hold) { state.compare = 0; draw(); } g = null; return; } // second finger: pinch
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, t0: Date.now(), hold: false, moved: false };
    g.t = setTimeout(() => { if (!g || g.moved) return; g.hold = true; ensureBefore(); if (state.compare !== 2) { state.compare = 1; draw(); } }, 380);
  }, true);
  view.addEventListener('pointermove', e => { if (!g || e.pointerId !== g.id) return; if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) { g.moved = true; clearTimeout(g.t); } }, true);
  const end = e => {
    if (!g || e.pointerId !== g.id) return; clearTimeout(g.t);
    if (g.hold) { if (state.compare === 1) { state.compare = 0; draw(); } g = null; return; }
    const dx = e.clientX - g.x, dy = e.clientY - g.y, dt = Date.now() - g.t0;
    if (images.length > 1 && dt < 450 && Math.abs(dx) > 70 && Math.abs(dy) < 50 && Math.abs(state.zoom - 1) < 1e-6) { const n = cur + (dx < 0 ? 1 : -1); if (n >= 0 && n < images.length) selectImage(n); }
    g = null;
  };
  view.addEventListener('pointerup', end, true); view.addEventListener('pointercancel', e => { if (g && e.pointerId === g.id) { clearTimeout(g.t); if (g.hold && state.compare === 1) { state.compare = 0; draw(); } g = null; } }, true);
}

// ---------- film emulation LUTs ----------
// FILM_LUTS (filmluts.js): { size, list:[{id,name,d,...}], data: base64(zlib(all LUTs, size^3*3 bytes each, red fastest)) }
const FILM_LIST = (typeof FILM_LUTS !== 'undefined' && FILM_LUTS.list) || [];
for (const f of FILM_LIST) PRESETS.push({ id: 'lut_' + f.id, cat: 'lut', name: f.name, d: f.d, p: { film: { id: f.id, amount: f.amount ?? 100 } } });
let filmLUTState = null; // null | Promise | 'ready' | 'error'
function loadFilmLUTs() {
  if (filmLUTState || !FILM_LIST.length) return filmLUTState;
  filmLUTState = (async () => {
    const bin = Uint8Array.from(atob(FILM_LUTS.data), c => c.charCodeAt(0));
    const raw = new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const N = FILM_LUTS.size, n = N * N * N * 3;
    FILM_LIST.forEach((f, i) => renderer.setFilmLUT(f.id, N, decodeFilmLUT(raw.subarray(i * n, (i + 1) * n), N)));
    filmLUTState = 'ready';
    if (presetUI.cards) presetUI.cards.forEach(c => c.sig = '');
    if (CUR()) requestRender(false); schedulePresetThumbs();
  })().catch(e => { console.error(e); filmLUTState = 'error'; toast('膠片模擬資料載入失敗：' + e.message, 5000); });
  return filmLUTState;
}
// undo the encoding of tools/make_film_luts.py: running sum along red, then add the identity LUT (all mod 256)
function decodeFilmLUT(src, N) {
  const ident = Array.from({ length: N }, (_, i) => Math.round(i * 255 / (N - 1))), out = new Uint8Array(src.length);
  for (let b = 0, o = 0; b < N; b++) for (let g = 0; g < N; g++) {
    let dr = 0, dg = 0, db = 0;
    for (let r = 0; r < N; r++, o += 3) {
      dr = (dr + src[o]) & 255; dg = (dg + src[o + 1]) & 255; db = (db + src[o + 2]) & 255;
      out[o] = (dr + ident[r]) & 255; out[o + 1] = (dg + ident[g]) & 255; out[o + 2] = (db + ident[b]) & 255;
    }
  }
  return out;
}
const filmName = id => (FILM_LIST.find(f => f.id === id) || {}).name || id;

// ---------- presets panel ----------
// Presets only set ordinary sliders (see PRESETS in presets.js), so everything stays adjustable afterwards.
const PRESET_CATS = [['basic', '基本'], ['glow', '柔焦濾鏡'], ['lut', '膠片模擬'], ['fuji', '富士底片模擬'], ['japanese', '日系'], ['cinematic', '電影感'], ['film', '經典底片'], ['bw', '黑白'], ['master', '大師風格'], ['user', '我的']];
let presetUI = { edit: false };
let presetCat = 'lut'; try { presetCat = localStorage.getItem('rawedit:pcat') || 'lut'; } catch { }
let hiddenPresets = new Set(); try { hiddenPresets = new Set(JSON.parse(localStorage.getItem('rawedit:hidden') || '[]')); } catch { }
const saveHidden = () => { try { localStorage.setItem('rawedit:hidden', JSON.stringify([...hiddenPresets])); } catch { } };
const presetItems = cat => cat === 'user'
  ? userPresets.map((p, i) => ({ p, id: 'u' + i, user: true, i }))
  : PRESETS.map((p, i) => ({ p, id: 'b:' + (p.id || i) })).filter(x => (x.p.cat || 'basic') === cat);
const visibleItems = cat => presetItems(cat).filter(x => x.user || !hiddenPresets.has(x.id));
function buildPresetPanel(sec) {
  presetUI.editBtn = el('button', { onclick: () => { presetUI.edit = !presetUI.edit; renderPresetGrid(); } }, '管理');
  sec.append(hdr('預設集', presetUI.editBtn, el('button', { onclick: savePresetDialog }, '＋ 儲存目前設定')));
  const chips = el('div', { class: 'pcats' }); sec.append(chips); presetUI.chips = chips;
  presetUI.editBar = el('div', { class: 'toolbar peditbar' },
    el('button', { onclick: () => { for (const it of presetItems(presetCat)) hiddenPresets.delete(it.id); saveHidden(); renderPresetGrid(); } }, '這類全部顯示'),
    el('button', { onclick: () => { for (const it of presetItems(presetCat)) if (!it.user) hiddenPresets.add(it.id); saveHidden(); renderPresetGrid(); } }, '這類全部隱藏'),
    el('button', { onclick: () => { if (confirm('顯示所有預設集？')) { hiddenPresets.clear(); saveHidden(); renderPresetGrid(); } } }, '全部還原'));
  sec.append(presetUI.editBar);
  presetUI.amt = makeSlider('_presetAmount', '強度', 0, 150, 1, fmt.pos); sec.append(presetUI.amt);
  presetUI.filmRow = el('div', { class: 'filmrow' },
    hdr('', el('button', { onclick: () => { const im = CUR(); if (!im) return; im.params.film = { id: '', amount: 100 }; refreshAll(); commit(); } }, '移除膠片')),
    makeSlider('film.amount', '膠片強度', 0, 100, 1, fmt.pos));
  sec.append(presetUI.filmRow);
  const grid = el('div', { class: 'presets' }); sec.append(grid); presetUI.grid = grid;
  presetUI.hint = el('div', { class: 'hint' }); sec.append(presetUI.hint);
  renderPresetGrid();
}
// the amount slider lives outside params: emulate a param path on a side object
for (const d of [DEFAULTS, IMG_DEFAULTS]) Object.defineProperty(d, '_presetAmount', { value: 100, enumerable: false });
function renderPresetGrid() {
  const grid = presetUI.grid; if (!grid) return; grid.innerHTML = '';
  const edit = presetUI.edit;
  // categories with nothing visible disappear outside the manager ("我的" always stays, it holds the save hint)
  const cats = PRESET_CATS.filter(([id]) => (id !== 'lut' || FILM_LIST.length) && (edit || id === 'user' || visibleItems(id).length) && presetItems(id).length + (id === 'user' ? 1 : 0));
  if (!cats.some(([id]) => id === presetCat)) presetCat = cats[0][0];
  presetUI.chips.innerHTML = '';
  for (const [id, name] of cats) presetUI.chips.append(el('button', { class: id === presetCat ? 'on' : '', onclick: () => { presetCat = id; try { localStorage.setItem('rawedit:pcat', id); } catch { } renderPresetGrid(); } }, name));
  presetUI.editBtn.textContent = edit ? '完成' : '管理'; presetUI.editBtn.classList.toggle('on', edit);
  presetUI.editBar.style.display = edit ? '' : 'none'; presetUI.amt.style.display = edit ? 'none' : '';
  presetUI.hint.textContent = edit ? '點卡片切換顯示／隱藏，隱藏的預設集不會出現在清單裡。設定存在這台裝置。'
    : '點一下套用，換別的預設會直接取代、不會疊加；之後手動調過的滑桿會保留。預設集只是幫你拉好滑桿，套用後每個都能再調。「膠片模擬」是底片 LUT，會疊在你的調整之後，可用「膠片強度」調整或移除。不影響裁切、局部調整與鏡頭校正。';
  if (presetCat === 'lut') loadFilmLUTs();
  const items = edit ? presetItems(presetCat) : visibleItems(presetCat);
  const card = (it, label, sub) => {
    const cv = el('canvas', { class: 'pthumb', width: 300, height: 200 });
    const off = !it.user && it.id !== 'none' && hiddenPresets.has(it.id);
    const click = () => {
      if (edit) { if (it.user || it.id === 'none') return; hiddenPresets.has(it.id) ? hiddenPresets.delete(it.id) : hiddenPresets.add(it.id); saveHidden(); b.classList.toggle('off'); return; }
      if (it.id === 'none') clearPresetUI(); else if (b.classList.contains('on')) clearPresetUI(); else applyPresetUI(it.p, it.id); // tapping the selected card again = back to before
    };
    const attrs = { class: 'pcard' + (it.user ? ' user' : '') + (off ? ' off' : '') + (edit ? ' editing' : ''), 'data-id': it.id, onclick: click };
    if (it.user) attrs.oncontextmenu = e => { e.preventDefault(); if (confirm('刪除預設集「' + it.p.name + '」？')) { userPresets.splice(it.i, 1); saveUserPresets(); renderPresetGrid(); } };
    const b = el('button', attrs, cv, el('span', { class: 'pn' }, label), el('small', {}, sub), edit && !it.user ? el('span', { class: 'ptick' }) : '');
    grid.append(b); return { btn: b, canvas: cv, preset: it.id === 'none' ? null : it.p, id: it.id, sig: '' };
  };
  presetUI.cards = edit ? [] : [card({ id: 'none' }, '原圖', '不套用預設')];
  for (const it of items) presetUI.cards.push(card(it, it.p.name, it.p.d || it.p.en || (it.user ? '我的預設 · 長按/右鍵刪除' : '')));
  if (presetCat === 'user' && !items.length) grid.append(el('div', { class: 'hint' }, '還沒有自己的預設。調好一張照片後，按上方「＋ 儲存目前設定」。'));
  refreshPresetUI(); schedulePresetThumbs();
}
// Params a preset is applied on top of: switching between presets starts again from the pre-preset photo instead of stacking.
// Sliders the user moved after applying the preset are kept (they override the pre-preset values).
function presetBaseFor(im) {
  if (!im.presetId || !im.presetBase || !im.presetResult) return im.params;
  const cur = stripAmount(im.params); if (JSON.stringify(cur) === im.presetResult) return im.presetBase;
  const res = JSON.parse(im.presetResult), base = clone(im.presetBase);
  for (const k of Object.keys(cur)) { if (k === 'geo' || k === 'masks' || k === 'lens') continue; if (JSON.stringify(cur[k]) !== JSON.stringify(res[k])) base[k] = clone(cur[k]); }
  return base;
}
function applyPresetUI(p, id, fromAmount) {
  const im = CUR(); if (!im) return;
  { const base = presetBaseFor(im); if (base !== im.presetBase) im.presetBase = clone(stripAmount(base)); im.presetId = id; im.presetObj = p; }
  const amount = (im.params._presetAmount ?? 100) / 100;
  const np = applyPreset(im.presetBase, p.p, amount); np.geo = im.params.geo; np.masks = im.params.masks; np.lens = im.params.lens; np._presetAmount = im.params._presetAmount ?? 100; im.params = np;
  im.presetResult = JSON.stringify(stripAmount(np));
  refreshAll(); if (!fromAmount) commit(); else { clearTimeout(applyPresetUI.t); applyPresetUI.t = setTimeout(commit, 400); }
}
function clearPresetUI() {
  const im = CUR(); if (!im || !im.presetId) return;
  const base = presetBaseFor(im); if (base === im.params) { im.presetId = null; refreshPresetUI(); return; }
  const np = clone(base); np.geo = im.params.geo; np.masks = im.params.masks; np.lens = im.params.lens; im.params = np; im.presetId = null; im.presetResult = null;
  refreshAll(); commit();
}
function refreshPresetUI() {
  const im = CUR(); if (!presetUI.cards) return;
  const cur = im && im.presetId && JSON.stringify(stripAmount(im.params)) === im.presetResult ? im.presetId : 'none';
  for (const c of presetUI.cards) c.btn.classList.toggle('on', !presetUI.edit && !!im && c.id === cur);
  const f = im && im.params.film && im.params.film.id;
  if (presetUI.filmRow) { presetUI.filmRow.style.display = f && !presetUI.edit ? '' : 'none'; if (f) presetUI.filmRow.querySelector('.hdr span').textContent = '膠片：' + filmName(f); }
}
// Live thumbnails: each preset rendered from the current photo (small GPU render, a few per frame so the UI stays responsive)
const presetThumbJob = { seq: 0 };
function schedulePresetThumbs() {
  const seq = ++presetThumbJob.seq; const im = CUR();
  if (!im || state.tab !== 'presets' || !presetUI.cards || !renderer.src || !state.previewData || state.previewData.imId !== im.id) return;
  const base = stripAmount(presetBaseFor(im)); const G = geometry(im.params.geo, im.fullW, im.fullH);
  const sig = im.id + '|' + JSON.stringify(base) + '|' + G.outW + 'x' + G.outH + '|' + (filmLUTState === 'ready');
  const todo = presetUI.cards.filter(c => c.sig !== sig); let i = 0;
  const step = () => {
    if (seq !== presetThumbJob.seq || CUR() !== im || state.tab !== 'presets') return;
    const t0 = performance.now();
    try { while (i < todo.length && performance.now() - t0 < 24) { drawPresetThumb(im, base, G, todo[i]); todo[i].sig = sig; i++; } }
    finally { renderer.setCurveLUT(curveLUTFor(im.params)); } // thumbnails swap the curve LUT; restore it for the main view
    if (i < todo.length) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function drawPresetThumb(im, base, G, card) {
  const p = card.preset ? applyPreset(base, card.preset.p, 1) : base;
  const U = uniformsFromParams(p, im, {}); U.showMask = -1; U.clipWarn = 0;
  renderer.setCurveLUT(curveLUTFor(p));
  const cv = card.canvas, CW = cv.width, CH = cv.height;
  const fitW = G.outW / G.outH > CW / CH ? Math.round(CH * 2 * G.outW / G.outH) : CW * 2; // render ~2x the box for a clean downscale
  const { px, w, h } = renderer.readSmall(U, G, fitW, 'pthumb');
  const tmp = presetUI.tmp || (presetUI.tmp = document.createElement('canvas')); tmp.width = w; tmp.height = h;
  const img = new ImageData(w, h);
  img.data.set(px); // the result target is already stored top row first (draw() flips it for the screen)
  tmp.getContext('2d').putImageData(img, 0, 0);
  const g = cv.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  const s = Math.max(CW / w, CH / h), dw = w * s, dh = h * s; // cover
  g.drawImage(tmp, (CW - dw) / 2, (CH - dh) / 2, dw, dh);
}
function savePresetDialog() {
  const im = CUR(); if (!im) return; const name = prompt('預設集名稱：', '我的預設 ' + (userPresets.length + 1)); if (!name) return;
  userPresets.push({ name, p: paramsToPreset(im.params) }); saveUserPresets(); presetCat = 'user'; presetUI.edit = false; try { localStorage.setItem('rawedit:pcat', 'user'); } catch { } renderPresetGrid(); toast('已儲存到「我的」');
}
function saveUserPresets() { try { localStorage.setItem('rawedit:presets', JSON.stringify(userPresets)); } catch { } }

// ---------- history ----------
function commit() {
  const im = CUR(); if (!im) return; const snap = JSON.stringify(im.params);
  if (im.hist[im.hi] === snap) return;
  im.hist = im.hist.slice(0, im.hi + 1); im.hist.push(snap); if (im.hist.length > 60) im.hist.shift(); im.hi = im.hist.length - 1;
  im.edited = JSON.stringify(stripAmount(im.params)) !== JSON.stringify(clone(defaultsFor(im)));
  if (state.tab === 'presets') { refreshPresetUI(); clearTimeout(commit.pt); commit.pt = setTimeout(schedulePresetThumbs, 500); }
  renderHistoryUI(); refreshNavDots(); updateUndoButtons(); saveEdits(im); updateFilmstrip();
}
function stripAmount(p) { const c = clone(p); delete c._presetAmount; return c; }
function undo() { const im = CUR(); if (!im || im.hi <= 0) return; im.hi--; im.params = JSON.parse(im.hist[im.hi]); im.presetId = null; refreshAll(); updateUndoButtons(); saveEdits(im); }
function redo() { const im = CUR(); if (!im || im.hi >= im.hist.length - 1) return; im.hi++; im.params = JSON.parse(im.hist[im.hi]); im.presetId = null; refreshAll(); updateUndoButtons(); saveEdits(im); }
function updateUndoButtons() { const im = CUR(); $('#btnUndo').disabled = !im || im.hi <= 0; $('#btnRedo').disabled = !im || im.hi >= im.hist.length - 1; }
// Every change is saved by itself: in the browser's storage, and for a photo opened through 「開啟資料夾」 also as the same-name
// .json beside it (written a little later, so a slider drag is one write).
function saveEdits(im) {
  if (im.file._preview) { // a stand-in for a missing original: nothing of it is kept, and the user is told so at the first change
    if (!im._prevWarned) { im._prevWarned = true; toast('這是預覽小圖，在它上面的調整不會保存。要繼續修請開啟原檔。', 6000); } return;
  }
  schedulePrev(im);
  clearTimeout(im._saveT); im._saveT = setTimeout(() => { try { KV.set('rawedit:edit:' + im.key, JSON.stringify(stripAmount(im.params))); } catch (e) { KV.fail(e); } }, 300);
  if (im.file && im.file._dir) { clearTimeout(im._sideT); im._sideT = setTimeout(() => writeSidecar(im), 1500); }
}
const sidecarName = im => im.name.replace(/\.[^.]+$/, '') + '.json';
async function writeSidecar(im) {
  try { const fh = await im.file._dir.getFileHandle(sidecarName(im), { create: true }), w = await fh.createWritable(); await w.write(settingsJSON(im)); await w.close(); }
  catch (e) { console.error('sidecar', e); if (!writeSidecar.warned) { writeSidecar.warned = true; toast('無法把設定檔寫到資料夾（' + (e.message || e) + '）。調整仍存在瀏覽器裡。', 7000, { kind: 'err' }); } }
}
// the edits stored for a file; when the modification time differs (a copy made on another device) the same name and size will do
function loadEdits(key) {
  try {
    let s = KV.get('rawedit:edit:' + key);
    if (!s) { const pre = 'rawedit:edit:' + key.slice(0, key.lastIndexOf('|') + 1), hits = []; for (const k of KV.m.keys()) if (k.startsWith(pre)) hits.push(k); if (hits.length === 1) s = KV.get(hits[0]); }
    return s ? mergeParams(JSON.parse(s)) : null;
  } catch { return null; }
}
// settings saved before the camera-JPEG distortion existed (no lens.jpeg) keep it off: the picture's geometry stays as it was
function mergeParams(p) { if (p && p.glow) p = Object.assign({}, p, { glow: migrateGlow(p.glow) }); const d = defaultParams(); if (p && !(p.lens && 'jpeg' in p.lens)) d.lens.jpeg = false; const deep = (a, b) => { for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') deep(a[k], b[k]); else a[k] = b[k]; } }; deep(d, p || {}); return d; }

// ---------- rendering ----------
const view = $('#view'), overlay = $('#overlay');
function fitCanvas() {
  const w = $('#stage').clientWidth, h = $('#stage').clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  if (view.width !== Math.round(w * dpr) || view.height !== Math.round(h * dpr)) { view.width = Math.round(w * dpr); view.height = Math.round(h * dpr); overlay.width = view.width; overlay.height = view.height; fitView(); requestDraw(); }
}
let renderReq = null, fullTimer = null, histTimer = null;
function requestRender(interactive) {
  const im = CUR(); if (!im || !renderer.src || glDown()) return;
  if (renderReq) cancelAnimationFrame(renderReq);
  renderReq = requestAnimationFrame(() => {
    renderReq = null; if (glDown() || !renderer.src) return;
    const G = currentGeometry();
    // never render the preview above the decoded source resolution (half-size decode -> half the pixels)
    const qFull = previewQ(); const big = G.outW * G.outH * qFull * qFull > 2.5e6;
    const q = (interactive && big && !state.hq) ? qFull * 0.5 : qFull;
    syncBrush(im);
    renderer.renderResult(uniformsFromParams(im.params, im), G, q);
    draw();
    clearTimeout(fullTimer);
    if (q < qFull) fullTimer = setTimeout(() => { if (CUR() !== im || glDown() || !renderer.src) return; syncBrush(im); renderer.renderResult(uniformsFromParams(im.params, im), currentGeometry(), previewQ()); draw(); }, 220);
    clearTimeout(histTimer); histTimer = setTimeout(updateHistogram, interactive ? 160 : 0);
  });
}
function previewQ() { const s = renderer.src; return s && s.scale > 1 ? 1 / s.scale : 1; }
function currentGeometry() { const im = CUR(); return geometry(im.params.geo, im.fullW, im.fullH, state.cropMode); }
let drawReq = null; function requestDraw() { if (drawReq) return; drawReq = requestAnimationFrame(() => { drawReq = null; draw(); }); }
function viewMatrix() {
  const R = renderer.result; if (!R) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const cw = view.width, ch = view.height, G = currentGeometry();
  const fit = Math.min(cw / G.outW, ch / G.outH); const sc = fit * state.zoom;
  const sx = G.outW * sc / cw, sy = G.outH * sc / ch;
  return [sx, 0, 0, 0, -sy, 0, state.panX * 2 / cw, -state.panY * 2 / ch, 1];
}
function fitView() { state.zoom = 1; state.panX = 0; state.panY = 0; updateZoomLabel(); }
function updateZoomLabel() { const im = CUR(); if (!im) { $('#zoomlbl').textContent = ''; return; } const G = currentGeometry(); const fit = Math.min(view.width / G.outW, view.height / G.outH); const pct = fit * state.zoom * 100 / (Math.min(devicePixelRatio || 1, 2)); $('#zoomlbl').textContent = (state.zoom === 1 ? '符合視窗 · ' : '') + Math.round(pct) + '%'; }
function draw() {
  if (!renderer.result || glDown()) return;
  renderer.draw(viewMatrix(), state.compare, state.split);
  drawOverlay();
}
// Screen-space helpers (CSS px → canvas px handled via dpr in pointer handlers)
function frameToScreen(fx, fy) { // frame px (uncropped straightened frame) → canvas px
  const G = currentGeometry(); const cw = view.width, ch = view.height; const fit = Math.min(cw / G.outW, ch / G.outH) * state.zoom;
  const ox = cw / 2 + state.panX - G.outW * fit / 2, oy = ch / 2 + state.panY - G.outH * fit / 2;
  return [ox + fx * fit, oy + fy * fit];
}
function screenToFrame(sx, sy) { const G = currentGeometry(); const cw = view.width, ch = view.height; const fit = Math.min(cw / G.outW, ch / G.outH) * state.zoom; const ox = cw / 2 + state.panX - G.outW * fit / 2, oy = ch / 2 + state.panY - G.outH * fit / 2; return [(sx - ox) / fit, (sy - oy) / fit]; }
// Where the camera focused (RAW only): the maker note gives it in the sensor frame, the orientation flag turns it like the picture
function focusRects(im) {
  const F = im.focus, f = im.meta ? im.meta.flip : 0, Lm = Math.max(im.fullW, im.fullH), sw = f & 4 ? im.fullH : im.fullW, sh = f & 4 ? im.fullW : im.fullH;
  // a crop mode (DX, 16:9 ...) records the point against a frame that is not the decoded picture: show nothing, not a wrong place
  if (Math.abs(F.fw - sw) > 0.02 * sw || Math.abs(F.fh - sh) > 0.02 * sh) return [];
  return F.pts.map(p => {
    let x = f & 1 ? 1 - p.x : p.x, y = f & 2 ? 1 - p.y : p.y, w = p.w, h = p.h;
    if (f & 4) { [x, y] = [y, x]; [w, h] = [h, w]; }
    return { x: x * im.fullW / Lm, y: y * im.fullH / Lm, w: w * im.fullW / Lm, h: h * im.fullH / Lm };
  });
}
function drawFocus(ctx, im) {
  const rs = focusRects(im); if (!rs.length) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), G = currentGeometry(), Lm = Math.max(im.fullW, im.fullH); // the geometry once, not per corner
  const fit = Math.min(view.width / G.outW, view.height / G.outH) * state.zoom, ox = view.width / 2 + state.panX - G.outW * fit / 2, oy = view.height / 2 + state.panY - G.outH * fit / 2;
  const persp = G.m[2] || G.m[5] || G.m[8] !== 1, R = persp ? H3.inv([G.m[0], G.m[3], G.m[6], G.m[1], G.m[4], G.m[7], G.m[2], G.m[5], G.m[8]]) : null;
  const pt = (x, y) => { const o = R ? H3.ap(R, x * Lm, y * Lm) : invMap(G.m, x * Lm, y * Lm); return [ox + o[0] * fit, oy + o[1] * fit]; };
  ctx.beginPath();
  for (const r of rs) [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], i) => { const q = pt(r.x + a * r.w / 2, r.y + b * r.h / 2); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); if (i === 3) ctx.closePath(); });
  ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4 * dpr; ctx.stroke(); ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 2 * dpr; ctx.stroke();
}
function drawOverlay() {
  const ctx = overlay.getContext('2d'); ctx.clearRect(0, 0, overlay.width, overlay.height);
  const im = CUR(); if (!im || !im.fullW) return;
  if (state.focusPt && im.focus && state.tab !== 'local' && state.tab !== 'heal' && state.previewData && state.previewData.imId === im.id) drawFocus(ctx, im); // not over the previous photo while this one loads
  if (state.tab === 'local') { drawLocalOverlay(ctx); return; }
  if (state.tab === 'heal') { drawHealOverlay(ctx); return; }
  if (!state.cropMode) return;
  const G = currentGeometry(); const c = im.params.geo.crop;
  const [x0, y0] = frameToScreen(c.x * G.Wr, c.y * G.Hr), [x1, y1] = frameToScreen((c.x + c.w) * G.Wr, (c.y + c.h) * G.Hr);
  const [fx0, fy0] = frameToScreen(0, 0), [fx1, fy1] = frameToScreen(G.Wr, G.Hr);
  ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.beginPath(); ctx.rect(fx0, fy0, fx1 - fx0, fy1 - fy0); ctx.rect(x0, y0, x1 - x0, y1 - y0); ctx.fill('evenodd');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1 * dpr; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  drawCropGuides(ctx, x0, y0, x1, y1, dpr);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * dpr; const L = 18 * dpr;
  for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { ctx.beginPath(); ctx.moveTo(cx, cy + dy * L); ctx.lineTo(cx, cy); ctx.lineTo(cx + dx * L, cy); ctx.stroke(); }
  for (const [ax, ay, bx, by] of [[(x0 + x1) / 2 - L / 2, y0, (x0 + x1) / 2 + L / 2, y0], [(x0 + x1) / 2 - L / 2, y1, (x0 + x1) / 2 + L / 2, y1], [x0, (y0 + y1) / 2 - L / 2, x0, (y0 + y1) / 2 + L / 2], [x1, (y0 + y1) / 2 - L / 2, x1, (y0 + y1) / 2 + L / 2]]) { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
}
function updateHistogram() {
  const im = CUR(), on = im && renderer.src && !glDown();
  $('#histo').style.display = on && state.hist ? '' : 'none'; $('#scope').style.display = on && state.scope ? '' : 'none'; $('#scope').classList.toggle('top', !state.hist);
  if (!on || !(state.hist || state.scope)) return;
  const HU = uniformsFromParams(im.params, im); HU.showMask = -1; HU.clipWarn = 0;
  // with a mask selected in the local tab the scope shows where that mask's pixels sit (its weight comes back in alpha)
  HU.maskA = state.tab === 'local' && state.maskSel >= 0 && state.maskSel < HU.nMasks ? state.maskSel : -1;
  const { px, w, h } = renderer.readSmall(HU, currentGeometry(), 256);
  if (state.scope) drawScope(px, w, h, HU.maskA >= 0);
  if (!state.hist) return;
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256), hl = new Uint32Array(256);
  for (let i = 0; i < w * h * 4; i += 4) { hr[px[i]]++; hg[px[i + 1]]++; hb[px[i + 2]]++; hl[(px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8]++; }
  const cv = $('#histo'), ctx = cv.getContext('2d'); ctx.clearRect(0, 0, cv.width, cv.height);
  let mx = 1; for (let i = 2; i < 254; i++) mx = Math.max(mx, hr[i], hg[i], hb[i]);
  ctx.globalCompositeOperation = 'lighter';
  for (const [hh, col] of [[hr, 'rgba(255,70,70,0.75)'], [hg, 'rgba(70,255,90,0.75)'], [hb, 'rgba(80,130,255,0.75)']]) {
    ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, cv.height);
    for (let i = 0; i < 256; i++) ctx.lineTo(i / 255 * cv.width, cv.height - Math.min(1, hh[i] / mx) * cv.height * 0.95);
    ctx.lineTo(cv.width, cv.height); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  curveEd.hist = Array.from(hl); if (state.tab === 'curve') curveEd.draw();
}
// Vectorscope: every pixel plotted by its chroma (Rec.709 Cb right, Cr up), so hue is the angle and saturation the distance from
// the centre. Ring: chroma SCOPE_MAX (more saturated colours sit on it), dots: the six primaries, line: the skin tone line (123 deg),
// where skin of any complexion falls when the white balance is right. masked: alpha of px = weight of the selected mask.
const SCOPE_MAX = 0.28, SKIN_DEG = 123;
const scopeRGB = (cb, cr, y) => [y + 1.5748 * cr, y - 0.1873 * cb - 0.4681 * cr, y + 1.8556 * cb].map(v => Math.round(255 * Math.min(1, Math.max(0, v))));
function drawScope(px, w, h, masked) {
  const cv = $('#scope'), ctx = cv.getContext('2d'), N = cv.width, c = N / 2, R = c - 14, k = R / SCOPE_MAX;
  const all = new Float32Array(N * N), sel = masked ? new Float32Array(N * N) : null;
  for (let i = 0; i < w * h * 4; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255; let x = (-0.1146 * r - 0.3854 * g + 0.5 * b) * k, y = (0.5 * r - 0.4542 * g - 0.0458 * b) * k;
    const d = Math.hypot(x, y); if (d > R) { x *= R / d; y *= R / d; }
    const o = Math.round(c - y) * N + Math.round(c + x); all[o]++; if (sel) sel[o] += px[i + 3] / 255;
  }
  const dots = scopeBuf || (scopeBuf = document.createElement('canvas')); dots.width = dots.height = N;
  const img = new ImageData(N, N), D = img.data, ref = Math.log1p(w * h / 400);
  for (let o = 0; o < N * N; o++) {
    if (!all[o]) continue; const x = (o % N - c) / k, y = (c - Math.floor(o / N)) / k;
    const tA = Math.min(1, Math.log1p(all[o]) / ref), tS = sel ? Math.min(1, Math.log1p(sel[o] * 3) / ref) : 0, col = scopeRGB(x, y, 0.62), q = o * 4;
    if (sel) { const g = 150; D[q] = col[0] * tS + g * (1 - tS); D[q + 1] = col[1] * tS + g * (1 - tS); D[q + 2] = col[2] * tS + g * (1 - tS); D[q + 3] = 255 * Math.max(tS, 0.22 * tA); }
    else { D[q] = col[0]; D[q + 1] = col[1]; D[q + 2] = col[2]; D[q + 3] = 255 * (0.25 + 0.75 * tA); }
  }
  dots.getContext('2d').putImageData(img, 0, 0);
  ctx.clearRect(0, 0, N, N); ctx.lineCap = 'round';
  const pt = (deg, rr) => [c + Math.cos(deg * Math.PI / 180) * rr, c - Math.sin(deg * Math.PI / 180) * rr];
  ctx.lineWidth = 3; // hue ring
  for (let a = 0; a < 360; a += 5) { const col = scopeRGB(Math.cos(a * Math.PI / 180) * 0.2, Math.sin(a * Math.PI / 180) * 0.2, 0.6); ctx.strokeStyle = `rgb(${col})`; ctx.beginPath(); ctx.arc(c, c, R, -(a + 5.5) * Math.PI / 180, -a * Math.PI / 180); ctx.stroke(); }
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.setLineDash([4, 5]);
  for (const [r, g, b] of [[1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 1], [0, 1, 0], [1, 1, 0]]) { // primaries: spoke and dot
    const deg = Math.atan2(0.5 * r - 0.4542 * g - 0.0458 * b, -0.1146 * r - 0.3854 * g + 0.5 * b) * 180 / Math.PI, p = pt(deg, R);
    ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(p[0], p[1]); ctx.stroke();
    ctx.fillStyle = `rgb(${r * 255},${g * 255},${b * 255})`; ctx.beginPath(); ctx.arc(p[0], p[1], 6, 0, 7); ctx.fill();
  }
  ctx.setLineDash([]);
  ctx.drawImage(dots, 0, 0);
  const s = pt(SKIN_DEG, R - 4), t = pt(SKIN_DEG, R + 7); // skin tone line, drawn over the trace
  ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(s[0], s[1]); ctx.stroke();
  ctx.strokeStyle = '#ffd9b8'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(s[0], s[1]); ctx.stroke();
  ctx.fillStyle = '#ffd9b8'; ctx.beginPath(); ctx.arc(t[0], t[1], 5, 0, 7); ctx.fill(); // a small head-and-shoulders mark at its end
  ctx.beginPath(); ctx.arc(t[0], t[1] + 12, 8, Math.PI, 0); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.beginPath(); ctx.arc(c, c, 2, 0, 7); ctx.fill();
}
let scopeBuf = null;
function onCurveChange() { const im = CUR(); if (!im) return; im.params.curves = clone(curveEd.curves); renderer.setCurveLUT(curveLUTFor(im.params)); requestRender(true); clearTimeout(onCurveChange.t); onCurveChange.t = setTimeout(commit, 400); }


// ---------- local masks: coordinates, overlay, interaction ----------
// Mask geometry is stored in "iso" units: lens-corrected full-image pixels divided by the long edge.
function invMap(m, x, y) { if (m[2] || m[5] || m[8] !== 1) { const R = H3.inv([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]); return H3.ap(R, x, y); } const a = m[0], b = m[1], c = m[3], d = m[4], X = x - m[6], Y = y - m[7], det = a * d - b * c; return [(d * X - c * Y) / det, (-b * X + a * Y) / det]; }
function isoToCanvas(ix, iy) { const im = CUR(); const Lm = Math.max(im.fullW, im.fullH); const G = currentGeometry(); const o = invMap(G.m, ix * Lm, iy * Lm); return frameToScreen(o[0], o[1]); }
function canvasToIso(sx, sy) { const im = CUR(); const Lm = Math.max(im.fullW, im.fullH); const G = currentGeometry(); const f = screenToFrame(sx, sy); const p = mapPt(G.m, f[0], f[1]); return [p[0] / Lm, p[1] / Lm]; }
function maskHandles(m) {
  if (m.type === 'linear') {
    const a = isoToCanvas(m.x0, m.y0), b = isoToCanvas(m.x1, m.y1);
    return [{ k: 'p0', x: a[0], y: a[1] }, { k: 'p1', x: b[0], y: b[1] }, { k: 'mid', x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }];
  }
  if (m.type === 'radial') {
    const t = (m.angle || 0) * Math.PI / 180, ux = Math.cos(t), uy = Math.sin(t);
    const P = (du, dv) => isoToCanvas(m.cx + ux * du - uy * dv, m.cy + uy * du + ux * dv);
    const c = P(0, 0), a = P(m.rx, 0), b = P(-m.rx, 0), d = P(0, m.ry), e = P(0, -m.ry);
    return [{ k: 'c', x: c[0], y: c[1] }, { k: 'u+', x: a[0], y: a[1] }, { k: 'u-', x: b[0], y: b[1] }, { k: 'v+', x: d[0], y: d[1] }, { k: 'v-', x: e[0], y: e[1] }];
  }
  return [];
}
function maskHit(x, y) {
  const m = activeMask(); if (!m) return null; const R = 26 * dprNow();
  let best = null, bd = R; for (const h of maskHandles(m)) { const d = Math.hypot(h.x - x, h.y - y); if (d < bd) { bd = d; best = h.k; } }
  if (best) return best;
  if (m.type === 'radial') { // inside the ellipse = move
    const [ix, iy] = canvasToIso(x, y); const t = (m.angle || 0) * Math.PI / 180, qx = ix - m.cx, qy = iy - m.cy;
    const u = (Math.cos(t) * qx + Math.sin(t) * qy) / m.rx, v = (-Math.sin(t) * qx + Math.cos(t) * qy) / m.ry; if (u * u + v * v < 1) return 'c';
  }
  return null;
}
function maskDrag(g, x, y) {
  const m = activeMask(); if (!m) return; const p = canvasToIso(x, y), dx = p[0] - g.start[0], dy = p[1] - g.start[1], m0 = g.m0;
  if (m.type === 'linear') {
    if (g.key === 'p0' || g.key === 'mid') { m.x0 = m0.x0 + dx; m.y0 = m0.y0 + dy; }
    if (g.key === 'p1' || g.key === 'mid') { m.x1 = m0.x1 + dx; m.y1 = m0.y1 + dy; }
  } else if (m.type === 'radial') {
    if (g.key === 'c') { m.cx = m0.cx + dx; m.cy = m0.cy + dy; }
    else {
      const qx = p[0] - m0.cx, qy = p[1] - m0.cy;
      if (g.key[0] === 'u') { m.rx = Math.max(0.01, Math.hypot(qx, qy)); let a = Math.atan2(g.key === 'u+' ? qy : -qy, g.key === 'u+' ? qx : -qx) * 180 / Math.PI; if (a > 90) a -= 180; if (a < -90) a += 180; m.angle = +a.toFixed(1); const s = sliders.get('M.angle'); if (s) s.update(); }
      else { const t = (m0.angle || 0) * Math.PI / 180; m.ry = Math.max(0.01, Math.abs(-Math.sin(t) * qx + Math.cos(t) * qy)); }
    }
  }
  requestRender(true);
}
function drawLocalOverlay(ctx) {
  const m = activeMask(); if (!m) return; const dpr = dprNow();
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 3 * dpr;
  const handle = (h, filled, r = 8) => { ctx.beginPath(); ctx.arc(h.x, h.y, r * dpr, 0, Math.PI * 2); ctx.fillStyle = filled ? '#fff' : 'rgba(0,0,0,.35)'; ctx.fill(); ctx.lineWidth = 2 * dpr; ctx.strokeStyle = '#fff'; ctx.stroke(); };
  ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.5 * dpr;
  if (m.type === 'linear') {
    const [a, b, mid] = maskHandles(m); let dx = b.x - a.x, dy = b.y - a.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; const L = 6000;
    const line = (p, dash) => { ctx.setLineDash(dash ? [6 * dpr, 6 * dpr] : []); ctx.beginPath(); ctx.moveTo(p.x - dy * L, p.y + dx * L); ctx.lineTo(p.x + dy * L, p.y - dx * L); ctx.stroke(); };
    line(a, false); line(b, false); line(mid, true); ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    handle(a, true); handle(b, false); handle(mid, true, 5);
  } else if (m.type === 'radial') {
    const t = (m.angle || 0) * Math.PI / 180, ux = Math.cos(t), uy = Math.sin(t);
    const ell = (k, dash) => { ctx.setLineDash(dash ? [6 * dpr, 6 * dpr] : []); ctx.beginPath(); for (let i = 0; i <= 96; i++) { const s = i / 96 * Math.PI * 2, du = Math.cos(s) * m.rx * k, dv = Math.sin(s) * m.ry * k; const q = isoToCanvas(m.cx + ux * du - uy * dv, m.cy + uy * du + ux * dv); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); } ctx.stroke(); };
    ell(1, false); const f = (m.feather ?? 50) / 100; if (f > 0.02) ell(1 - f, true); ctx.setLineDash([]);
    const hs = maskHandles(m); handle(hs[0], true, 6); for (const h of hs.slice(1)) handle(h, false, 7);
  } else if (isRaster(m.type) && state.cursor) {
    const [ix, iy] = canvasToIso(state.cursor[0], state.cursor[1]); const r = brushRadiusIso(state.tool.size);
    const a = isoToCanvas(ix, iy), b = isoToCanvas(ix + r, iy); const rr = Math.hypot(b[0] - a[0], b[1] - a[1]);
    ctx.beginPath(); ctx.arc(a[0], a[1], rr, 0, Math.PI * 2); ctx.strokeStyle = state.tool.erase ? 'rgba(255,120,120,.95)' : 'rgba(255,255,255,.95)'; ctx.stroke();
    const fi = rr * (1 - state.tool.feather / 100); if (fi > 2) { ctx.setLineDash([4 * dpr, 4 * dpr]); ctx.beginPath(); ctx.arc(a[0], a[1], fi, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
  }
  ctx.restore();
}

// ---------- brush masks (rasterised on 2D canvases, one texture channel per mask) ----------
const BR = { imId: null, W: 0, H: 0, S: 0, cv: [], ctx: [], sig: ['', '', '', ''], buf: null, sprites: new Map(), dirtyAll: false };
function brushRadiusIso(size) { return 0.004 + Math.pow(size / 100, 1.6) * 0.2; }
function strokesSig(m) { let n = 0; for (const s of m.strokes) n += s.p.length; const b = m.base; return m.id + ':' + m.strokes.length + ':' + n + (b ? ':' + b.kind + ':' + (b.ev || 0) + (b.ai ? ':ai' + b.ai.z.length : '') : ''); }
function dabSprite(feather) {
  const k = Math.round(feather); let c = BR.sprites.get(k); if (c) return c;
  c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const inner = 64 * (1 - k / 100) * 0.97; const gr = g.createRadialGradient(64, 64, inner, 64, 64, 64);
  for (let i = 0; i <= 8; i++) { const t = i / 8; gr.addColorStop(t, `rgba(255,255,255,${(0.5 + 0.5 * Math.cos(t * Math.PI)).toFixed(3)})`); }
  g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 64, 0, Math.PI * 2); g.fill(); BR.sprites.set(k, c); return c;
}
// paint one stroke segment (iso coords) onto ctx; returns the dirty rect in canvas px
function paintSegment(ctx, st, x0, y0, x1, y1, first) {
  const S = BR.S, r = Math.max(0.75, st.r * S), spr = dabSprite(st.f);
  ctx.globalCompositeOperation = st.e ? 'destination-out' : 'source-over'; ctx.globalAlpha = st.a ?? 1;
  const ax = x0 * S, ay = y0 * S, bx = x1 * S, by = y1 * S; const len = Math.hypot(bx - ax, by - ay);
  const n = first ? 0 : Math.max(1, Math.round(len / Math.max(0.5, r * 0.18)));
  if (first) ctx.drawImage(spr, ax - r, ay - r, 2 * r, 2 * r);
  for (let i = 1; i <= n; i++) { const t = i / n; ctx.drawImage(spr, ax + (bx - ax) * t - r, ay + (by - ay) * t - r, 2 * r, 2 * r); }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  return [Math.min(ax, bx) - r - 2, Math.min(ay, by) - r - 2, Math.abs(bx - ax) + 2 * r + 4, Math.abs(by - ay) + 2 * r + 4];
}
function copyChannel(ch, x, y, w, h) {
  x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y)); w = Math.min(BR.W - x, Math.ceil(w)); h = Math.min(BR.H - y, Math.ceil(h)); if (w <= 0 || h <= 0) return null;
  const d = BR.ctx[ch].getImageData(x, y, w, h).data, buf = BR.buf, W = BR.W;
  for (let j = 0; j < h; j++) { let s = j * w * 4 + 3, o = ((y + j) * W + x) * 4 + ch; for (let i = 0; i < w; i++, s += 4, o += 4) buf[o] = d[s]; }
  return [x, y, w, h];
}
function rasterMask(ch, m, im, src) {
  const ctx = BR.ctx[ch]; ctx.clearRect(0, 0, BR.W, BR.H);
  if (m && m.type !== 'brush' && im) { // smart mask base alpha, then the user's add/erase strokes on top
    const a = smartAlpha(im, m, BR.W, BR.H, src);
    if (a) { const img = new ImageData(BR.W, BR.H); for (let i = 0; i < a.length; i++) { const o = i * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = 255; img.data[o + 3] = Math.round(a[i] * 255); } ctx.putImageData(img, 0, 0); }
  }
  if (m) for (const st of m.strokes) { const p = st.p; if (p.length < 2) continue; paintSegment(ctx, st, p[0], p[1], p[0], p[1], true); for (let i = 2; i + 1 < p.length; i += 2) paintSegment(ctx, st, p[i - 2], p[i - 1], p[i], p[i + 1], false); }
  copyChannel(ch, 0, 0, BR.W, BR.H);
}
// make the GPU brush texture match im's brush masks (cheap when nothing changed)
function syncBrush(im, src) {
  if (!im || !im.fullW) return; const ms = (im.params.masks || []).filter(m => isRaster(m.type)); if (!ms.length) return;
  const S = LOW_MEM ? 1024 : 1536, Lm = Math.max(im.fullW, im.fullH);
  const W = Math.max(8, Math.round(S * im.fullW / Lm)), H = Math.max(8, Math.round(S * im.fullH / Lm));
  if (BR.imId !== im.id || BR.W !== W || BR.H !== H) {
    BR.imId = im.id; BR.W = W; BR.H = H; BR.S = S; BR.buf = new Uint8Array(W * H * 4); BR.sig = ['', '', '', ''];
    for (let c = 0; c < 4; c++) { const cv = BR.cv[c] || (BR.cv[c] = document.createElement('canvas')); cv.width = W; cv.height = H; BR.ctx[c] = cv.getContext('2d', { willReadFrequently: true }); }
    renderer.setBrushSize(W, H); BR.dirtyAll = true;
  }
  let dirty = BR.dirtyAll; BR.dirtyAll = false;
  for (let c = 0; c < 4; c++) { const m = ms.find(x => x.ch === c); const sig = m ? strokesSig(m) : ''; if (sig !== BR.sig[c]) { rasterMask(c, m, im, src); BR.sig[c] = sig; dirty = true; } }
  if (dirty) renderer.updateBrush(BR.buf, 0, 0, W, H);
}
const r5 = v => Math.round(v * 1e5) / 1e5;
function strokeStart(x, y) {
  const im = CUR(), m = activeMask(); if (!m) return; syncBrush(im);
  const [ix, iy] = canvasToIso(x, y);
  const st = { r: r5(brushRadiusIso(state.tool.size)), f: state.tool.feather, a: state.tool.flow / 100, e: state.tool.erase ? 1 : 0, p: [r5(ix), r5(iy)] };
  m.strokes.push(st); const bb = paintSegment(BR.ctx[m.ch], st, ix, iy, ix, iy, true); flushBrush(m, bb);
}
function strokeMove(x, y) {
  const m = activeMask(); if (!m || !m.strokes.length) return; const st = m.strokes[m.strokes.length - 1], p = st.p;
  const [ix, iy] = canvasToIso(x, y); const lx = p[p.length - 2], ly = p[p.length - 1];
  if (Math.hypot(ix - lx, iy - ly) < st.r * 0.15) return;
  p.push(r5(ix), r5(iy)); const bb = paintSegment(BR.ctx[m.ch], st, lx, ly, ix, iy, false); flushBrush(m, bb);
}
function flushBrush(m, bb) { const r = copyChannel(m.ch, ...bb); if (r) renderer.updateBrush(BR.buf, ...r); BR.sig[m.ch] = strokesSig(m); requestRender(true); }
function cancelShortStroke() { const m = activeMask(); if (m && isRaster(m.type) && m.strokes.length && m.strokes[m.strokes.length - 1].p.length <= 8) { m.strokes.pop(); requestRender(true); } }

// ---------- view interaction (pan / zoom / crop / masks) ----------
const ptrs = new Map(); let gesture = null;
const dprNow = () => Math.min(devicePixelRatio || 1, 2);
function canvasPt(e) { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) * dprNow(), (e.clientY - r.top) * dprNow()]; }
function cropHit(sx, sy) {
  const im = CUR(); const G = currentGeometry(); const c = im.params.geo.crop;
  const [x0, y0] = frameToScreen(c.x * G.Wr, c.y * G.Hr), [x1, y1] = frameToScreen((c.x + c.w) * G.Wr, (c.y + c.h) * G.Hr);
  const t = 22 * dprNow(); const nx = Math.abs(sx - x0) < t, px = Math.abs(sx - x1) < t, ny = Math.abs(sy - y0) < t, py = Math.abs(sy - y1) < t;
  const inX = sx > x0 - t && sx < x1 + t, inY = sy > y0 - t && sy < y1 + t;
  if (!inX || !inY) return null;
  return { l: nx, r: px, t: ny, b: py, move: !nx && !px && !ny && !py && sx > x0 && sx < x1 && sy > y0 && sy < y1 };
}
view.style.touchAction = 'none';
// spot tool: tap adds a spot (auto source), drag a circle to move it, drag the dashed circle to change the source
view.addEventListener('pointerdown', e => {
  if (state.tab !== 'heal' || !CUR() || !CUR().fullW) return;
  if (healUI.tap && healUI.tap.id !== e.pointerId) { healUI.tap = null; return; } // second finger: pinch, not a tap
  if (e.button !== 0) return; const [x, y] = canvasPt(e); const hit = healHit(x, y);
  if (hit) { e.preventDefault(); e.stopImmediatePropagation(); healUI.sel = hit.i; healUI.drag = Object.assign({ id: e.pointerId, moved: false }, hit); (() => { try { view.setPointerCapture(e.pointerId); } catch { } })(); refreshHealUI(); drawOverlay(); return; }
  healUI.tap = { x, y, id: e.pointerId, t: Date.now() };
}, true);
view.addEventListener('pointermove', e => {
  if (healUI.drag && e.pointerId === healUI.drag.id) {
    e.stopImmediatePropagation(); const [x, y] = canvasPt(e); const iso = canvasToIso(x, y); const s = CUR().params.spots[healUI.drag.i]; if (!s) return;
    if (healUI.drag.part === 'dst') { s.x = iso[0]; s.y = iso[1]; } else { s.ox = iso[0] - s.x; s.oy = iso[1] - s.y; }
    healUI.drag.moved = true; drawOverlay(); clearTimeout(healUI.dt); healUI.dt = setTimeout(() => refreshSpotSource(CUR()), 120); return;
  }
  if (healUI.tap && e.pointerId === healUI.tap.id) { const [x, y] = canvasPt(e); if (Math.hypot(x - healUI.tap.x, y - healUI.tap.y) > 10 * dprNow()) healUI.tap = null; }
}, true);
view.addEventListener('pointerup', e => {
  if (healUI.drag && e.pointerId === healUI.drag.id) { e.stopImmediatePropagation(); const moved = healUI.drag.moved; healUI.drag = null; if (moved) { refreshSpotSource(CUR()); commit(); } return; }
  const t = healUI.tap; healUI.tap = null;
  if (state.tab === 'heal' && t && e.pointerId === t.id && Date.now() - t.t < 450) {
    const im = CUR(); const [x, y] = canvasPt(e); const iso = canvasToIso(x, y), Lm = Math.max(im.fullW, im.fullH);
    if (iso[0] < 0 || iso[1] < 0 || iso[0] > im.fullW / Lm || iso[1] > im.fullH / Lm) return;
    addSpotAt(iso[0], iso[1]);
  }
}, true);
view.addEventListener('pointerdown', e => { if ((state.pickPC || state.pickCR) && CUR() && e.button === 0) { e.preventDefault(); e.stopImmediatePropagation(); pickColorAt(e); } }, true);
view.addEventListener('pointerdown', e => { if (state.pickWB && CUR() && e.button === 0) { e.preventDefault(); e.stopImmediatePropagation(); pickWBAt(e); } }, true);
view.addEventListener('pointerdown', e => {
  if (!CUR()) return; (() => { try { view.setPointerCapture(e.pointerId); } catch { } })(); const [x, y] = canvasPt(e); ptrs.set(e.pointerId, { x, y });
  if (ptrs.size === 1 && state.tab === 'local' && activeMask() && !spaceDown && e.button === 0 && CUR().fullW) {
    const m = activeMask();
    if (isRaster(m.type)) { gesture = { type: 'paint', lastTap: 0 }; state.cursor = [x, y]; strokeStart(x, y); return; }
    const hit = maskHit(x, y); if (hit) { gesture = { type: 'mask', key: hit, m0: clone(m), start: canvasToIso(x, y), lastTap: 0 }; return; }
  }
  if (ptrs.size === 1) {
    const now = Date.now();
    if (gesture && gesture.lastTap && now - gesture.lastTap < 300 && !state.cropMode && state.tab !== 'heal') { // double tap: toggle 100% / fit
      if (state.zoom === 1) { const im = CUR(); const G = currentGeometry(); const fit = Math.min(view.width / G.outW, view.height / G.outH); state.zoom = (im.previewScale || 1) / fit; const cx = view.width / 2, cy = view.height / 2; const k = state.zoom; state.panX = (state.panX - (x - cx)) * k + (x - cx); state.panY = (state.panY - (y - cy)) * k + (y - cy); } else fitView();
      clampPan(); updateZoomLabel(); requestDraw(); gesture = { lastTap: 0 }; return;
    }
    gesture = { type: state.cropMode ? 'crop' : 'pan', x, y, panX: state.panX, panY: state.panY, lastTap: now, hit: state.cropMode ? cropHit(x, y) : null, crop: state.cropMode ? clone(CUR().params.geo.crop) : null, moved: false };
  } else if (ptrs.size === 2) {
    if (gesture && gesture.type === 'paint') { cancelShortStroke(); state.cursor = null; }
    if (gesture && gesture.type === 'mask') { Object.assign(activeMask() || {}, gesture.m0); requestRender(false); }
    const [a, b] = [...ptrs.values()]; gesture = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), z0: state.zoom, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, panX: state.panX, panY: state.panY, lastTap: 0 };
  }
});
view.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse' && state.tab === 'local' && activeMask() && isRaster(activeMask().type)) { state.cursor = canvasPt(e); drawOverlay(); } return; }
  if (!gesture) return; const [x, y] = canvasPt(e); ptrs.set(e.pointerId, { x, y });
  if (gesture.type === 'paint' && ptrs.size === 1) { state.cursor = [x, y]; strokeMove(x, y); return; }
  if (gesture.type === 'mask' && ptrs.size === 1) { maskDrag(gesture, x, y); return; }
  if (gesture.type === 'pan') { if (state.zoom > 1 || state.compare === 2) { if (state.compare === 2 && Math.abs(x - state.split * view.width) < 30 * dprNow() && !gesture.splitDrag && !gesture.moved) gesture.splitDrag = true; if (gesture.splitDrag) { state.split = clamp(x / view.width, 0.02, 0.98); requestDraw(); return; } state.panX = gesture.panX + (x - gesture.x); state.panY = gesture.panY + (y - gesture.y); clampPan(); requestDraw(); } gesture.moved = true; }
  else if (gesture.type === 'pinch' && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); const k = clamp(gesture.z0 * d / gesture.d0, 1, 16) / gesture.z0;
    const cx = view.width / 2, cy = view.height / 2; const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    state.zoom = gesture.z0 * k; state.panX = (gesture.panX - (gesture.cx - cx)) * k + (mx - cx); state.panY = (gesture.panY - (gesture.cy - cy)) * k + (my - cy); clampPan(); updateZoomLabel(); requestDraw();
  }
  else if (gesture.type === 'crop' && gesture.hit) {
    const im = CUR(), G = currentGeometry(), h = gesture.hit, c0 = gesture.crop; const [fx, fy] = screenToFrame(x, y), [fx0, fy0] = screenToFrame(gesture.x, gesture.y);
    const dx = (fx - fx0) / G.Wr, dy = (fy - fy0) / G.Hr; let c = { ...c0 }; const minW = 0.05, minH = 0.05;
    if (h.move) { c.x = clamp(c0.x + dx, 0, 1 - c0.w); c.y = clamp(c0.y + dy, 0, 1 - c0.h); }
    else {
      let x0 = c0.x, y0 = c0.y, x1 = c0.x + c0.w, y1 = c0.y + c0.h;
      if (h.l) x0 = clamp(x0 + dx, 0, x1 - minW); if (h.r) x1 = clamp(x1 + dx, x0 + minW, 1); if (h.t) y0 = clamp(y0 + dy, 0, y1 - minH); if (h.b) y1 = clamp(y1 + dy, y0 + minH, 1);
      const a = aspectValue(im.params.geo, G.Wr, G.Hr);
      if (a) { // keep aspect: adjust the dimension not being dragged (or height when a corner)
        let w = x1 - x0, hh = y1 - y0; const px = G.Wr, py = G.Hr;
        if ((h.l || h.r) && !(h.t || h.b)) { hh = w * px / a / py; const cy = (y0 + y1) / 2; y0 = cy - hh / 2; y1 = cy + hh / 2; }
        else if ((h.t || h.b) && !(h.l || h.r)) { w = hh * py * a / px; const cx = (x0 + x1) / 2; x0 = cx - w / 2; x1 = cx + w / 2; }
        else { hh = w * px / a / py; if (h.t) y0 = y1 - hh; else y1 = y0 + hh; }
        if (x0 < 0 || x1 > 1 || y0 < 0 || y1 > 1) return;
      }
      c = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    im.params.geo.crop = c; gesture.moved = true; drawOverlay();
  }
});
const ptrUp = e => { if (!ptrs.has(e.pointerId)) return; ptrs.delete(e.pointerId); if (gesture && gesture.type === 'crop' && gesture.moved) commit();
  if (gesture && (gesture.type === 'paint' || gesture.type === 'mask')) { commit(); if (e.pointerType !== 'mouse') state.cursor = null; requestRender(false); } if (ptrs.size === 0 && gesture && gesture.type !== 'pan') gesture = { lastTap: 0 }; if (ptrs.size === 0 && gesture && gesture.type === 'pan') gesture = { lastTap: gesture.lastTap }; };
view.addEventListener('pointerup', ptrUp); view.addEventListener('pointercancel', ptrUp);
view.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && state.cursor && !ptrs.size) { state.cursor = null; drawOverlay(); } });
let spaceDown = false;
addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });
view.addEventListener('wheel', e => {
  if (!CUR() || state.cropMode) return; e.preventDefault(); const [x, y] = canvasPt(e); const k = Math.exp(-e.deltaY * 0.0015); const nz = clamp(state.zoom * k, 1, 16); const kk = nz / state.zoom;
  const cx = view.width / 2, cy = view.height / 2; state.panX = (state.panX - (x - cx)) * kk + (x - cx); state.panY = (state.panY - (y - cy)) * kk + (y - cy); state.zoom = nz; clampPan(); updateZoomLabel(); if (state.cursor) state.cursor = [x, y]; requestDraw();
}, { passive: false });
function clampPan() { const G = currentGeometry(); const fit = Math.min(view.width / G.outW, view.height / G.outH) * state.zoom; const hw = Math.max(0, (G.outW * fit - view.width) / 2), hh = Math.max(0, (G.outH * fit - view.height) / 2); state.panX = clamp(state.panX, -hw, hw); state.panY = clamp(state.panY, -hh, hh); }

// ---------- compare ----------
const cmpBtn = $('#btnCompare');
function ensureBefore() { if (!renderer.resultBefore && renderer.src) renderer.renderResult(DEFAULT_U, geometry(CUR().params.geo, CUR().fullW, CUR().fullH, state.cropMode), previewQ(), 'resultBefore'); }
cmpBtn.addEventListener('pointerdown', e => { e.preventDefault(); if (!CUR()) return; cmpBtn.setPointerCapture(e.pointerId); ensureBefore(); if (state.compare !== 2) { state.compare = 1; draw(); } });
const cmpUp = () => { if (state.compare === 1) { state.compare = 0; draw(); } };
cmpBtn.addEventListener('pointerup', cmpUp); cmpBtn.addEventListener('pointercancel', cmpUp);
cmpBtn.addEventListener('dblclick', () => { if (!CUR()) return; ensureBefore(); state.compare = state.compare === 2 ? 0 : 2; cmpBtn.classList.toggle('on', state.compare === 2); draw(); toast(state.compare === 2 ? '分割檢視：左原圖 / 右編輯。拖曳分隔線可移動。' : '離開分割檢視'); });

// ---------- files ----------
if (IS_IOS || IS_TOUCH) $('#fileInput').removeAttribute('accept');
if (IS_IOS) $('#iosHint').style.display = '';
$('#btnOpen').onclick = $('#btnOpen2').onclick = () => $('#fileInput').click();
$('#fileInput').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
const vw = $('#viewwrap');
vw.addEventListener('dragover', e => { e.preventDefault(); }); vw.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });
const RAW_EXT = /\.(arw|srf|sr2|nef|nrw|raf|dng|cr2|cr3|crw|orf|rw2|pef|srw|x3f|3fr|fff|iiq|rwl|raw|mrw|erf|kdc|dcr|mos|mef)$/i;
async function addFiles(files, opts = {}) {
  const jsons = files.filter(f => /\.json$/i.test(f.name)); const raws = []; let skipped = 0;
  for (const f of files) {
    if (/\.json$/i.test(f.name)) continue;
    f._isImage = await isBrowserImage(f, RAW_EXT);
    if (f._isImage || RAW_EXT.test(f.name)) raws.push(f);
    else if (/^(video|audio|text)\//.test(f.type || '') || /\.(mov|mp4|m4v|avi|pdf|zip|txt|aae|xmp|nksc)$/i.test(f.name)) skipped++;
    else raws.push(f); // unknown extension: let LibRaw try
  }
  if (skipped) toast(`已略過 ${skipped} 個不支援的檔案（影片、文件等）`);
  if (!raws.length && !jsons.length) { if (!skipped) toast('沒有可開啟的照片'); return; }
  const sidecars = new Map(); for (const j of jsons) { try { sidecars.set(j.name.replace(/\.json$/i, '').toLowerCase(), JSON.parse(await j.text())); } catch { } }
  // a lone json: apply to current image
  if (!raws.length && jsons.length && CUR()) { const j = [...sidecars.values()][0]; applyLoadedSettings(j); return; }
  let firstNew = -1;
  for (const f of raws) {
    const dup = images.find(i => i.key === imgKey(f));
    if (dup) { // already here (kept in the App since last time): opened from a folder now, it writes its .json there again, from the edits it has
      if (f._dir && !dup.file._dir) { dup.file._dir = f._dir; if (dup.edited) writeSidecar(dup); }
      continue;
    }
    if (!f._preview) for (let i = images.length - 1; i >= 0; i--) if (images[i].file._preview && libPre(images[i].file._preview) === libPre(imgKey(f))) { // the original is back: its stand-in goes
      LIB.remove(images[i].file._preview); images.splice(i, 1); if (cur > i) cur--; if (firstNew > i) firstNew--;
    }
    const base = f.name.replace(/\.[^.]+$/, '').toLowerCase();
    const side = sidecars.get(base) || sidecars.get(f.name.toLowerCase());
    const saved = loadEdits(imgKey(f));
    const params = side ? mergeParams(side.params || side) : (saved || clone(defaultsFor(f)));
    const im = { id: Math.random().toString(36).slice(2), file: f, name: f.name, key: imgKey(f), params, hist: [JSON.stringify(params)], hi: 0, edited: !!(side || saved), meta: null, thumbUrl: f._thumb || null, fullW: 0, fullH: 0, look: loadLook(imgKey(f)) };
    images.push(im); if (firstNew < 0) firstNew = images.length - 1;
    if (!im.thumbUrl) makeThumb(im);
    LIB.gone.delete(im.key); LIB.keep(im);
  }
  $('#drop').style.display = 'none'; app.classList.remove('empty'); $('#filmstrip').classList.toggle('hidden', images.length < 2);
  updateFilmstrip();
  const want = opts.select ? images.findIndex(i => i.key === opts.select) : -1;
  if (firstNew >= 0 && !(opts.restore && CUR())) selectImage(want >= 0 ? want : firstNew); // the photos coming back at start never pull the view off one opened meanwhile
}
// At start: the photos kept in the App come back, the one looked at last in front. A photo whose original is gone (cleared, or
// the backup came from another device) comes back as its small preview, until the original is opened again.
async function restoreLibrary() {
  if (!LIB.db || !LIB.on || !LIB.m.size) return;
  const metas = [...LIB.m].map(([k, v]) => Object.assign({ k }, v)).sort((a, b) => a.t - b.t), files = [];
  const have = new Set(metas.filter(v => v.hasFile).map(v => libPre(v.k)));
  for (const v of metas) {
    try {
      if (v.hasFile) {
        const b = await LIB.get('file', v.k);
        if (b) { const f = new File([b], v.name, { type: v.type || '', lastModified: v.lastModified }); f._lib = true; f._thumb = v.thumb; files.push(f); continue; }
        v.hasFile = false; have.delete(libPre(v.k)); const m = LIB.m.get(v.k); m.hasFile = false; LIB.tx(['meta'], 'readwrite', st => st.put(m, v.k)).catch(() => { });
      }
      if (have.has(libPre(v.k))) { LIB.remove(v.k); continue; }
      const b = v.hasPrev && await LIB.get('prev', v.k); if (!b) { LIB.remove(v.k); continue; }
      const f = new File([b], v.name.replace(/\.[^.]+$/, '') + '（預覽）.jpg', { type: 'image/jpeg', lastModified: v.lastModified || 0 }); f._preview = v.k; f._thumb = v.thumb; files.push(f);
    } catch (e) { console.warn('library', v.name, e); }
  }
  libInfo(); if (!files.length) return;
  let last = null; try { last = localStorage.getItem('rawedit:last'); } catch { }
  await addFiles(files, { select: last, restore: true });
}
// A small JPEG of the photo as it is edited now, a moment after the last change: 1600 px, from the preview render
function schedulePrev(im) { if (!LIB.db || !LIB.on || im.file._preview) return; clearTimeout(im._prevT); im._prevT = setTimeout(() => makePrev(im), 2500); }
async function makePrev(im) {
  if (CUR() !== im || !renderer.src || glDown() || state.busy || !state.previewData || state.previewData.imId !== im.id) return;
  const snap = JSON.stringify(im.params); if (im._prevSnap === snap) return;
  // an AI job or a look fit may have a trial curve or colour table set while it waits: render with this photo's own, then put theirs back
  const curve0 = renderer.curveLut, cam0 = renderer.camLut ? renderer.camLut.data : null;
  let r; try {
    const G = geometry(im.params.geo, im.fullW, im.fullH), U = uniformsFromParams(im.params, im, {}); U.showMask = -1; U.clipWarn = 0;
    renderer.setCurveLUT(curveLUTFor(im.params)); renderer.setCamLUT(activeLut(im), CAM_LUT_N);
    r = renderer.readSmall(U, G, 1600, 'keep');
  } catch (e) { console.warn('preview', e); return; } finally { if (curve0) renderer.setCurveLUT(curve0); renderer.setCamLUT(cam0, CAM_LUT_N); renderer._del(renderer.keep); renderer.keep = null; } // the render target is not held on to (phone GPU memory)
  const cv = rgbaCanvas(r), blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.82)); if (!blob) return;
  const t = document.createElement('canvas'); t.width = 240; t.height = Math.max(1, Math.round(240 * cv.height / cv.width)); t.getContext('2d').drawImage(cv, 0, 0, t.width, t.height);
  if (LIB.gone.has(im.key)) return; im._prevSnap = snap; const f = im.file;
  await LIB.putPrev(im.key, blob, t.toDataURL('image/jpeg', 0.7), { name: f.name, size: f.size, lastModified: f.lastModified, type: f.type }); libInfo();
}
// The current photo leaves the App: its original and preview are deleted here (the file it was opened from is untouched)
async function forgetCurrent() {
  const im = CUR(); if (!im) return;
  if (!confirm(`把「${im.name}」從 App 移除？\n只會刪掉留在 App 裡的這一份和預覽小圖；你原本的檔案和這張的調整設定都不會動。`)) return;
  clearTimeout(im._prevT); await LIB.remove(im.file._preview || im.key);
  if (images.length <= 1) { location.reload(); return; }
  const i = cur; images.splice(i, 1); cur = -1; $('#modalMenu').classList.remove('on'); libInfo(); selectImage(Math.min(i, images.length - 1));
}
// metadata of a decode result: lens corrections (embedded in the file, else lensfun) and the settings the camera wrote
// The RAW data could not be decoded and the camera JPEG in the file is shown instead: nothing of the RAW pipeline applies
function tookFallback(im) {
  if (im._fb) return; im._fb = true; im.look = null; im.lookSrc = null; im.lookFitted = false; im.camSettings = null; im.camLut = null; im.lensJ = undefined; im.focus = null;
  if (!im.edited && im.hist.length === 1) { im.params = clone(IMG_DEFAULTS); im.hist = [JSON.stringify(im.params)]; im.hi = 0; }
}
function retryRaw(im) {
  const f = im.file; delete f._emb; delete f._embWhy; f._isImage = false; im._fb = false; im.meta = null; im.lensMD = undefined;
  if (!im.edited && im.hist.length === 1) { im.params = clone(DEFAULTS); im.hist = [JSON.stringify(im.params)]; im.hi = 0; im.look = loadLook(im.key); }
  const i = images.indexOf(im); if (i >= 0) selectImage(i);
}
async function takeDecodeMeta(im, r) {
  if (r.fallback) tookFallback(im);
  im.meta = r.meta; if (im.file._isImage) { im.lensMD = null; return; }
  im.focus = r.focus || null;
  noteCameraSettings(im, r.camSettings);
  im.lensMD = r.lensMD || await lensfunFor(r.meta) || null;
}
// thumbnails are extracted one at a time so opening many files does not spawn many workers at once
const thumbQueue = []; let thumbBusy = false;
function makeThumb(im) { thumbQueue.push(im); pumpThumbs(); }
async function pumpThumbs() {
  if (thumbBusy) return; thumbBusy = true;
  while (thumbQueue.length) { const im = thumbQueue.shift(); if (im.thumbUrl) continue; await makeThumbNow(im); }
  thumbBusy = false;
}
async function makeThumbNow(im) {
  try {
    const r = await decodeFile(im.file, { wantThumb: true, thumbOnly: true });
    await takeDecodeMeta(im, r);
    if (r.thumbURL) { im.thumbUrl = r.thumbURL; if (!im.thumbBlobUrl || r.fallback) im.thumbBlobUrl = URL.createObjectURL(im.file._emb ? im.file._emb.blob : im.file); }
    else if (r.thumb) { const blob = new Blob([r.thumb], { type: 'image/jpeg' }); im.thumbBlobUrl = URL.createObjectURL(blob); try { const bm = await createImageBitmap(blob, { resizeWidth: 240, resizeQuality: 'medium' }); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; c.getContext('2d').drawImage(bm, 0, 0); im.thumbUrl = c.toDataURL('image/jpeg', 0.7); bm.close(); } catch { im.thumbUrl = im.thumbBlobUrl; } }
    updateFilmstrip(); if (CUR() === im) showInfo();
  } catch (e) { console.warn('thumb', e); }
}
let loadSeq = 0;
async function selectImage(i) {
  if (i < 0 || i >= images.length) return; if (cur !== i) state.maskSel = -1; cur = i; const im = CUR(); const seq = ++loadSeq;
  $('#fname').textContent = im.name; $('#finfo').textContent = '';
  updateFilmstrip(); refreshAll(); updateUndoButtons(); showInfo(); $('#btnExport').disabled = true;
  // show embedded preview while decoding
  const ti = $('#thumbimg'); if (im.thumbBlobUrl) { ti.src = im.thumbBlobUrl; ti.style.display = 'block'; } else ti.style.display = 'none';
  renderer.resultBefore = null; state.compare = 0; cmpBtn.classList.remove('on');
  status('載入 ' + im.name + '…');
  try {
    const r = await decodeFile(im.file, { half: true, wantThumb: !im.thumbBlobUrl }, p => { if (seq === loadSeq) status(p); });
    if (seq !== loadSeq) return; // user moved on
    const sc = r.scale || 2;
    await takeDecodeMeta(im, r); if (seq !== loadSeq) return;
    im.previewW = r.width; im.previewH = r.height; im.previewScale = sc; im.fullW = r.width * sc; im.fullH = r.height * sc;
    if (im.meta && im.meta.width) { const mw = (im.meta.flip & 4) ? im.meta.height : im.meta.width, mh = (im.meta.flip & 4) ? im.meta.width : im.meta.height; if (Math.abs(mw - im.fullW) <= 2 && Math.abs(mh - im.fullH) <= 2) { im.fullW = mw; im.fullH = mh; } }
    state.previewData = { data: r.data, w: r.width, h: r.height, scale: sc, imId: im.id };
    // the context may have been lost while the file picker or the decode held the page up: wait for it, and retry once if the upload hits the loss
    if (!(await glReady())) throw new Error('GL_LOST'); if (seq !== loadSeq) return;
    try { renderer.setSource(r.data, r.width, r.height, sc, im.fullW, im.fullH); }
    catch (e) {
      await new Promise(res => setTimeout(res, 150)); if (!glDown()) throw e;
      if (!(await glReady())) throw new Error('GL_LOST'); if (seq !== loadSeq) return;
      renderer.setSource(r.data, r.width, r.height, sc, im.fullW, im.fullH);
    }
    healUI.sig = null; healUI.sel = -1; refreshSpotSource(im, true);
    if (r.thumbURL && !im.thumbUrl) { im.thumbUrl = r.thumbURL; updateFilmstrip(); }
    if (r.thumb && !im.thumbBlobUrl) { im.thumbBlobUrl = URL.createObjectURL(new Blob([r.thumb], { type: 'image/jpeg' })); im.thumbUrl = im.thumbBlobUrl; updateFilmstrip(); }
    // no distortion data for this lens: measure what the camera did to its JPEG (before the look fit, which then lines up better)
    if (im.params.lens.auto && im.params.lens.jpeg !== false && im.lensJ === undefined && wantsLensJ(im)) { status('比對相機 JPEG 的鏡頭校正…'); await ensureLensJ(im, null, () => seq !== loadSeq); if (seq !== loadSeq) return; }
    if (needsCamLook(im) && im.lookSrc === 'camera' && !im.lookFitted && im.thumbBlobUrl) { status('比對相機 JPEG 的亮度、白平衡與膚色…'); await fitCameraSettingsLook(im, null, () => seq !== loadSeq); if (seq !== loadSeq) return; }
    if (needsCamLook(im) && im.look) { applyCameraLook(im, im.look); refreshAll(); updateUndoButtons(); if (im.lookSrc === 'camera') camLookToast(im); } // camera settings, or fitted in an earlier session
    else if (needsCamLook(im)) {
      status('比對相機 JPEG 的色調…'); const vals = await fitCameraLook(im, null, () => seq !== loadSeq); if (seq !== loadSeq) return;
      if (vals) { takeLut(im, vals); applyCameraLook(im, vals); saveLook(im); im.lookInfo = fitCameraLook.last; refreshAll(); updateUndoButtons(); camLookToast(im); }
    }
    if (im.look && (im.look.camColor || 0) > 0 && !im.camLut && camLookOn && !im.file._isImage && im.thumbBlobUrl && !im.params.lutRef) {
      const v = await fitCameraLook(im, null, () => seq !== loadSeq, { lookVals: im.look }); if (seq !== loadSeq) return; takeLut(im, v);
    }
    if (im.params.lutRef) { await refLutReady(im.params.lutRef); if (seq !== loadSeq) return; }
    renderer.setCamLUT(activeLut(im), CAM_LUT_N);
    ti.style.display = 'none';
    curveEd.setCurves(im.params.curves); renderer.setCurveLUT(curveLUTFor(im.params));
    fitCanvas(); fitView(); refreshLensUI(); refreshLocalUI(); requestRender(false); showInfo(); $('#btnExport').disabled = false;
    schedulePresetThumbs(); schedulePrev(im); try { localStorage.setItem('rawedit:last', im.key); } catch { }
    if (im.file._preview && !selectImage.prevHint) { selectImage.prevHint = true; toast('這張的原檔不在這台裝置上，看到的是調整後的預覽小圖。開啟原檔就能繼續修。', 7000); }
    $('#finfo').textContent = exifLine(im); $('#finfo').title = $('#finfo').dataset.dims = `${im.fullW}×${im.fullH} · 預覽 ${r.width}×${r.height} · ${(r.timings.total / 1000).toFixed(1)}s`;
    status('');
    if (r.fallback && !im._fbTold) { im._fbTold = true; toast(`這個 RAW 解不開（${im.file._embWhy}），先顯示檔案裡的相機 JPEG：可以照常調整與匯出，但只有 8 位元，亮部和暗部救不回 RAW 那麼多。`, 12000, { action: { label: '再試一次', fn: () => retryRaw(im) } }); }
    if (im.file._isImage && IS_IOS && /\.jpe?g$/i.test(im.name) && !selectImage.iosHint) { selectImage.iosHint = true; toast('提示：從「照片圖庫」選的照片，iPhone 一律轉成 JPEG 給網頁，RAW 也會被轉。要修 RAW 請按＋選「選擇檔案」。', 8000); }
  } catch (e) { if (seq === loadSeq) { status(''); toast('無法開啟：' + friendlyError(e), 8000); ti.style.display = 'none'; } console.error(e); }
}
function updateFilmstrip() {
  const fs = $('#filmstrip'); fs.innerHTML = '';
  images.forEach((im, i) => { const d = el('div', { class: 'fs' + (i === cur ? ' cur' : '') + (im.edited ? ' edited' : ''), title: im.name, onclick: () => selectImage(i) }, el('span', {}, im.name)); if (im.thumbUrl) d.style.backgroundImage = `url(${im.thumbUrl})`; fs.append(d); });
  if (images.length >= 2 && !fs.classList.contains('userhidden')) fs.classList.remove('hidden');
  fitCanvas(); requestDraw();
}
$('#btnFilm').onclick = () => { const fs = $('#filmstrip'); fs.classList.toggle('hidden'); fs.classList.toggle('userhidden', fs.classList.contains('hidden')); };
function showInfo() {
  const im = CUR(); const box = $('#infobox'); if (!im) { box.textContent = '尚未開啟照片。'; return; } const m = im.meta || {};
  const sh = m.shutter ? (m.shutter >= 1 ? m.shutter.toFixed(1) + 's' : '1/' + Math.round(1 / m.shutter) + 's') : '';
  const dt = m.timestamp ? new Date(m.timestamp * 1000).toLocaleString() : '';
  box.innerHTML = `<b>${im.name}</b><br>${[m.make, m.model].filter(Boolean).join(' ')}<br>${m.lens || ''}<br>${[m.focal ? Math.round(m.focal) + 'mm' : '', m.aperture ? 'f/' + m.aperture.toFixed(1) : '', sh, m.iso ? 'ISO ' + Math.round(m.iso) : ''].filter(Boolean).join(' · ')}<br>${dt}<br>${im.fullW ? `尺寸 ${im.fullW}×${im.fullH}` : ''} ${m.kind === 'image' ? '· ' + m.format : m.filters === 9 ? '· X-Trans' : m.filters ? '· Bayer' : m.colors === 3 ? '· 線性 DNG' : ''}${im.file._emb ? '<br><b>RAW 解不開，顯示的是檔案裡的相機 JPEG</b>' : ''}<br><span style="font-size:11px">檔案大小 ${(im.file.size / 1048576).toFixed(1)} MB${m.colorMatrix === 'rawspeed' ? ' · 色彩矩陣：rawspeed（LibRaw 未收錄此機型）' : m.colorMatrix === 'none' ? ' · 沒有色彩矩陣' : ''}${im.camSettings ? ` · 相機設定：${im.camSettings.pc || ''}${im.camSettings.pcBase ? '（' + im.camSettings.pcBase + '）' : ''}` : ''}${im.lookInfo && im.lookSrc !== 'camera' ? ` · 相機色調比對 ${(im.lookInfo.ms / 1000).toFixed(1)} 秒${im.lookInfo.cut ? '（時間不足，提前結束）' : ''}${im.lookInfo.aligned ? '' : '（與 JPEG 對不齊，只比對整體）'}` : ''}</span>`;
}

// ---------- settings json / clipboard ----------
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); }
function settingsJSON(im) { return JSON.stringify({ app: 'RAW Editor', version: 1, file: im.name, params: stripAmount(im.params) }, null, 1); }
function applyLoadedSettings(j) { const im = CUR(); if (!im) return; im.params = mergeParams(j.params || j); im.presetId = null; refreshAll(); commit(); toast('已套用設定'); }
$('#btnMenu').onclick = () => { $('#modalMenu').classList.add('on'); };
$('#menuClose').onclick = () => $('#modalMenu').classList.remove('on');
for (const m of document.querySelectorAll('.modal')) m.addEventListener('click', e => { if (e.target === m) m.classList.remove('on'); });
$('#mSaveJson').onclick = () => { const im = CUR(); if (!im) return; saveFileOut(new Blob([settingsJSON(im)], { type: 'application/json' }), im.name.replace(/\.[^.]+$/, '') + '.json'); };
$('#mLoadJson').onclick = () => { const inp = el('input', { type: 'file', accept: '.json' }); inp.onchange = async () => { try { applyLoadedSettings(JSON.parse(await inp.files[0].text())); } catch (e) { toast('讀取失敗：' + e.message); } }; inp.click(); };
$('#mCopy').onclick = () => { const im = CUR(); if (!im) return; state.clipboard = stripAmount(im.params); toast('已複製設定'); };
$('#mPaste').onclick = () => openPasteDialog(false);
$('#mPasteAll').onclick = () => openPasteDialog(true);
$('#mReset').onclick = async () => {
  const im = CUR(); if (!im) return; $('#modalMenu').classList.remove('on');
  if (im.camSettings && !im.look) { im.look = lookFromCameraSettings(im.camSettings); im.lookSrc = 'camera'; im.lookFitted = false; }
  if (im.lookSrc === 'camera' && !im.lookFitted && camLookOn && state.previewData && state.previewData.imId === im.id) { status('比對相機 JPEG 的亮度、白平衡與膚色…'); await fitCameraSettingsLook(im, null); status(''); if (CUR() !== im) return; }
  if (!im.look && camLookOn && !im.file._isImage && im.thumbBlobUrl && state.previewData && state.previewData.imId === im.id) {
    status('比對相機 JPEG 的色調…'); const v = await fitCameraLook(Object.assign({}, im, { params: clone(defaultsFor(im)) }), null); status('');
    if (CUR() !== im) return; if (v) { takeLut(im, v); im.look = v; saveLook(im); im.lookInfo = fitCameraLook.last; }
  }
  im.params = startingParams(im); im.presetId = null; refreshAll(); fitView(); commit();
  toast(im.look && camLookOn ? (im.lookSrc === 'camera' ? '已重設為相機寫入的設定' : '已重設為相機 JPEG 的色調') : '已重設這張照片', 5000, { action: { label: '復原', fn: undo } });
};
// ---------- 「看正片光源」: a light table (nothing to do with editing) ----------
// One pure white rectangle, the rest of the screen black (a mini-LED or OLED panel then lights only that patch). Sizes are film
// formats in mm: an iPad shows 132 CSS px per inch (264 ppi at 2x), other screens are assumed at the CSS 96 and can be corrected with
// the scale slider. A web page cannot set the screen's brightness, so that stays with the user; the screen is kept awake while open.
// 「HDR 加亮」: the patch plays an HDR video of pure peak white (LT_HDR_WHITE: HEVC Main10, BT.2020 HLG, Y 940, 64 x 64, 20 minutes
// at 2 fps, made with ffmpeg / libx265). On an HDR screen (iPhone Pro OLED: 1000 nits for the page's white, 1600 peak) the system shows
// it above the page's white, also when the brightness slider is not at its top. Where it cannot play, the plain white stays.
const LT_HDR_WHITE = 'AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAenptb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoABJPgAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAB5pXRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAABJPgAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAEAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAST4AAAEAAAAEAAAAAeR1tZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAEAAASwAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAHjIbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAB4iHN0YmwAAAooc3RzZAAAAAAAAAABAAAKGGh2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAQABAAEgAAABIAAAAAAAAAAEUTGF2YzYzLjEuMTAyIGxpYngyNjUAAAAAAAAAAAAAAAAY//8AAAmUaHZjQwECIAAAAJAAAAAAAB7wAPz9+voAAA8EoAABABhAAQwB//8CIAAAAwCQAAADAAADAB6VmAmhAAEALUIBAQIgAAADAJAAAAMAAAMAHqAggQTZZWaSTK8BahIkEggAAAMACAAAAwAQQKIAAQAHRAHBcrQiQCcAAQkVTgEF////////////ECyi3gm1F0fbu1Wk/n/C/E54MjY1IChidWlsZCAyMTcpIC0gNC4zKzQ1LTExNmI4NzU6W1dpbmRvd3NdW0dDQyAxNi4yLjBdWzY0IGJpdF0gMTBiaXQgLSBILjI2NS9IRVZDIGNvZGVjIC0gQ29weXJpZ2h0IDIwMTMtMjAxOCAoYykgTXVsdGljb3Jld2FyZSwgSW5jIC0gaHR0cDovL3gyNjUub3JnIC0gb3B0aW9uczogY3B1aWQ9MTExMTAzOSBmcmFtZS10aHJlYWRzPTEgbnVtYS1wb29scz0xNiBuby13cHAgbm8tcG1vZGUgbm8tcG1lIG5vLXBzbnIgbm8tc3NpbSBsb2ctbGV2ZWw9MCBiaXRkZXB0aD0xMCBpbnB1dC1jc3A9MSBmcHM9Mi8xIGlucHV0LXJlcz02NHg2NCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MyBuby1hbGxvdy1ub24tY29uZm9ybWFuY2Ugbm8tcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1lb2Igbm8tZW9zIG5vLWhyZCBpbmZvIGhhc2g9MCB0ZW1wb3JhbC1sYXllcnM9MCBvcGVuLWdvcCBtaW4ta2V5aW50PTYwMCBrZXlpbnQ9NjAwIGdvcC1sb29rYWhlYWQ9MCBiZnJhbWVzPTQgYi1hZGFwdD0yIGItcHlyYW1pZCBiZnJhbWUtYmlhcz0wIHJjLWxvb2thaGVhZD0yMCBsb29rYWhlYWQtc2xpY2VzPTAgc2NlbmVjdXQ9NDAgbm8taGlzdC1zY2VuZWN1dCByYWRsPTAgbm8tc3BsaWNlIG5vLWludHJhLXJlZnJlc2ggY3R1PTY0IG1pbi1jdS1zaXplPTggbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIHNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0zIGxpbWl0LXJlZnM9MSBuby1saW1pdC1tb2RlcyBtZT0xIHN1Ym1lPTIgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSB3ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBzYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTMgc2VsZWN0aXZlLXNhbz00IGVhcmx5LXNraXAgcnNraXAgbm8tZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIGItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcmYgY3JmPTI4LjAgcWNvbXA9MC42MCBxcHN0ZXA9NCBzdGF0cy13cml0ZT0wIHN0YXRzLXJlYWQ9MCBpcHJhdGlvPTEuNDAgcGJyYXRpbz0xLjMwIGFxLW1vZGU9MiBhcS1zdHJlbmd0aD0xLjAwIGN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT05IHRyYW5zZmVyPTE4IGNvbG9ybWF0cml4PTkgY2hyb21hbG9jPTAgZGlzcGxheS13aW5kb3c9MCBjbGw9MCwwIG1pbi1sdW1hPTAgbWF4LWx1bWE9MTAyMyBsb2cyLW1heC1wb2MtbHNiPTggdnVpLXRpbWluZy1pbmZvIHZ1aS1ocmQtaW5mbyBzbGljZXM9MSBuby1vcHQtcXAtcHBzIG5vLW9wdC1yZWYtbGlzdC1sZW5ndGgtcHBzIG5vLW11bHRpLXBhc3Mtb3B0LXJwcyBzY2VuZWN1dC1iaWFzPTAuMDUgbm8tb3B0LWN1LWRlbHRhLXFwIG5vLWFxLW1vdGlvbiBuby1oZHIxMCBuby1oZHIxMC1vcHQgbm8tZGhkcjEwLW9wdCBuby1pZHItcmVjb3Zlcnktc2VpIGFuYWx5c2lzLXJldXNlLWxldmVsPTAgYW5hbHlzaXMtc2F2ZS1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLWxvYWQtcmV1c2UtbGV2ZWw9MCBzY2FsZS1mYWN0b3I9MCByZWZpbmUtaW50cmE9MCByZWZpbmUtaW50ZXI9MCByZWZpbmUtbXY9MSByZWZpbmUtY3R1LWRpc3RvcnRpb249MCBuby1saW1pdC1zYW8gY3R1LWluZm89MCBuby1sb3dwYXNzLWRjdCByZWZpbmUtYW5hbHlzaXMtdHlwZT0wIGNvcHktcGljPTEgbWF4LWF1c2l6ZS1mYWN0b3I9MS4wIG5vLWR5bmFtaWMtcmVmaW5lIG5vLXNpbmdsZS1zZWkgbm8taGV2Yy1hcSBuby1zdnQgbm8tZmllbGQgcXAtYWRhcHRhdGlvbi1yYW5nZT0xLjAwIHNjZW5lY3V0LWF3YXJlLXFwPTBjb25mb3JtYW5jZS13aW5kb3ctb2Zmc2V0cyByaWdodD0wIGJvdHRvbT0wIGRlY29kZXItbWF4LXJhdGU9MCBuby12YnYtbGl2ZS1tdWx0aS1wYXNzIG5vLW1jc3RmIG5vLXNicmMgbm8tZnJhbWUtcmOAAAAACmZpZWwBAAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAAD2AAAAAAAAABhzdHRzAAAAAAAAAAEAAAlgAAAgAAAAACBzdHNzAAAAAAAAAAQAAAABAAACVgAABK4AAAcGAAAJbHNkdHAAAAAAIBAQGBgYEBAYGBgQEBgYEBAYGBgQGBAQEBAYEBAYGBgQEBAYEBAYGBgQEBgYGBAYEBAYGBgQEBAYEBAQEBgQEBgYGBAYEBAYGBgQEBgYGBAQEBgQEBgYGBAYEBAQEBgQEBgYGBAQEBgQEBgYGBAQGBgYEBgQEBgYGBAQEBgQEBAQGBAQGBgYEBgQEBgYGBAQGBgYEBAQGBAQGBgYEBgQEBAQGBAQGBgYEBAQGBAQGBgYEBAYGBgQGBAQGBgYEBAQGBAQEBAYEBAYGBgQGBAQGBgYEBAYGBgQEBAYEBAYGBgQGBAQEBAYEBAYGBgQEBAYEBAYGBgQEBgYGBAYEBAYGBgQEBAYEBAQEBgQEBgYGBAYEBAYGBgQEBgYGBAQEBgQEBgYGBAYEBAQEBgQEBgYGBAQEBgQEBgYGBAQGBgYEBgQEBgYGBAQEBgQEBAQGBAQGBgYEBgQEBgYGBAQGBgYEBAQGBAQGBgYEBgQEBAQGBAQGBgYEBAQGBAQGBgYEBAYGBgQGBAQGBgYEBAQGBAQEBAYEBAYGBgQGBAQGBgYEBAYGBgQEBAYEBAYGBgQGBAQEBAYEBAYGBgQEBAYEBAYGBgQEBgYGBAYEBAYGBgQEBAYEBAQEBgQEBgYGBAYEBAYGBgQEBgYGBAQEBgQEBgYGBAYEBAQEBgQEBgYGBAQEBgQEBgYGBAQGBgYEBgQEBgYGBAQEBgQEBAQGBAQGBgYEBgQEBgYGBAQGBgYEBAQGBAQGBgYEBgQEBAQGBAQGBgYEBAQGBAQGBgYEBAYGBgQGBAQGBgYIBAYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAQGBgYIBAYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAQGBgYIBAYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBAQEBAYEBAQEBgQEBgYGBAQGBgYEBAYGBgQEBgYGBAYEBAQGBgYAAA+8GN0dHMAAAAAAAAH3AAAAAEAAEAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAKAAAAAAAQAAQAAAAAABAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAACgAAAAAAEAAEAAAAAAAQAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAGAAAAAAAQAAIAAAAAABAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAoAAAAAABAABAAAAAAAEAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAABgAAAAAAEAACAAAAAAAQAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAIAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAKAAAAAAAQAAQAAAAAABAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAgAAAAAABAABAAAAAAAEAAAAAAAAAAgAAQAAAAAABAACAAAAAAAEAAEAAAAAAAQAAAAAAAAACAABAAAAAAAEAAIAAAAAAAQAAQAAAAAABAAAAAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAABAADAAAAAAAEAAGAAAAAAAgAAAAAAAAABAAAgAAAAAAEAAMAAAAAAAQAAYAAAAAACAAAAAAAAAAEAACAAAAAAAQAAYAAAAAABAAAgAAAAAAEAAEAAAAAAAQAAwAAAAAABAABgAAAAAAIAAAAAAAAAAQAAIAAAAAAcc3RzYwAAAAAAAAABAAAAAQAACWAAAAABAAAllHN0c3oAAAAAAAAAAAAACWAAAAATAAAADgAAAA0AAAAOAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAAEQAAABAAAAARAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADgAAABAAAAARAAAADgAAAA8AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAARAAAADgAAAA8AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAAEAAAABEAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEAAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABAAAAAQAAAAEAAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAQAAAAEQAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAAQAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAAEQAAAA4AAAAPAAAAEAAAABAAAAAQAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAARAAAADgAAAA8AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAAEQAAABAAAAARAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADgAAABAAAAARAAAADgAAAA8AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAARAAAADgAAAA8AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAAEAAAABEAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEAAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABAAAAAQAAAAEAAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAQAAAAEQAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAAQAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAAEQAAAA4AAAAPAAAAEAAAABAAAAAQAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAARAAAADgAAAA8AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAAEQAAABAAAAARAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADgAAABAAAAARAAAADgAAAA8AAAARAAAADwAAAA8AAAAPAAAADgAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAARAAAADgAAAA8AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAARAAAAEAAAABEAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEAAAABEAAAAOAAAADwAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAABEAAAAOAAAADwAAABAAAAAQAAAAEAAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAABEAAAAQAAAAEQAAAA4AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA4AAAAQAAAAEQAAAA4AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAAYAAAADwAAAA8AAAAPAAAADgAAAA0AAAAOAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAAYAAAADwAAAA8AAAAPAAAADgAAAA0AAAAOAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAAPAAAADwAAAA8AAAAYAAAADwAAAA8AAAAPAAAADgAAAA0AAAAOAAAADgAAAA4AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAAEQAAAA8AAAAPAAAADwAAAA8AAAARAAAADwAAAA8AAAAPAAAADwAAABEAAAAPAAAADwAAAA8AAAAPAAAAEQAAAA8AAAARAAAAEQAAAA8AAAAOAAAAEAAAABAAAAAQAAAADgAAAA4AAAAQAAAAEAAAABAAAAAOAAAADgAAABEAAAAPAAAADwAAAA8AAAAOAAAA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';
const LT_FORMATS = [['135', '135 單格', 36, 24], ['135s', '135 六格條', 228, 35], ['645', '120 6×4.5', 56, 41.5], ['66', '120 6×6', 56, 56], ['67', '120 6×7', 70, 56], ['69', '120 6×9', 84, 56], ['45', '4×5', 120, 96], ['full', '整個螢幕', 0, 0]];
function openLightTable() {
  if (document.getElementById('lightTable')) return;
  const iPad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), iPhone = /iPhone/.test(navigator.userAgent);
  const ppmm = (iPad ? 132 : iPhone ? 460 / 3 : 96) / 25.4; // iPad: 264 ppi at 2x; iPhone Pro: 460 ppi at 3x
  let st = { f: '135', w: 36, h: 24, cx: 0.5, cy: 0.42, cal: 100, margin: 2, hdr: true }; try { Object.assign(st, JSON.parse(localStorage.getItem('rawedit:lighttable') || '{}')); } catch { }
  const save = () => { try { localStorage.setItem('rawedit:lighttable', JSON.stringify(st)); } catch { } };
  const root = el('div', { id: 'lightTable' }), handle = el('div', { class: 'lthandle' }), size = el('div', { class: 'ltsize' }), box = el('div', { class: 'ltbox' }, size, handle), bar = el('div', { class: 'ltbar' });
  // the HDR white over the plain white
  const vid = el('video', { class: 'lthdr', playsinline: '', 'webkit-playsinline': '', loop: '', muted: '', preload: 'auto', 'aria-hidden': 'true' }); vid.muted = true; vid.defaultMuted = true; let vidUrl = '', hdrState = 'off';
  const hdrBtn = el('button', { onclick: () => { st.hdr = !st.hdr; save(); hdr(); wake(); } });
  const hdrShow = s2 => { hdrState = s2; vid.style.display = s2 === 'on' ? '' : 'none'; hdrBtn.textContent = 'HDR 加亮：' + (s2 === 'on' ? '開' : s2 === 'fail' ? '這台不支援' : s2 === 'wait' ? '…' : '關'); hdrBtn.classList.toggle('on', s2 === 'on'); openLightTable.hdr = s2; };
  const hdr = () => {
    if (!st.hdr) { vid.pause(); hdrShow('off'); return; }
    if (!vidUrl) { const b = atob(LT_HDR_WHITE), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); vidUrl = URL.createObjectURL(new Blob([u], { type: 'video/mp4' })); vid.src = vidUrl; }
    if (hdrState !== 'on') hdrShow('wait'); const pr = vid.play(); if (pr) pr.catch(() => { if (st.hdr) hdrShow('fail'); });
  };
  vid.addEventListener('playing', () => { if (st.hdr) hdrShow('on'); }); vid.addEventListener('error', () => { if (st.hdr) hdrShow('fail'); }); box.prepend(vid);
  const k = () => ppmm * st.cal / 100;
  const layout = () => {
    const W = root.clientWidth, H = root.clientHeight; let w, h;
    if (st.f === 'full') { w = W; h = H; } else { w = Math.min(W, (st.w + 2 * st.margin) * k()); h = Math.min(H, (st.h + 2 * st.margin) * k()); }
    const x = clamp(st.cx * W - w / 2, 0, W - w), y = clamp(st.cy * H - h / 2, 0, H - h);
    Object.assign(box.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    size.textContent = st.f === 'full' ? '' : `${+st.w.toFixed(1)} × ${+st.h.toFixed(1)} mm` + (st.margin ? `（外加 ${st.margin} mm 邊）` : '');
    size.style.top = y < 30 ? 'calc(100% + 6px)' : '-26px';
    [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.f === st.f));
  };
  const seg = el('span', { style: 'display:contents' });
  for (const [id, name, w, h] of LT_FORMATS) seg.append(el('button', { 'data-f': id, onclick: () => { st.f = id; if (w) { const tall = st.h > st.w; st.w = tall ? Math.min(w, h) : Math.max(w, h); st.h = tall ? Math.max(w, h) : Math.min(w, h); } save(); layout(); wake(); } }, name));
  const cal = el('input', { type: 'range', min: '70', max: '140', step: '0.5', value: String(st.cal), 'aria-label': '尺寸校正', oninput: () => { st.cal = +cal.value; calV.textContent = st.cal + '%'; save(); layout(); wake(); } }), calV = el('span', {}, st.cal + '%');
  let lock = null; const keepAwake = async () => { try { if (navigator.wakeLock && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch { } };
  const onVis = () => { if (document.visibilityState === 'visible') { keepAwake(); if (st.hdr) hdr(); } };
  const close = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); removeEventListener('resize', layout); try { lock && lock.release(); } catch { } vid.pause(); vid.removeAttribute('src'); if (vidUrl) URL.revokeObjectURL(vidUrl); if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document); root.remove(); };
  const full = () => { const on = document.fullscreenElement || document.webkitFullscreenElement; try { if (on) (document.exitFullscreen || document.webkitExitFullscreen).call(document); else (root.requestFullscreen || root.webkitRequestFullscreen).call(root); } catch { } wake(); };
  bar.append(seg, el('button', { onclick: () => { [st.w, st.h] = [st.h, st.w]; save(); layout(); wake(); } }, '轉向'),
    el('button', { onclick: () => { st.margin = st.margin ? 0 : 2; save(); layout(); wake(); } }, '邊距 0／2 mm'), el('span', {}, '尺寸校正'), cal, calV,
    hdrBtn, el('button', { onclick: full }, '全螢幕'), el('button', { onclick: close }, '關閉'),
    el('div', { class: 'ltnote' }, '「HDR 加亮」開著時，HDR 螢幕（例如 iPhone Pro）上的白色區塊會比一般畫面更亮，亮度沒拉滿也會自動變亮；要關掉低耗電模式。想要最亮還是把螢幕亮度調到最大，並關掉「原彩顯示」和「夜覽」。拖曳白色區塊移動，拖右下角圓點改大小。幾秒後這排按鈕會自動隱藏，點一下黑色的地方再叫出來。' + (iPad || iPhone ? '' : '這台裝置的實際尺寸可能不準，放一張底片比對後用「尺寸校正」調整。')));
  let timer = 0; const wake = () => { root.classList.remove('clean'); clearTimeout(timer); timer = setTimeout(() => root.classList.add('clean'), 5000); };
  let drag = null;
  root.addEventListener('pointerdown', e => {
    if (bar.contains(e.target)) { wake(); return; }
    const clean = root.classList.contains('clean'); wake(); if (clean || st.f === 'full') return; // the first touch only brings the controls back
    if (e.target === handle) drag = { t: 'size', x: e.clientX, y: e.clientY, w: st.w, h: st.h, cx: st.cx, cy: st.cy };
    else if (box.contains(e.target)) drag = { t: 'move', x: e.clientX, y: e.clientY, cx: st.cx, cy: st.cy };
    if (drag) { root.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  root.addEventListener('pointermove', e => {
    if (!drag) return; const W = root.clientWidth, H = root.clientHeight, dx = e.clientX - drag.x, dy = e.clientY - drag.y; wake();
    if (drag.t === 'move') { st.cx = clamp(drag.cx + dx / W, 0, 1); st.cy = clamp(drag.cy + dy / H, 0, 1); }
    else { st.f = 'free'; st.w = clamp(drag.w + dx / k(), 5, 400); st.h = clamp(drag.h + dy / k(), 5, 400); st.cx = drag.cx + (st.w - drag.w) * k() / 2 / W; st.cy = drag.cy + (st.h - drag.h) * k() / 2 / H; } // the top left corner stays put
    layout();
  });
  const up = () => { if (drag) { const r = box.getBoundingClientRect(); st.cx = (r.left + r.width / 2) / root.clientWidth; st.cy = (r.top + r.height / 2) / root.clientHeight; drag = null; save(); } };
  root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
  root.append(box, bar); document.body.append(root); addEventListener('resize', layout); document.addEventListener('visibilitychange', onVis);
  layout(); wake(); keepAwake(); hdr(); openLightTable.state = st;
}
$('#mLightTable').onclick = () => { $('#modalMenu').classList.remove('on'); openLightTable(); };
// ---------- backup: everything this browser holds, as one file ----------
const BACKUP_AT = 'rawedit:backupAt';
function backupInfo() {
  let n = 0; for (const k of KV.m.keys()) if (k.startsWith('rawedit:edit:')) n++;
  let at = 0; try { at = +localStorage.getItem(BACKUP_AT) || 0; } catch { }
  const b = $('#backupInfo'); if (b) b.textContent = `瀏覽器裡存有 ${n} 張照片的調整，每次修改都會自動儲存。` + (at ? `上次備份：${new Date(at).toLocaleDateString()}。` : n ? '還沒有備份過。' : '');
  return { n, at };
}
// a file to keep: on a phone the share sheet (「儲存到檔案」, iCloud Drive, AirDrop), elsewhere a download. -> false when the user cancelled
async function saveFileOut(blob, name) {
  const f = new File([blob], name, { type: blob.type });
  if (IS_TOUCH && navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f] }); return true; }
    catch (e) { if (e && e.name === 'AbortError') return false; console.warn('share', e); } // any other failure: fall through to a download
  }
  download(blob, name); return true;
}
const PREV_CAP = 60 * 1048576;
async function backupAll() {
  const kv = {}, prefs = {}; for (const [k, v] of KV.m) kv[k] = v;
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('rawedit:') && !KV_BIG.test(k)) prefs[k] = localStorage.getItem(k); } } catch { }
  const d = new Date(), name = `raw-editor-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  // the small previews go along, so a photo can be looked at where its original is not; written piece by piece, not as one huge string
  const parts = [JSON.stringify({ app: 'RAW Editor', backup: 1, date: d.toISOString(), kv, prefs }).slice(0, -1), ',"previews":{']; let np = 0;
  // newest first, up to PREV_CAP bytes: restoring reads the whole file into memory, which a phone only does up to a point
  let room = PREV_CAP, left = 0;
  if (LIB.db) for (const [k, v] of [...LIB.m].sort((a, b) => (b[1].t || 0) - (a[1].t || 0))) {
    if (!v.hasPrev) continue; if (room <= 0) { left++; continue; } let b = null; try { b = await LIB.get('prev', k); } catch { } if (!b) continue;
    const url = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(''); fr.readAsDataURL(b); }); if (!url) continue; room -= url.length;
    parts.push((np++ ? ',' : '') + JSON.stringify(k) + ':' + JSON.stringify({ name: v.name, size: v.size, lastModified: v.lastModified, type: v.type, t: v.t, thumb: v.thumb }).slice(0, -1) + ',"jpg":"', url.slice(url.indexOf(',') + 1), '"}');
  }
  parts.push('}}');
  if (!await saveFileOut(new Blob(parts, { type: 'application/json' }), name)) return;
  try { localStorage.setItem(BACKUP_AT, String(Date.now())); } catch { } backupInfo();
  toast(`已備份 ${Object.keys(kv).filter(k => k.startsWith('rawedit:edit:')).length} 張照片的調整和預設集` + (np ? `、${np} 張預覽小圖` : '') + (left ? `（較舊的 ${left} 張小圖沒放進去，避免備份檔太大）` : '') + (IS_TOUCH ? '' : '；請把檔案放到雲端或另一顆硬碟'), 5000, { kind: 'ok' });
}
async function restoreBackup(file) {
  let j; try { j = JSON.parse(await file.text()); } catch { toast('讀取失敗：不是備份檔'); return; }
  if (!j || !j.backup || !j.kv) { toast('讀取失敗：這不是「備份全部」產生的檔案'); return; }
  const ks = Object.keys(j.kv).filter(k => KV_BIG.test(k)), n = ks.filter(k => k.startsWith('rawedit:edit:')).length;
  if (!confirm(`還原 ${n} 張照片的調整` + (j.prefs && j.prefs['rawedit:presets'] ? '、我的預設集' : '') + '和偏好設定？' + (j.previews && Object.keys(j.previews).length ? `\n備份裡有 ${Object.keys(j.previews).length} 張預覽小圖，這台裝置上沒有原檔的照片會先顯示小圖。` : '') + '\n同一張照片在這台裝置上的調整會被備份裡的取代，其他照片不受影響。完成後會重新載入頁面。')) return;
  for (const k of ks) KV.set(k, j.kv[k]);
  if (LIB.db) for (const [k, v] of Object.entries(j.previews || {})) { // previews of photos this device has no original of show up as stand-ins after the reload
    try { const { jpg, ...base } = v; if (!jpg || !base.name) continue; const b = await (await fetch('data:image/jpeg;base64,' + jpg)).blob(); await LIB.putPrev(k, b, base.thumb, base); } catch (e) { console.warn('preview', k, e); }
  }
  try { for (const [k, v] of Object.entries(j.prefs || {})) if (k.startsWith('rawedit:') && k !== BACKUP_AT) localStorage.setItem(k, v); } catch { }
  if (KV.db) await new Promise(res => { const tx = KV.db.transaction('kv', 'readwrite'); tx.objectStore('kv').get('x'); tx.oncomplete = tx.onerror = tx.onabort = res; }); // the writes above are done when a later transaction is
  location.reload();
}
$('#mBackup').onclick = backupAll;
$('#optKeep').checked = LIB.on; $('#optKeep').disabled = !LIB.db; $('#optKeep').onchange = e => {
  LIB.on = e.target.checked; try { localStorage.setItem('rawedit:keep', LIB.on ? '1' : '0'); } catch { }
  if (LIB.on) { LIB.full = false; for (const im of images) { LIB.keep(im); } const im = CUR(); if (im) schedulePrev(im); toast('開過的照片會留在 App 裡，下次打開直接看到'); }
  else toast('之後開的照片不再留在 App 裡；已經留下的要按「清除全部原檔」才會刪掉', 6000);
};
$('#mLibForget').onclick = forgetCurrent;
$('#mLibClear').onclick = async () => {
  const { n, bytes } = LIB.stats(); if (!LIB.db || !n) { toast('App 裡沒有留著的原檔'); return; }
  if (!confirm(`刪掉留在 App 裡的 ${n} 張原檔（約 ${Math.round(bytes / 1048576)} MB）？\n調整設定和預覽小圖會留著；你原本的檔案不會動。之後要繼續修，需要重新開啟原檔。完成後會重新載入頁面。`)) return;
  try { await LIB.dropFiles(); } catch (e) { toast('清除失敗：' + (e.message || e)); return; }
  location.reload();
};
libInfo();
$('#mRestore').onclick = () => { const inp = el('input', { type: 'file', accept: '.json,application/json' }); inp.onchange = () => inp.files[0] && restoreBackup(inp.files[0]); inp.click(); };
// 「開啟資料夾」 (browsers with the File System Access API: desktop Chrome and Edge): the photos of a folder, each with its
// same-name .json applied, and every later change written back to that .json by itself
if (window.showDirectoryPicker) {
  $('#mOpenDir').style.display = ''; $('#mOpenDirHint').style.display = '';
  $('#mOpenDir').onclick = async () => {
    let dir; try { dir = await showDirectoryPicker({ mode: 'readwrite' }); } catch { return; }
    $('#modalMenu').classList.remove('on'); status('讀取資料夾…'); const files = [];
    try { for await (const h of dir.values()) { if (h.kind !== 'file' || h.name.startsWith('.')) continue; const f = await h.getFile(); f._dir = dir; files.push(f); } } catch (e) { status(''); toast('無法讀取資料夾：' + (e.message || e)); return; }
    status(''); files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) { toast('這個資料夾裡沒有檔案'); return; }
    await addFiles(files); toast('之後的調整會自動存成照片旁的同名 .json', 4000, { kind: 'ok' });
  };
}
backupInfo();
{ // a reminder, at most once a fortnight, when there are edits that no backup holds
  const { n, at } = backupInfo(); let asked = 0; try { asked = +localStorage.getItem('rawedit:backupAsk') || 0; } catch { }
  if (n >= 5 && Date.now() - Math.max(at, asked) > 14 * 864e5) setTimeout(() => { try { localStorage.setItem('rawedit:backupAsk', String(Date.now())); } catch { } toast(`有 ${n} 張照片的調整只存在這個瀏覽器裡`, 8000, { action: { label: '備份', fn: backupAll } }); }, 4000);
}
$('#mExportPresets').onclick = () => download(new Blob([JSON.stringify({ app: 'RAW Editor', presets: userPresets }, null, 1)], { type: 'application/json' }), 'raw-editor-presets.json');
// ---------- Lightroom presets (.xmp, .lrtemplate, or a .dng that carries the settings) as user presets ----------
// The files are only read as text: the crs: settings of the XMP packet, or the fields of the .lrtemplate table (never run).
// Slider values are converted with the factors of the built-in recipes (PRESETS.md). Not convertible: a profile's colour tables
// (crs:Look / LookTable / RGBTable, binary data that belongs to Adobe's profiles), an absolute white balance in kelvin (it is the
// source photo's), crop, lens profile, sharpening / noise reduction and local corrections.
function lrSettingsFromText(t, fileName) {
  const cs = {}, lists = {}; let name = '', look = false;
  const pairs = a => { const v = a.map(parseFloat).filter(isFinite), o = []; for (let i = 0; i + 1 < v.length; i += 2) o.push([v[i], v[i + 1]]); return o; };
  if (/^\s*s\s*=\s*\{/.test(t)) {
    const m = /\btitle\s*=\s*"([^"]*)"/.exec(t); name = m ? m[1] : '';
    for (const q of t.matchAll(/^\s*(\w+)\s*=\s*(?:"([^"]*)"|([-+\w.]+))\s*,?\s*$/gm)) cs[q[1]] = q[2] ?? q[3];
    for (const q of t.matchAll(/(\w+)\s*=\s*\{([\s\d.,+-]*)\}/g)) lists[q[1]] = pairs(q[2].split(','));
  } else {
    let x = ''; const count = s => (s.match(/crs:/g) || []).length;
    for (const q of t.matchAll(/<x:xmpmeta[\s\S]*?<\/x:xmpmeta>/g)) if (count(q[0]) > count(x)) x = q[0];
    if (!x) return null;
    look = /<crs:Look[\s>]/.test(x) || /crs:(LookTable|RGBTable)=/.test(x);
    x = x.replace(/<crs:Look[\s>][\s\S]*?<\/crs:Look>/g, ''); // a profile's own settings are not the preset's
    const m = /<crs:Name>\s*<rdf:Alt>\s*<rdf:li[^>]*>([^<]*)/.exec(x); name = m ? m[1] : '';
    for (const q of x.matchAll(/<crs:(\w+)>\s*<rdf:Seq>([\s\S]*?)<\/rdf:Seq>/g)) lists[q[1]] = pairs((q[2].match(/<rdf:li>[^<]*/g) || []).flatMap(s => s.slice(8).split(',')));
    for (const q of x.matchAll(/crs:(\w+)="([^"]*)"/g)) cs[q[1]] = q[2];
    for (const q of x.matchAll(/<crs:(\w+)>([^<]+)<\/crs:\1>/g)) if (!(q[1] in cs)) cs[q[1]] = q[2].trim();
  }
  if (!('Exposure2012' in cs || 'ProcessVersion' in cs || 'Saturation' in cs)) return null;
  name = name.replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  return { cs, lists, look, name: (name || fileName.replace(/\.[^.]+$/, '')).slice(0, 60) };
}
function presetFromLightroom(L) {
  const cs = L.cs, n = k => { const v = parseFloat(cs[k]); return isFinite(v) ? v : 0; }, r = (v, lo = -100, hi = 100) => clamp(Math.round(v), lo, hi), p = {}, skipped = [];
  const set = (k, v) => { if (v) p[k] = v; }, any = a => a.some(v => v !== 0), dh = n('Dehaze');
  set('exposure', clamp(Math.round(n('Exposure2012') * 100) / 100, -5, 5)); set('contrast', r(n('Contrast2012'))); set('highlights', r(n('Highlights2012') * 0.6)); set('shadows', r(n('Shadows2012') * 0.8));
  set('whites', r(n('Whites2012') * 0.6)); set('blacks', r(n('Blacks2012') * 0.6)); set('temp', r(n('IncrementalTemperature'))); set('tint', r(n('IncrementalTint')));
  set('vibrance', r(n('Vibrance'))); set('saturation', r(n('Saturation'))); set('clarity', r(n('Clarity2012'))); set('texture', r(n('Texture'))); set('dehaze', r(dh * (dh > 0 ? 0.8 : 0.5)));
  const hsl = { h: LR_BANDS.map(b => r(n('HueAdjustment' + b) * 0.8)), s: LR_BANDS.map(b => r(n('SaturationAdjustment' + b))), l: LR_BANDS.map(b => r(n('LuminanceAdjustment' + b))) };
  if (any([...hsl.h, ...hsl.s, ...hsl.l])) p.hsl = hsl;
  if (/^true$/i.test(cs.ConvertToGrayscale || '') || /monochrome/i.test(cs.Treatment || '')) { p.bw = true; const mix = LR_BANDS.map(b => r(n('GrayMixer' + b))); if (any(mix)) p.bwmix = mix; }
  const zone = (h, s, l) => ({ h: ((Math.round(n(h)) % 360) + 360) % 360, s: r(n(s) * 1.3, 0, 100), l: r(n(l)) });
  const g = { s: zone('SplitToningShadowHue', 'SplitToningShadowSaturation', 'ColorGradeShadowLum'), m: zone('ColorGradeMidtoneHue', 'ColorGradeMidtoneSat', 'ColorGradeMidtoneLum'),
    h: zone('SplitToningHighlightHue', 'SplitToningHighlightSaturation', 'ColorGradeHighlightLum'), g: zone('ColorGradeGlobalHue', 'ColorGradeGlobalSat', 'ColorGradeGlobalLum'), balance: r(n('SplitToningBalance')) };
  if (['s', 'm', 'h', 'g'].some(k => g[k].s || g[k].l)) p.grade = g;
  const curves = {};
  for (const [k, a, b] of [['rgb', 'ToneCurvePV2012', 'ToneCurve'], ['r', 'ToneCurvePV2012Red', 'ToneCurveRed'], ['g', 'ToneCurvePV2012Green', 'ToneCurveGreen'], ['b', 'ToneCurvePV2012Blue', 'ToneCurveBlue']]) {
    const pts = (L.lists[a] && L.lists[a].length > 1 ? L.lists[a] : L.lists[b] || []).map(q => [clamp(q[0] / 255, 0, 1), clamp(q[1] / 255, 0, 1)]).sort((x, y) => x[0] - y[0]).filter((q, i, A) => !i || q[0] > A[i - 1][0] + 1e-4);
    if (pts.length > 1 && pts.some(q => Math.abs(q[0] - q[1]) > 0.004)) curves[k] = pts.map(q => [+q[0].toFixed(4), +q[1].toFixed(4)]);
  }
  if (Object.keys(curves).length) p.curves = curves;
  const pc = { hi: r(n('ParametricHighlights')), li: r(n('ParametricLights')), da: r(n('ParametricDarks')), sh: r(n('ParametricShadows')), s1: r(n('ParametricShadowSplit') || 25, 5, 90), s2: r(n('ParametricMidtoneSplit') || 50, 10, 95), s3: r(n('ParametricHighlightSplit') || 75, 15, 98) };
  if (pc.hi || pc.li || pc.da || pc.sh) p.pcurve = pc;
  const cal = { shadow: r(n('ShadowTint')), rh: r(n('RedHue')), rs: r(n('RedSaturation')), gh: r(n('GreenHue')), gs: r(n('GreenSaturation')), bh: r(n('BlueHue')), bs: r(n('BlueSaturation')) };
  if (any(Object.values(cal))) p.calib = cal;
  if (n('PostCropVignetteAmount')) { p.vignette = r(n('PostCropVignetteAmount')); if ('PostCropVignetteMidpoint' in cs) p.vigMid = r(n('PostCropVignetteMidpoint'), 0, 100); if ('PostCropVignetteFeather' in cs) p.vigFeather = r(n('PostCropVignetteFeather'), 0, 100);
    if ('PostCropVignetteRoundness' in cs) p.vigRound = r(n('PostCropVignetteRoundness')); if ('PostCropVignetteHighlightContrast' in cs) p.vigHi = r(n('PostCropVignetteHighlightContrast'), 0, 100); }
  if (n('GrainAmount')) { p.grain = r(n('GrainAmount'), 0, 100); if ('GrainSize' in cs) p.grainSize = r(n('GrainSize'), 0, 100); if ('GrainFrequency' in cs) p.grainRough = r(n('GrainFrequency'), 0, 100); }
  // sharpening and noise reduction are left to the photo: they belong to the file a preset was made on, not to its look
  if (Object.keys(p).length) p.rel = 1;
  if (L.look) skipped.push('look');
  if ('Temperature' in cs && !/as shot/i.test(cs.WhiteBalance || '')) skipped.push('wb');
  return { name: L.name, p, skipped };
}
async function importPresetFiles(files) {
  let added = 0, dup = 0, bad = 0, look = 0; const have = new Set(userPresets.map(u => JSON.stringify(u.p)));
  for (const f of files) {
    try {
      const t = new TextDecoder('utf-8').decode(await f.arrayBuffer()); let list = [];
      if (/\.json$/i.test(f.name)) { const j = JSON.parse(t); list = (j.presets || (Array.isArray(j) ? j : [])).filter(q => q && q.name && q.p); if (!list.length) throw new Error('格式不符'); }
      else { const L = lrSettingsFromText(t, f.name); if (!L) { bad++; continue; } const q = presetFromLightroom(L); if (!Object.keys(q.p).length) { bad++; continue; } if (q.skipped.includes('look')) look++; list = [{ name: q.name, p: q.p }]; }
      for (const q of list) { const k = JSON.stringify(q.p); if (have.has(k)) { dup++; continue; } have.add(k); userPresets.push(q); added++; }
    } catch (e) { console.error(f.name, e); bad++; }
  }
  saveUserPresets(); presetCat = 'user'; try { localStorage.setItem('rawedit:pcat', 'user'); } catch { } renderPresetGrid();
  toast(`已匯入 ${added} 個預設集` + (dup ? `，${dup} 個內容重複已略過` : '') + (bad ? `，${bad} 個檔案沒有可用的設定` : '') + (look ? `；其中 ${look} 個原本搭配 Adobe 的色彩描述檔，這部分無法轉換，顏色會和 Lightroom 不同` : ''), 9000, { kind: added ? 'ok' : undefined });
  return { added, dup, bad, look };
}
$('#mImportPresets').onclick = () => { const inp = el('input', { type: 'file', multiple: '' }); inp.onchange = () => { if (inp.files.length) importPresetFiles([...inp.files]); }; inp.click(); }; // .json (ours), .xmp, .lrtemplate, .dng
$('#optCamLook').checked = camLookOn; $('#optCamLook').onchange = e => { camLookOn = e.target.checked; try { localStorage.setItem('rawedit:camlook', camLookOn ? '1' : '0'); } catch { } };
$('#optHQ').checked = state.hq; $('#optHQ').onchange = e => { state.hq = e.target.checked; try { localStorage.setItem('rawedit:hq', state.hq ? '1' : '0'); } catch { } };
$('#optScope').checked = state.scope; $('#optScope').onchange = e => { state.scope = e.target.checked; try { localStorage.setItem('rawedit:scope', state.scope ? '1' : '0'); } catch { } updateHistogram(); };
$('#optFocus').checked = state.focusPt; $('#optFocus').onchange = e => {
  state.focusPt = e.target.checked; try { localStorage.setItem('rawedit:focus', state.focusPt ? '1' : '0'); } catch { } drawOverlay();
  const im = CUR(); if (!state.focusPt || !im || !im.meta) return; // still decoding: the box shows up by itself
  if (im.file._isImage) toast('對焦點只有 RAW 檔才讀得到'); else if (!im.focus) toast('這張照片沒有記錄對焦點（手動對焦，或這台相機的格式還讀不到）'); else if (!focusRects(im).length) toast('這張是用裁切模式拍的，對焦點位置對不上，先不顯示');
};
$('#optHist').checked = state.hist; $('#optHist').onchange = e => { state.hist = e.target.checked; try { localStorage.setItem('rawedit:hist', state.hist ? '1' : '0'); } catch { } updateHistogram(); };
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (e.key === 'ArrowRight' && !e.ctrlKey) selectImage(cur + 1); else if (e.key === 'ArrowLeft' && !e.ctrlKey) selectImage(cur - 1);
  else if (e.key === ' ' && state.tab === 'local' && activeMask() && isRaster(activeMask().type)) { e.preventDefault(); spaceDown = true; }
  else if ((e.key === 'o' || e.key === 'O') && state.tab === 'local' && activeMask()) { state.showMask = !state.showMask; refreshLocalUI(); requestRender(false); }
  else if (e.key === '[' || e.key === ']') { if (state.tab === 'local') { setParam('T.size', clamp(state.tool.size + (e.key === ']' ? 5 : -5), 1, 100)); } }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.tab === 'local' && activeMask()) { e.preventDefault(); delMask(); }
  else if (e.key === '\\' || e.key === ' ') { if (!CUR()) return; e.preventDefault(); ensureBefore(); state.compare = state.compare === 1 ? 0 : 1; draw(); }
  else if (e.key === '0') { fitView(); requestDraw(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { $('#mCopy').onclick(); } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { pasteSettings(false, lastPasteGroups()); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') { e.preventDefault(); $('#btnExport').click(); }
});

// ---------- export ----------
const modalExport = $('#modalExport');
$('#btnExport').onclick = () => { if (!CUR()) return; if (LOW_MEM && !modalExport.dataset.init) { $('#expSize').value = '4000'; } modalExport.dataset.init = 1; $('#expMsg').textContent = ''; $('#expBar').style.width = '0'; $('#expGo').disabled = false; $('#expGo').textContent = '開始匯出'; $('#expGo').classList.add('primary'); $('#expCancel').textContent = '取消'; $('#expCancel').style.display = ''; $('#expScope').style.display = images.length > 1 ? '' : 'none'; $('#expScope').parentElement.style.display = images.length > 1 ? '' : 'none'; modalExport.classList.add('on'); };
{ const f = $('#expFmt'); try { f.value = localStorage.getItem('rawedit:fmt') || 'jpeg'; } catch { } const sync = () => { $('#expQRow').style.display = f.value !== 'jpeg' ? 'none' : ''; try { localStorage.setItem('rawedit:fmt', f.value); } catch { } }; f.onchange = sync; sync(); }
$('#expCancel').onclick =() => { if (state.busy) state.cancelExport = true; else modalExport.classList.remove('on'); };
$('#expGo').onclick = async () => {
  if (state.busy) { state.cancelExport = true; $('#expGo').disabled = true; $('#expGo').textContent = '正在取消…'; return; }
  state.busy = true; state.cancelExport = false; $('#expGo').textContent = '取消匯出'; $('#expGo').classList.remove('primary'); $('#expCancel').style.display = 'none';
  const sizeSel = $('#expSize').value, quality = clamp(+$('#expQ').value || 92, 50, 100), demosaic = $('#expDemosaic').value, wantExif = $('#expExif').checked, format = $('#expFmt').value;
  const list = $('#expScope').value === 'all' ? images.filter(i => !i.file._preview || images.every(j => j.file._preview)) : [CUR()]; // 'all' leaves out the small stand-ins of missing originals
  const results = []; let keptMB = 0;
  const shareBatch = list.length > 1 && IS_TOUCH && !!navigator.canShare && format === 'jpeg';
  try {
    for (let n = 0; n < list.length; n++) {
      const im = list[n]; if (state.cancelExport) break;
      const prog = (msg, f) => { $('#expMsg').textContent = (list.length > 1 ? `(${n + 1}/${list.length}) ` : '') + msg; $('#expBar').style.width = Math.round(f * 100) + '%'; };
      const blob = await exportImage(im, { sizeSel, quality, demosaic, wantExif, format }, prog);
      if (!blob) continue;
      const outName = im.name.replace(/\.[^.]+$/, '') + (format === 'tiff' ? '_edit.tif' : format === 'png' ? '_edit.png' : '_edit.jpg');
      // batch on a phone: keep JPEGs (up to ~400 MB) so they can be shared / saved to Photos in one go; otherwise save right away
      // and drop the blob so memory does not grow with every photo
      const keep = (list.length === 1 && navigator.canShare && IS_TOUCH) || (list.length > 1 && shareBatch && keptMB + blob.size / 1048576 < 400);
      if (keep) { keptMB += blob.size / 1048576; results.push({ blob, name: outName, size: blob.size }); }
      else { download(blob, outName); results.push({ name: outName, size: blob.size }); }
    }
    if (results.length === 1 && navigator.canShare && IS_TOUCH) {
      const f = new File([results[0].blob], results[0].name, { type: results[0].blob.type || 'image/jpeg' });
      $('#expMsg').innerHTML = ''; const row = el('div', { class: 'toolbar' });
      if (navigator.canShare({ files: [f] })) row.append(el('button', { class: 'primary', onclick: async () => { try { await navigator.share({ files: [f] }); } catch (e) { } } }, '分享 / 儲存到相簿'));
      row.append(el('button', { onclick: () => download(results[0].blob, results[0].name) }, '下載檔案'));
      $('#expMsg').append(el('div', { class: 'hint' }, `完成：${results[0].name}（${(results[0].blob.size / 1048576).toFixed(1)} MB）`), row);
      if (navigator.canShare({ files: [f] })) toast('已匯出，可存到相簿', 5000, { kind: 'ok', action: { label: '分享', fn: () => navigator.share({ files: [f] }).catch(() => { }) } });
      else toast('已匯出，點「下載檔案」儲存', 3000, { kind: 'ok' });
    } else if (results.length) {
      $('#expMsg').textContent = `完成 ${results.length} 張，共 ${(results.reduce((a, r) => a + r.size, 0) / 1048576).toFixed(1)} MB`;
      const kept = results.filter(r => r.blob);
      if (kept.length) {
        const files = kept.map(r => new File([r.blob], r.name, { type: r.blob.type || 'image/jpeg' })); const row = el('div', { class: 'toolbar' });
        if (navigator.canShare({ files })) row.append(el('button', { class: 'primary', onclick: async () => { try { await navigator.share({ files }); } catch (e) { } } }, `分享 / 儲存 ${files.length} 張到相簿`));
        row.append(el('button', { onclick: () => kept.forEach((r, i) => setTimeout(() => download(r.blob, r.name), i * 400)) }, '全部下載'));
        $('#expMsg').append(row);
        if (kept.length < results.length) $('#expMsg').append(el('div', { class: 'hint' }, `另外 ${results.length - kept.length} 張已直接下載（避免占用太多記憶體）。`));
        if (navigator.canShare({ files })) toast(`已匯出 ${results.length} 張`, 5000, { kind: 'ok', action: { label: '分享', fn: () => navigator.share({ files }).catch(() => { }) } });
      } else toast(results.length > 1 ? `已匯出 ${results.length} 張到「下載」` : '已匯出到「下載」');
    }
    else if (state.cancelExport) $('#expMsg').textContent = '已取消';
  } catch (e) { console.error(e); $('#expMsg').textContent = '匯出失敗：' + friendlyError(e); }
  finally { renderer.setCamLUT(CUR() ? activeLut(CUR()) : null, CAM_LUT_N); state.busy = false; $('#expGo').disabled = false; $('#expGo').textContent = '再次匯出'; $('#expGo').classList.add('primary'); $('#expCancel').textContent = '關閉'; $('#expCancel').style.display = ''; $('#expBar').style.width = '100%'; if (CUR() && state.previewData && state.previewData.imId === CUR().id) { /* preview source restored by renderer */ } requestRender(false); }
};
async function exportImage(im, o, prog) {
  let params = im.params; const Gfull0 = geometry(params.geo, im.fullW || 1, im.fullH || 1);
  const longEdge = Math.max(Gfull0.outW, Gfull0.outH);
  let target = o.sizeSel === 'full' ? Infinity : o.sizeSel === 'preview' ? longEdge / 2 : +o.sizeSel;
  // choose decode scale: half-size is a true box downsample, good when the target is at most half of the full output
  let src;
  if (target <= longEdge / 2 && state.previewData && state.previewData.imId === im.id) { src = state.previewData; }
  else if (target <= longEdge / 2) { prog('解碼（半尺寸）…', 0.02); const r = await decodeFile(im.file, { half: true }, m => prog(m, 0.05)); src = { data: r.data, w: r.width, h: r.height, scale: r.scale || 2 }; if (im.meta) noteCameraSettings(im, r.camSettings); else await takeDecodeMeta(im, r); }
  else { prog('全解析度解碼，請稍候…', 0.02); const q = o.demosaic === 'auto' ? undefined : +o.demosaic; const r = await decodeFile(im.file, { half: false, quality: q }, m => prog(m, 0.05)); src = { data: r.data, w: r.width, h: r.height, scale: 1 }; if (im.meta) noteCameraSettings(im, r.camSettings); else await takeDecodeMeta(im, r); } // a photo that came back from the App's store and was never looked at has no metadata yet
  if (state.cancelExport) return null;
  if (im.file._emb) tookFallback(im); // the RAW could not be decoded: the camera JPEG is exported, with the edits made on it
  if (params.lens.auto && params.lens.jpeg !== false && im.lensJ === undefined && wantsLensJ(im)) { prog('比對相機 JPEG 的鏡頭校正…', 0.055); await ensureLensJ(im, src); }
  if (needsCamLook(im) && im.lookSrc === 'camera' && !im.lookFitted) { prog('比對相機 JPEG 的亮度、白平衡與膚色…', 0.06); await fitCameraSettingsLook(im, src); }
  if (needsCamLook(im) && im.look) { applyCameraLook(im, im.look); params = im.params; }
  else if (needsCamLook(im)) { prog('比對相機 JPEG 的色調…', 0.06); const vals = await fitCameraLook(im, src); if (vals) { takeLut(im, vals); applyCameraLook(im, vals); saveLook(im); } params = im.params; }
  if (im.look && !im.camLut && (params.camColor || 0) > 0 && camLookOn && im.thumbBlobUrl && !params.lutRef) takeLut(im, await fitCameraLook(im, src, () => false, { lookVals: im.look }));
  if (params.lutRef) await refLutReady(params.lutRef);
  renderer.setCamLUT(lutFor(params, im), CAM_LUT_N);
  if ((params.spots || []).length) { const data = src === state.previewData ? new Uint16Array(src.data) : src.data; applySpotsToBuffer(data, src.w, src.h, src.scale, params.spots, im); src = Object.assign({}, src, { data }); }
  const fullW = src.w * src.scale, fullH = src.h * src.scale;
  const G = geometry(params.geo, fullW, fullH);
  let outW = G.outW, outH = G.outH, m = G.m;
  if (isFinite(target) && Math.max(outW, outH) > target) { const s = Math.max(outW, outH) / target; outW = Math.round(outW / s); outH = Math.round(outH / s); m = [m[0] * s, m[1] * s, m[2] * s, m[3] * s, m[4] * s, m[5] * s, m[6], m[7], m[8]]; }
  const meta = im.meta || {}; const dt = meta.timestamp ? new Date(meta.timestamp * 1000) : new Date();
  const pad = n => String(n).padStart(2, '0'); const dts = `${dt.getFullYear()}:${pad(dt.getMonth() + 1)}:${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  const exif = o.wantExif ? { make: meta.make, model: meta.model, software: 'RAW Editor (LibRaw)', dateTime: dts, exposure: meta.shutter, fnumber: meta.aperture, iso: meta.iso, focal: meta.focal, lens: meta.lens } : null;
  const tiff = o.format === 'tiff', png = o.format === 'png';
  const enc = png ? new PngEncoder(outW, outH) : tiff ? new TiffEncoder(outW, outH, exif) : new JpegEncoder(outW, outH, o.quality, exif);
  const U = uniformsFromParams(params, im, { export: true });
  if (U.useBrush) syncBrush(im, im === CUR() ? null : src); // smart masks of other photos are computed from this export's source
  // make sure the LUT matches this image
  renderer.setCurveLUT(curveLUTFor(params));
  try {
    await renderer.renderExport(U, { outW, outH, m }, src, (rows, n) => enc.addRows(rows, n), prog, () => state.cancelExport, tiff || png ? 16 : 8);
  } finally { if (CUR()) { renderer.setCurveLUT(curveLUTFor(CUR().params)); syncBrush(CUR()); } } // restore LUT and brush texture for the current image
  if (state.cancelExport) return null;
  prog(tiff ? '寫入 TIFF…' : png ? '寫入 PNG…' : '寫入 JPEG…', 0.98);
  if (tiff || png) return enc.finish();
  return new Blob([enc.finish()], { type: 'image/jpeg' });
}

// ---------- boot ----------
window.__dbg = { fitLensFromJpeg, jlEstimate, jlWarp, lumPlane, halfPlane, lensHas, wantsLensJ, ensureLensJ, lookLines, embeddedJpeg, jpegSpan, retryRaw, runSkinAI, openLightTable, importPresetFiles, lrSettingsFromText, presetFromLightroom, userPresets, applyPreset, aiBlemish, findFaces, aiRetouch, aiLightBeam, styleToAll, refStyle, locateReference, referenceTarget, geoFromRef, curveFromPairs, cdfCurve, fitCamLUTCV, lutAt, matchStyle, styleStats, applyReference, refLuts, lutFor, saveRefLut, loadRefLut, migrateGlow, lookFromCameraSettings, lensfunFor, lensfunDB, alignJpeg, warpJpeg, fitCamLUT, cellRGB, fitCameraLook, lookStats, LOOK_KEYS, needsCamLook, clearCameraLook, hslBandW, startingParams, activeMask, smartAlpha, upgradeSubjectMask, AI, syncBrush, solveUpright, findVP, computeUpright, autoStraighten, detectSegments, uprightImage, levelAngle, horizonAngle, perspPx, mapPt, isoToCanvas, healUI, addSpotAt, detectDust, applySpotsToBuffer, refreshSpotSource, autoTone, profileParams, PROFILES, displayedColorAt, pickColorAt, curveLUTFor, calibMatrix, wbFromRGB, autoWB, histLabel, pasteSettings, COPY_GROUPS, FILM_LUTS: typeof FILM_LUTS !== "undefined" ? FILM_LUTS : null, decodeFilmLUT, loadFilmLUTs, images, state, clone, defaultsFor, applyPreset, CurveEditor, schedulePresetThumbs, get renderer() { return renderer; }, get cur() { return CUR(); }, selectTab, setParam, commit, geometry, requestRender, exportImage, applyPresetUI, PRESETS, selectImage, undo, redo, refreshAll, updateHistogram, curveEd, decodeFile, addMask, activeMask, selectMask, strokeStart, strokeMove, isoToCanvas, canvasToIso, maskDrag, BR, uniformsFromParams, buildLensTable, get view() { return view; } };
buildPanels(); initDesignUI(); fitCanvas();
if (location.protocol.startsWith('http') && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => { });
(async () => {
  try {
    await decoder.init(); const v = decoder.version, n = decoder.cameras; decoder.terminate();
    $('#caps').textContent = `LibRaw ${v} · 支援 ${n} 款相機 · WebGL2 ✓ · 最大材質 ${renderer.maxTex}px` + (IS_TOUCH ? ' · 觸控模式' : '');
    $('#about').innerHTML = `RAW Editor — 單一 HTML 檔、純瀏覽器運作，不上傳任何資料。<br>解碼：LibRaw ${v}（LGPL 2.1 / CDDL 1.0），WebAssembly 建置來自 @colorhythm/libraw-wasm（MIT）。<br>調色：WebGL2，OkLab 色彩空間。匯出：內建串流 JPEG 編碼器（4:4:4）。<br>膠片模擬 LUT：改編自 RawTherapee Film Simulation Collection（Pat David、Pavlov Dmitry、Michael Ezra，CC BY-SA 4.0）、t3mujinpack（MIT）、FilmSim（CC0），詳見 FILM_LUTS.md。<br>鏡頭校正資料庫：lensfun（https://lensfun.github.io/，CC BY-SA 3.0）。<br>快捷鍵：Ctrl+Z 復原、Ctrl+Shift+Z 重做、空白鍵/\\ 比較原圖、← → 切換照片、0 符合視窗、滑桿連點兩下重設、Shift 拖曳微調。`;
  } catch (e) { $('#caps').textContent = '解碼器初始化失敗：' + e.message; console.error(e); }
})();
restoreLibrary();
