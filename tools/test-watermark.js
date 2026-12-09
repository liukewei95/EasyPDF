/* 去水印算法离线验证：从 src/app.html 抽出算法块，用合成图跑四种模式并出图 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'src/app.html'), 'utf8');
const algo = html.slice(html.indexOf('/*WM_ALGO_START*/'), html.indexOf('/*WM_ALGO_END*/'));
if (!algo) throw new Error('算法块没找到');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const api = new Function('clamp', algo +
  '; return { wmMaskFromPath, wmDilate, wmInpaint, wmAutoFade, wmLum };')(clamp);

/* ---------- 合成图 ---------- */
const W = 420, H = 300;
function paper() {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // 纸面：轻微渐变 + 颗粒
      const v = 246 + Math.sin(x / 90) * 2 - y / 300 * 3 + (Math.random() - 0.5) * 7;
      const p = (y * W + x) * 4;
      d[p] = v; d[p + 1] = v; d[p + 2] = v * 0.995; d[p + 3] = 255;
    }
  }
  return d;
}
function drawText(d, lines) {
  for (const ln of lines) {
    for (let y = ln.y; y < ln.y + ln.h; y++) {
      for (let x = ln.x; x < ln.x + ln.w; x++) {
        // 字里留空隙，模拟笔画
        if (((x - ln.x) % 11) > 7) continue;
        const p = (y * W + x) * 4 + 0;
        d[p] = 34; d[p + 1] = 34; d[p + 2] = 38;
      }
    }
  }
}
// 斜向灰色水印：45° 方向的重复条带，半透明
function wmMaskArea() {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x * 0.7071 + y * 0.7071);
      if (((u % 46) < 11) && y > 25 && y < H - 25) m[y * W + x] = 1;
    }
  }
  return m;
}
function applyWm(d, area) {
  for (let i = 0; i < W * H; i++) {
    if (!area[i]) continue;
    const p = i * 4;
    // 半透明灰：往 196 靠
    d[p] += (196 - d[p]) * 0.62;
    d[p + 1] += (196 - d[p + 1]) * 0.62;
    d[p + 2] += (198 - d[p + 2]) * 0.62;
  }
}

/* ---------- 画笔遮罩（模拟用户涂抹：沿水印条带画） ---------- */
function brushMask() {
  const m = new Uint8Array(W * H);
  const path = [];
  // 一条自左下到右上的斜线，横跨整页（模拟一笔涂过去）
  for (let t = 0; t <= 1; t += 0.02) path.push({ x: 20 + t * (W - 40), y: H - 30 - t * (H - 60) });
  api.wmMaskFromPath(m, W, H, path, 26, 0, 0);
  return m;
}
function bandMask() {
  // 覆盖整块水印的遮罩（"全部涂一遍"的最坏情况）
  return wmMaskArea();
}

/* ---------- 指标 ---------- */
function mae(a, b, area) {
  let s = 0, n = 0;
  for (let i = 0; i < W * H; i++) {
    if (!area[i]) continue;
    const p = i * 4;
    s += Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]);
    n += 3;
  }
  return s / Math.max(1, n);
}
// 只统计"底下本来是白纸"的像素：这里填得越接近纸色，水印去得越干净
function paperOnly(mask, ref) {
  const m = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (mask[i] && ref[i * 4] > 215) m[i] = 1;
  }
  return m;
}
// "底下本来是黑字"的像素：数一数还剩多少暗像素，判断字有没有被一起抹掉
function textOnly(mask, ref) {
  const m = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (mask[i] && ref[i * 4] < 90) m[i] = 1;
  }
  return m;
}
function darkCount(d, area) {
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (!area[i]) continue;
    if (d[i * 4] < 90) n++;
  }
  return n;
}
function count(area) {
  let n = 0;
  for (let i = 0; i < W * H; i++) if (area[i]) n++;
  return n;
}
// 水印区里的"正文"有没有被进一步冲淡：比涂抹前更亮的像素数，越少越好
function fadedText(d, before, area) {
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (!area[i]) continue;
    if (d[i * 4] - before[i * 4] > 12) n++;
  }
  return n;
}

/* ---------- BMP 输出 ---------- */
function bmp(d, file) {
  const row = Math.ceil(W * 3 / 4) * 4, size = 54 + row * H;
  const b = Buffer.alloc(size);
  b.write('BM', 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); b.writeInt32LE(W, 18); b.writeInt32LE(H, 22);
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(row * H, 34);
  for (let y = 0; y < H; y++) {
    const sy = H - 1 - y, off = 54 + y * row;
    for (let x = 0; x < W; x++) {
      const p = (sy * W + x) * 4;
      b[off + x * 3] = d[p + 2]; b[off + x * 3 + 1] = d[p + 1]; b[off + x * 3 + 2] = d[p];
    }
  }
  fs.writeFileSync(file, b);
}

/* ---------- 跑 ---------- */
const outDir = path.join(root, 'output');
fs.mkdirSync(outDir, { recursive: true });

const textLines = [];
for (let i = 0; i < 7; i++) textLines.push({ x: 34, y: 40 + i * 30, w: 350, h: 9 });

const area = wmMaskArea();
const clean = paper(); drawText(clean, textLines);

const dirty = clean.slice(); applyWm(dirty, area);
bmp(dirty, path.join(outDir, 'shot-1-原图带水印.bmp'));

// A. 一笔涂过去（局部遮罩）
const mk = brushMask();
const mp = paperOnly(mk, clean), mt = textOnly(mk, clean);
console.log('— 局部涂抹：遮罩 ' + count(mk) + ' 像素（白纸 ' + count(mp) + ' / 黑字 ' + count(mt) + '）—');
console.log('  基准：带水印图在白纸区 MAE = ' + mae(dirty, clean, mp).toFixed(1));
for (const mode of ['smart', 'smooth', 'blur', 'fade']) {
  const d = dirty.slice();
  const t0 = Date.now();
  const r = api.wmInpaint(d, W, H, mk, mode, { radius: 26, strength: 0.85 });
  const ms = Date.now() - t0;
  bmp(d, path.join(outDir, 'shot-2-' + mode + '.bmp'));
  console.log('  ' + mode.padEnd(7),
    '白纸区还原误差', mae(d, clean, mp).toFixed(1),
    '| 字保留', darkCount(d, mt) + '/' + count(mt),
    '| 深度', r.depth, '|', ms + 'ms');
}

// B. 整块遮罩（最坏情况：整页涂一遍）
const mk2 = bandMask();
const mp2 = paperOnly(mk2, clean), mt2 = textOnly(mk2, clean);
console.log('— 整块遮罩：遮罩 ' + count(mk2) + ' 像素（白纸 ' + count(mp2) + ' / 黑字 ' + count(mt2) + '）—');
console.log('  基准：带水印图在白纸区 MAE = ' + mae(dirty, clean, mp2).toFixed(1));
for (const mode of ['smart', 'smooth', 'fade']) {
  const d = dirty.slice();
  const t0 = Date.now();
  api.wmInpaint(d, W, H, mk2, mode, { radius: 26, strength: 0.85 });
  const ms = Date.now() - t0;
  bmp(d, path.join(outDir, 'shot-3-full-' + mode + '.bmp'));
  console.log('  ' + mode.padEnd(7),
    '白纸区还原误差', mae(d, clean, mp2).toFixed(1),
    '| 正文被抹', fadedText(d, dirty, mt2) + '/' + count(mt2),
    '|', ms + 'ms');
}

// C. 整层自动淡化
const d3 = dirty.slice();
const all = new Uint8Array(W * H).fill(1);
const t0 = Date.now();
const hit = api.wmAutoFade(d3, W, H, 0.88);
bmp(d3, path.join(outDir, 'shot-4-整层自动.bmp'));
console.log('— 整层自动 —');
console.log('  命中 ' + hit + ' 像素 · ' + (Date.now() - t0) + 'ms');
console.log('  白纸区 MAE ' + mae(dirty, clean, paperOnly(all, clean)).toFixed(1) + ' → ' +
  mae(d3, clean, paperOnly(all, clean)).toFixed(1));
console.log('  正文被抹 ' + fadedText(d3, dirty, textOnly(all, clean)) + '/' + count(textOnly(all, clean)));
console.log('输出目录：output/');

/* ---------- D. 照片类背景：不该被"填平" ---------- */
function photo() {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      // 蓝天→暖色渐变 + 云絮 + 颗粒
      const t = y / H;
      let r = 90 + t * 120, g = 130 + t * 40, b = 190 - t * 90;
      const cloud = Math.sin(x / 37) * Math.cos(y / 23) * 18 + Math.sin((x + y) / 11) * 6;
      r += cloud; g += cloud; b += cloud * 0.6;
      const nz = (Math.random() - 0.5) * 10;
      d[p] = r + nz; d[p + 1] = g + nz; d[p + 2] = b + nz; d[p + 3] = 255;
    }
  }
  return d;
}
const ph = photo();
const phArea = wmMaskArea();
const phDirty = photo();
for (let i = 0; i < W * H; i++) {
  if (!phArea[i]) continue;
  const p = i * 4;
  phDirty[p] += (225 - phDirty[p]) * 0.55;
  phDirty[p + 1] += (225 - phDirty[p + 1]) * 0.55;
  phDirty[p + 2] += (225 - phDirty[p + 2]) * 0.55;
}
// 照片层：也铺一层噪点纹理，检验填充会不会留下死板色块
bmp(phDirty, path.join(outDir, 'shot-5-photo-原图.bmp'));
for (const mode of ['smart', 'blur', 'fade']) {
  const d = phDirty.slice();
  const m2 = phArea.slice();
  api.wmInpaint(d, W, H, m2, mode, { radius: 26, strength: 0.85 });
  bmp(d, path.join(outDir, 'shot-5-photo-' + mode + '.bmp'));
  console.log('照片 ' + mode.padEnd(6) + ' 白纸区口径外，看 shot-5-photo-' + mode + '.bmp');
}

/* ---------- E. 大图性能 ---------- */
const BW = 1600, BH = 1200;
function bigDoc() {
  const d = new Uint8ClampedArray(BW * BH * 4);
  for (let i = 0; i < BW * BH; i++) { const p = i * 4; d[p] = d[p + 1] = 247; d[p + 2] = 245; d[p + 3] = 255; }
  for (let y = 200; y < BH - 100; y += 26) for (let x = 120; x < BW - 120; x++) {
    if ((x % 13) > 9) continue;
    for (let k = 0; k < 7; k++) { const p = ((y + k) * BW + x) * 4; d[p] = 40; d[p + 1] = 40; d[p + 2] = 44; }
  }
  return d;
}
{
  const d = bigDoc();
  // 一笔横跨 1200px、宽 140px 的大涂抹（最坏情况）
  const path = [];
  for (let t = 0; t <= 1; t += 0.01) path.push({ x: 200 + t * 1200, y: 980 - t * 700 });
  const m = new Uint8Array(BW * BH);
  api.wmMaskFromPath(m, BW, BH, path, 140, 0, 0);
  api.wmDilate(m, BW, BH, 2);
  const t0 = Date.now();
  const r = api.wmInpaint(d, BW, BH, m, 'smart', { radius: 140, strength: 0.85 });
  console.log('— 大图（1600×1200，宽 140 的一笔）—');
  console.log('  遮罩 ' + count2(m) + ' 像素 · 深度 ' + r.depth + ' · 耗时 ' + (Date.now() - t0) + 'ms');
}
function count2(m) { let n = 0; for (let i = 0; i < m.length; i++) if (m[i]) n++; return n; }
