/* ======================================================================
   PDF 工具：上传 / 页面管理 / 页面编辑 / 导出
   ====================================================================== */
const PDFTOOL = (function () {
  'use strict';

  const FONT_STACK = '"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC",system-ui,sans-serif';
  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

  let files = [];
  let pages = [];
  let uid = 0;
  let dragUid = null;
  let pendingPt = null;

  const grid = $('#pdfGrid');
  const listEl = $('#pdfFiles');
  const dz = $('#dropzone');
  const editorEl = $('#pdfEditor');
  const stageEl = $('#peStage');
  const canvas = $('#peCanvas');
  const wrap = $('#peWrap');

  const E = {
    page: null, tool: 'select', color: '#e5484d', width: 3, fontSize: 18,
    sel: null, drag: null, hover: null, k: 1, dpr: 1, zoom: 1, base: null, baseScale: 0, sb2: null, tmpCover: null, tmpCovers: null, lockHover: 0
  };

  /* ---------- 引擎 ---------- */
  const workerEl = document.getElementById('pdfWorkerSrc');
  if (window.pdfjsLib && workerEl && workerEl.textContent.trim().length > 100) {
    try {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        URL.createObjectURL(new Blob([workerEl.textContent], { type: 'text/javascript' }));
    } catch (err) { console.warn('pdf worker init failed', err); }
  }

  /* ---------- 上传 ---------- */
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.id = 'pdfFileInput';
  fileInput.accept = 'application/pdf,.pdf';
  fileInput.multiple = true;
  fileInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    const fs = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (fs.length) addFiles(fs);
  });

  function pickFile() {
    if (!window.pdfjsLib) { toast('PDF 引擎未加载，请刷新页面'); return; }
    fileInput.value = '';
    fileInput.click();
  }
  $('#btnAddPdf').addEventListener('click', pickFile);

  async function addFiles(list) {
    if (!window.pdfjsLib) { toast('PDF 引擎未加载，请刷新页面'); return; }
    let added = 0;
    for (const f of list) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') continue;
      try {
        const buf = await f.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let pdf;
        try {
          pdf = await window.pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        } catch (e) {
          if (e && e.name === 'PasswordException') { toast('该 PDF 有密码，暂不支持：' + f.name); continue; }
          throw e;
        }
        const id = ++uid;
        files.push({ id, name: f.name, pdf, bytes, numPages: pdf.numPages, size: bytes.length });
        for (let i = 0; i < pdf.numPages; i++) {
          pages.push({ uid: ++uid, src: id, pageIdx: i, rot: 0, w: 0, h: 0,
            base: null, baseScale: 0, ann: [], hist: [], hi: -1, annVer: 0, _t: null });
        }
        await buildThumbs(id);
        added++;
      } catch (err) {
        console.error(err);
        toast('无法解析：' + f.name);
      }
    }
    renderFiles();
    renderGrid();
    if (added) toast('已添加 ' + added + ' 个文件，共 ' + pages.length + ' 页');
  }

  async function buildThumbs(fileId) {
    const f = files.find(x => x.id === fileId);
    if (!f) return;
    const targets = pages.filter(x => x.src === fileId);
    let done = 0;
    for (const p of targets) {
      try {
        const page = await f.pdf.getPage(p.pageIdx + 1);
        if (!p.w) {
          const v = page.getViewport({ scale: 1 });
          p.w = v.width; p.h = v.height;
        }
        const { dw, dh } = dims(p);
        const ks = Math.min(190 / dw, 270 / dh);
        p.base = await renderBase(page, ks);
        p.baseScale = ks;
        p._t = null;
        if (!p.hist.length) { p.hist = [JSON.stringify(p.ann)]; p.hi = 0; }
      } catch (e) { console.error(e); }
      done++;
      if (targets.length > 3) $('#pdfStat').textContent = '正在渲染缩略图 ' + done + ' / ' + targets.length + '…';
    }
  }

  async function renderBase(page, scale) {
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return c;
  }

  /* ---------- 绘制 ---------- */
  function dims(p) {
    const rot = ((p.rot % 360) + 360) % 360;
    return { rot, dw: rot % 180 === 0 ? p.w : p.h, dh: rot % 180 === 0 ? p.h : p.w };
  }
  function norm(a) {
    let x = a.x1, y = a.y1, w = a.x2 - a.x1, h = a.y2 - a.y1;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    return { x, y, w, h };
  }

  function paintPage(ctx, p, base, k, dpr, showSel) {
    const { rot, dw, dh } = dims(p);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, 0, 0);
    ctx.clearRect(0, 0, dw + 1, dh + 1);
    ctx.save();
    ctx.translate(dw / 2, dh / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.translate(-p.w / 2, -p.h / 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, p.w, p.h);
    if (base) ctx.drawImage(base, 0, 0, p.w, p.h);
    for (const a of p.ann) drawAnn(ctx, a);
    if (showSel && p === E.page && E.tmpCover) drawAnn(ctx, E.tmpCover);
    if (showSel && p === E.page && E.tmpCovers) E.tmpCovers.forEach(c => drawAnn(ctx, c));
    if (showSel && E.hover && p === E.page) {
      const b = itemAabb(E.hover, 2);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.3 / k;
      ctx.strokeStyle = 'rgba(255,138,76,.95)';
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = 'rgba(255,138,76,.12)';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.restore();
    }
    if (showSel && E.sel) drawSel(ctx, E.sel);
    ctx.restore();
  }

  function drawAnn(ctx, a) {
    ctx.save();
    switch (a.type) {
      case 'text': {
        ctx.fillStyle = a.color;
        ctx.textBaseline = a.alpha ? 'alphabetic' : 'top';
        ctx.font = a.size + 'px ' + FONT_STACK;
        const lh = a.lh || 1.25;
        if (a.rot) {
          ctx.translate(a.x, a.y);
          ctx.rotate(a.rot * Math.PI / 180);
          a.lines.forEach((ln, i) => ctx.fillText(ln, 0, i * a.size * lh));
        } else {
          a.lines.forEach((ln, i) => ctx.fillText(ln, a.x, a.y + i * a.size * lh));
        }
        break;
      }
      case 'path': {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        a.pts.forEach((pt, i) => i ? ctx.lineTo(pt[0], pt[1]) : ctx.moveTo(pt[0], pt[1]));
        if (a.pts.length === 1) ctx.lineTo(a.pts[0][0] + 0.2, a.pts[0][1]);
        ctx.stroke();
        break;
      }
      case 'high': {
        const r = norm(a);
        ctx.globalAlpha = 0.38;
        ctx.fillStyle = a.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        break;
      }
      case 'white': {
        const r = norm(a);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(r.x, r.y, r.w, r.h);
        break;
      }
      case 'cover': {
        ctx.translate(a.cx, a.cy);
        if (a.rot) ctx.rotate(a.rot * Math.PI / 180);
        ctx.fillStyle = a.fill || '#ffffff';
        ctx.fillRect(-a.w / 2, -a.h / 2, a.w, a.h);
        break;
      }
      case 'rect': {
        const r = norm(a);
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        break;
      }
      case 'ellipse': {
        const r = norm(a);
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.beginPath();
        ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(0.5, r.w / 2), Math.max(0.5, r.h / 2), 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'line':
      case 'arrow': {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x1, a.y1);
        ctx.lineTo(a.x2, a.y2);
        ctx.stroke();
        if (a.type === 'arrow') {
          const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
          const len = Math.max(7, a.width * 3.4);
          ctx.beginPath();
          ctx.moveTo(a.x2, a.y2);
          ctx.lineTo(a.x2 - Math.cos(ang - 0.42) * len, a.y2 - Math.sin(ang - 0.42) * len);
          ctx.moveTo(a.x2, a.y2);
          ctx.lineTo(a.x2 - Math.cos(ang + 0.42) * len, a.y2 - Math.sin(ang + 0.42) * len);
          ctx.stroke();
        }
        break;
      }
      case 'image': {
        const img = getImage(a.src);
        if (img && img.complete && img.naturalWidth) {
          ctx.drawImage(img, a.x, a.y, a.w, a.h);
        } else {
          ctx.strokeStyle = '#4f8cff';
          ctx.lineWidth = 1;
          ctx.strokeRect(a.x, a.y, a.w, a.h);
        }
        break;
      }
    }
    ctx.restore();
  }

  function drawSel(ctx, a) {
    const b = bbox(a, 3);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#4f8cff';
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.restore();
  }

  /* ---------- 命中测试 ---------- */
  const scratch = document.createElement('canvas').getContext('2d');
  function measure(text, size) {
    scratch.font = size + 'px ' + FONT_STACK;
    return scratch.measureText(text).width;
  }
  function bbox(a, tol) {
    tol = tol || 0;
    if (a.type === 'text') {
      let w = 0;
      a.lines.forEach(l => { w = Math.max(w, measure(l, a.size)); });
      const h = a.lines.length * a.size * (a.lh || 1.25);
      const y0 = a.alpha ? a.y - a.size * 0.86 : a.y;
      if (a.rot) return rotAabb(a.x, y0, w, h, a.rot, tol);
      return { x: a.x - tol, y: y0 - tol, w: w + tol * 2, h: h + tol * 2 };
    }
    if (a.type === 'cover') return coverAabb(a, tol);
    if (a.type === 'path') {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      a.pts.forEach(q => {
        if (q[0] < minx) minx = q[0];
        if (q[0] > maxx) maxx = q[0];
        if (q[1] < miny) miny = q[1];
        if (q[1] > maxy) maxy = q[1];
      });
      const pad = a.width / 2 + 2 + tol;
      return { x: minx - pad, y: miny - pad, w: maxx - minx + pad * 2, h: maxy - miny + pad * 2 };
    }
    if (a.type === 'image') return { x: a.x - tol, y: a.y - tol, w: a.w + tol * 2, h: a.h + tol * 2 };
    const r = norm(a);
    const pad = a.width / 2 + 2 + tol;
    return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
  }
  function hitTest(pt) {
    if (!E.page) return null;
    const tol = 4;
    for (let i = E.page.ann.length - 1; i >= 0; i--) {
      const b = bbox(E.page.ann[i], tol);
      if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) return E.page.ann[i];
    }
    return null;
  }

  /* ---------- 文字层：改字 / 去水印的基础 ----------
     坐标系说明：pdf.js 的 text item 以「基线起点」为局部原点，
     旋转也绕这一点。所以每项记录 px/py（基线起点）、oy（局部矩形上边相对基线的偏移）、
     局部矩形 = [0,w] × [oy, oy+h]。 */
  function mulMat(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];
  }
  function localToPage(it, lx, ly) {
    const a = (it.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return { x: it.px + lx * c - ly * s, y: it.py + lx * s + ly * c };
  }
  function pageToLocal(it, p) {
    const a = (it.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const dx = p.x - it.px, dy = p.y - it.py;
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
  }
  function itemAabb(it, tol) {
    tol = tol || 0;
    const y0 = it.oy, y1 = it.oy + it.h;
    let x0 = Infinity, yy0 = Infinity, x1 = -Infinity, yy1 = -Infinity;
    for (const [lx, ly] of [[0, y0], [it.w, y0], [it.w, y1], [0, y1]]) {
      const q = localToPage(it, lx, ly);
      if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x;
      if (q.y < yy0) yy0 = q.y; if (q.y > yy1) yy1 = q.y;
    }
    return { x: x0 - tol, y: yy0 - tol, w: x1 - x0 + tol * 2, h: yy1 - yy0 + tol * 2 };
  }
  function inItem(it, pt, pad) {
    const l = pageToLocal(it, pt);
    const p = pad || 0;
    return l.x >= -p && l.x <= it.w + p && l.y >= it.oy - p && l.y <= it.oy + it.h + p;
  }
  function pickItem(items, pt, tol) {
    let best = null, area = Infinity;
    const pad = tol == null ? 2 : tol;
    for (const it of items) {
      if (it.__done) continue;
      if (!inItem(it, pt, pad)) continue;
      const a = it.w * it.h;
      if (a < area) { area = a; best = it; }
    }
    return best;
  }

  /* 通用矩形（带旋转，绕自身左上角） */
  function rotAabb(x, y, w, h, rot, tol) {
    tol = tol || 0;
    const a = (rot || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [px, py] of [[0, 0], [w, 0], [w, h], [0, h]]) {
      const X = x + px * c - py * s, Y = y + px * s + py * c;
      if (X < x0) x0 = X; if (X > x1) x1 = X;
      if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
    }
    return { x: x0 - tol, y: y0 - tol, w: x1 - x0 + tol * 2, h: y1 - y0 + tol * 2 };
  }
  function coverAabb(a, tol) {
    tol = tol || 0;
    const r = rotAabb(-a.w / 2, -a.h / 2, a.w, a.h, a.rot || 0, 0);
    return { x: a.cx + r.x - tol, y: a.cy + r.y - tol, w: r.w + tol * 2, h: r.h + tol * 2 };
  }

  async function pageOf(p) {
    const f = files.find(x => x.id === p.src);
    if (!f) return null;
    try { return await f.pdf.getPage(p.pageIdx + 1); } catch (e) { return null; }
  }
  async function ensureDims(p) {
    if (p.w) return p;
    const pg = await pageOf(p);
    if (pg) { const v = pg.getViewport({ scale: 1 }); p.w = v.width; p.h = v.height; }
    return p;
  }
  async function getTextItems(p) {
    if (p.tc) return p.tc;
    await ensureDims(p);
    const pg = await pageOf(p);
    if (!pg) return (p.tc = []);
    let tc = { items: [] };
    try {
      tc = await pg.getTextContent();
    } catch (e) { console.warn('textContent failed', e); }
    const vp = pg.getViewport({ scale: 1 });
    const items = [];
    for (const it of tc.items) {
      const s = it.str;
      if (!s || !s.trim() || !it.transform) continue;
      const tx = mulMat(vp.transform, it.transform);
      const size = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[1], tx[0]) || 10;
      const angle = Math.atan2(tx[1], tx[0]) * 180 / Math.PI;
      let w = it.width || 0;
      if (!(w > 0.5)) {
        // pdf.js 没给宽度时按字符类型估算：中日韩全角按 1 字宽，其余按 0.52
        let est = 0;
        for (const ch of s) est += /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/.test(ch) ? size : size * 0.52;
        w = est || s.length * size * 0.55;
      }
      items.push({
        s, px: tx[4], py: tx[5], w: Math.max(1, w),
        h: size * 1.16, oy: -size * 0.86, size, angle, base: tx[5]
      });
    }
    p.tc = items;
    return items;
  }

  /* ---------- 取色 ---------- */
  const lumOf = c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  function sampleFrom(cv, sc, x, y) {
    if (!cv) return null;
    const px = Math.round(x * sc), py = Math.round(y * sc);
    if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return null;
    try {
      const d = cv.getContext('2d').getImageData(px, py, 1, 1).data;
      return [d[0], d[1], d[2]];
    } catch (e) { return null; }
  }
  function sampleItem(it, cv, sc, padL, padT, padR, padB) {
    const out = [];
    if (!cv) return out;
    const nx = 9, ny = 4;
    const lx0 = -(padL || 0), lx1 = it.w + (padR || 0);
    const ly0 = it.oy - (padT || 0), ly1 = it.oy + it.h + (padB || 0);
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= ny; j++) {
        const lx = lx0 + (lx1 - lx0) * i / nx;
        const ly = ly0 + (ly1 - ly0) * j / ny;
        const q = localToPage(it, lx, ly);
        const c = sampleFrom(cv, sc, q.x, q.y);
        if (c) out.push(c);
      }
    }
    return out;
  }
  async function sampleBaseHi() {
    const p = E.page;
    if (!p) return null;
    if (E.sb2 && E.sb2.p === p) return E.sb2;
    const pg = await pageOf(p);
    if (!pg) return null;
    try {
      const cv = await renderBase(pg, 2);
      E.sb2 = { p, cv, sc: 2 };
      return E.sb2;
    } catch (e) { return null; }
  }
  function bgFillOf(it, cv, sc) {
    const pad = Math.max(2, it.size * 0.6);
    const sam = sampleItem(it, cv, sc, pad, pad, pad, pad);
    if (!sam.length) return '#ffffff';
    let best = sam[0], bl = -1;
    for (const c of sam) { const l = lumOf(c); if (l > bl) { bl = l; best = c; } }
    return rgbToHex(best[0], best[1], best[2]);
  }
  function textColorOf(it, cv, sc) {
    const pad = Math.max(1, it.size * 0.08);
    const sam = sampleItem(it, cv, sc, pad, pad, pad, pad);
    if (!sam.length) return '#17171a';
    const q = sam.slice().sort((a, b) => lumOf(a) - lumOf(b));
    const take = Math.max(1, Math.round(q.length * 0.06));
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < take; i++) { r += q[i][0]; g += q[i][1]; b += q[i][2]; }
    const c = [r / take, g / take, b / take];
    const l = lumOf(c);
    const spread = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
    // 中性深色（黑/深灰）统一压到近黑，避免抗锯齿把字冲淡
    if (l < 130 && spread < 28) return '#17171a';
    if (l > 178) return '#17171a';
    return rgbToHex(Math.round(c[0]), Math.round(c[1]), Math.round(c[2]));
  }

  /* ---------- 遮盖块（取页面底色铺一层，视觉上等于擦掉） ---------- */
  function makeCover(it, cv, sc) {
    const pad = Math.max(1, it.size * 0.07);
    const lx0 = -pad, ly0 = it.oy - pad;
    const w = it.w + pad * 2, h = it.h + pad * 1.1;
    const a = (it.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const clx = lx0 + w / 2, cly = ly0 + h / 2;
    return {
      type: 'cover',
      cx: it.px + clx * c - cly * s,
      cy: it.py + clx * s + cly * c,
      w, h, rot: it.angle || 0,
      fill: bgFillOf(it, cv, sc)
    };
  }

  function normStr(s) { return String(s).replace(/\s+/g, ' ').trim(); }
  function itemKey(it) {
    return Math.round(it.px) + '|' + Math.round(it.py) + '|' + Math.round(it.size);
  }
  function groupRuns(list) {
    if (!list.length) return [];
    const arr = list.slice().sort((a, b) => (a.base - b.base) || (a.px - b.px));
    const runs = [];
    let cur = null;
    for (const it of arr) {
      if (cur) {
        const a = (cur.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        const dx = it.px - cur.px, dy = it.py - cur.py;
        const along = dx * c + dy * s;
        const perp = -dx * s + dy * c;
        const same = Math.abs(perp) < it.size * 0.45 &&
          Math.abs(it.size - cur.size) < Math.max(1, it.size * 0.25) &&
          Math.abs((it.angle || 0) - (cur.angle || 0)) < 4 &&
          along > -2 && (along - cur.w) < it.size * 0.75;
        if (same) { cur.w = along + it.w; continue; }
      }
      cur = { px: it.px, py: it.py, w: it.w, h: it.h, oy: it.oy,
        size: it.size, angle: it.angle, base: it.base };
      runs.push(cur);
    }
    return runs;
  }
  // 把同一基线上相邻的文字块合成「一行」，点哪里改一整行
  function lineRunOf(items, hit) {
    const a = (hit.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const along = x => (x.px - hit.px) * c + (x.py - hit.py) * s;
    const same = items.filter(x => {
      if (x.__done && x !== hit) return false;
      if (Math.abs((x.angle || 0) - (hit.angle || 0)) > 3) return false;
      if (Math.abs(x.size - hit.size) > 1.6) return false;
      const perp = (hit.px - x.px) * s - (hit.py - x.py) * c;
      return Math.abs(perp) < hit.size * 0.45;
    });
    same.sort((m, n) => along(m) - along(n));
    let i0 = same.indexOf(hit);
    if (i0 < 0) return { run: hit, text: hit.s };
    let L = i0, R = i0;
    while (L > 0 && along(same[L]) - (along(same[L - 1]) + same[L - 1].w) <= hit.size * 1.0) L--;
    while (R < same.length - 1 && along(same[R + 1]) - (along(same[R]) + same[R].w) <= hit.size * 1.0) R++;
    const seg = same.slice(L, R + 1);
    let text = '';
    for (const x of seg) {
      const t = x.s;
      if (text && !/\s$/.test(text) && !/^\s/.test(t)) text += ' ';
      text += t;
    }
    const first = seg[0], last = seg[seg.length - 1];
    const run = {
      px: first.px, py: first.py,
      w: along(last) + last.w - along(first),
      h: hit.h, oy: hit.oy, size: hit.size, angle: hit.angle, base: hit.base
    };
    return { run, text: text.replace(/[ \t]+/g, ' ').trim(), seg };
  }
  // 把「顶到右边距被折行」的续行也算进同一段，避免只改半行、后半句残留
  function paraRun(items, hit, pageW) {
    const out = [lineRunOf(items, hit)];
    for (let g = 0; g < 6; g++) {
      const last = out[out.length - 1].run;
      const avail = pageW - last.px - 40;
      if (avail <= 0 || last.w < avail * 0.86) break;      // 没顶到右边界 → 不是折行
      const cands = items.filter(x => !x.__done
        && (x.py - last.py) > last.size * 0.85
        && (x.py - last.py) < last.size * 2.1
        && Math.abs(x.size - last.size) < 1.2
        && Math.abs((x.angle || 0) - (last.angle || 0)) < 3);
      if (!cands.length) break;
      cands.sort((a, b) => (a.py - b.py) || (a.px - b.px));
      const start = cands[0];
      if (Math.abs(start.px - last.px) > 3) break;          // 缩进不同，判为另一段
      out.push(lineRunOf(items, start));
    }
    return out;
  }
  function clip(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  /* ---------- 坐标映射 ---------- */
  function toPage(e) {
    const p = E.page;
    const r = canvas.getBoundingClientRect();
    const { rot, dw, dh } = dims(p);
    const cx = (e.clientX - r.left) / E.k - dw / 2;
    const cy = (e.clientY - r.top) / E.k - dh / 2;
    const a = -rot * Math.PI / 180;
    return {
      x: cx * Math.cos(a) - cy * Math.sin(a) + p.w / 2,
      y: cx * Math.sin(a) + cy * Math.cos(a) + p.h / 2
    };
  }
  function pageToCss(x, y) {
    const p = E.page;
    const { rot, dw, dh } = dims(p);
    const px = x - p.w / 2, py = y - p.h / 2;
    const a = rot * Math.PI / 180;
    return {
      x: (px * Math.cos(a) - py * Math.sin(a) + dw / 2) * E.k,
      y: (px * Math.sin(a) + py * Math.cos(a) + dh / 2) * E.k
    };
  }

  /* ---------- 编辑器：布局与绘制 ---------- */
  async function openEditor(p) {
    if (!p) return;
    E.page = p;
    E.sel = null;
    E.drag = null;
    E.hover = null;
    E.base = null;
    E.baseScale = 0;
    E.sb2 = null;
    E.tmpCover = null;
    E.zoom = 1;
    if (!p.hist.length) { p.hist = [JSON.stringify(p.ann)]; p.hi = 0; }
    if (!p.w) {
      const f = files.find(x => x.id === p.src);
      try {
        const pg = await f.pdf.getPage(p.pageIdx + 1);
        const v = pg.getViewport({ scale: 1 });
        p.w = v.width; p.h = v.height;
      } catch (e) { console.error(e); }
    }
    editorEl.classList.add('on');
    // 每次进入编辑器都回到「选择」，并预热文字层，让「双击原文改字」立即可用
    setPeTool('select', true);
    if (!p.tc) setTimeout(() => { if (E.page === p) getTextItems(p).then(() => { if (E.page === p) paintEditor(); }); }, 60);
    updatePeInfo();
    await nextFrame();
    await nextFrame();
    layoutEditor();
  }

  let zoomTimer = 0;
  function layoutEditor(fast) {
    const p = E.page;
    if (!p) return;
    const { dw, dh } = dims(p);
    const r = stageEl.getBoundingClientRect();
    const availW = Math.max(220, r.width - 80);
    const availH = Math.max(220, r.height - 80);
    const fit = Math.min(availW / dw, availH / dh, 2.4);
    // 用户缩放只作用于画布，顶栏与工具栏不受影响
    E.k = Math.min(fit * E.zoom, 4);
    // 放大到一定程度后不再叠加设备像素比，避免画布内存爆掉
    E.dpr = E.k > 1.8 ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(dw * E.k * E.dpr));
    canvas.height = Math.max(1, Math.round(dh * E.k * E.dpr));
    canvas.style.width = (dw * E.k) + 'px';
    canvas.style.height = (dh * E.k) + 'px';
    updateZoomLabel();
    if (fast) {
      // 连续缩放时先用现有底图重绘，稳定后再按新比例重渲染，避免卡顿
      paintEditor();
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(() => { ensureBase().then(paintEditor); }, 200);
    } else {
      ensureBase().then(paintEditor);
    }
  }

  function setZoom(z) {
    E.zoom = Math.max(0.3, Math.min(5, z));
    layoutEditor(true);
  }

  function updateZoomLabel() {
    const el = $('#peZoomV');
    if (el) el.textContent = Math.round(E.zoom * 100) + '%';
  }

  async function ensureBase(force) {
    const p = E.page;
    if (!p) return;
    const need = E.k * E.dpr;
    if (!force && E.base && E.baseScale >= need - 0.02) return;
    const f = files.find(x => x.id === p.src);
    if (!f) return;
    try {
      E.baseScale = Math.max(need, 1);
      const page = await f.pdf.getPage(p.pageIdx + 1);
      E.base = await renderBase(page, E.baseScale);
    } catch (e) { console.error(e); }
  }

  function paintEditor() {
    if (!E.page) return;
    paintPage(canvas.getContext('2d'), E.page, E.base, E.k, E.dpr, true);
    updatePeBtns();
  }

  function updatePeInfo() {
    const p = E.page;
    if (!p) return;
    const idx = pages.findIndex(x => x.uid === p.uid);
    const f = files.find(x => x.id === p.src);
    $('#peInfo').innerHTML = '<b>' + (idx + 1) + '</b> / ' + pages.length + ' 页 · ' + esc(f ? f.name : '');
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function updatePeBtns() {
    const p = E.page;
    $('#peUndo').disabled = !p || p.hi <= 0;
    $('#peRedo').disabled = !p || p.hi >= p.hist.length - 1;
    $('#peDelSel').disabled = !E.sel;
  }

  /* ---------- 编辑器：历史 ---------- */
  function commit(p, label) {
    p.hist = p.hist.slice(0, p.hi + 1);
    p.hist.push(JSON.stringify(p.ann));
    if (p.hist.length > 40) p.hist.shift();
    p.hi = p.hist.length - 1;
    p.annVer++;
    p._t = null;
    updatePeBtns();
  }
  function undoPe() {
    const p = E.page;
    if (!p || p.hi <= 0) return;
    p.hi--;
    p.ann = JSON.parse(p.hist[p.hi]);
    E.sel = null;
    p.annVer++;
    p._t = null;
    paintEditor();
  }
  function redoPe() {
    const p = E.page;
    if (!p || p.hi >= p.hist.length - 1) return;
    p.hi++;
    p.ann = JSON.parse(p.hist[p.hi]);
    E.sel = null;
    p.annVer++;
    p._t = null;
    paintEditor();
  }

  /* ---------- 编辑器：指针 ---------- */
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('dblclick', e => {
    if (!E.page) return;
    if (document.querySelector('.pe-text')) return;
    const pt = toPage(e);
    const hit = hitTest(pt);
    if (hit && hit.type === 'text') { E.sel = hit; openTextInput(pt, hit); return; }
    if (hit) return;
    if (E.tool === 'retouch' || E.tool === 'wm') return;   // 这两个工具单击已处理
    if (E.tool === 'draw' || E.tool === 'high') return;
    E.sel = null;
    retouchAt(pt, true);                                    // 双击原文 → 改字（点空不打扰）
  });

  function onDown(e) {
    if (e.button !== 0 || !E.page) return;
    const p = E.page;
    const pt = toPage(e);
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    const t = E.tool;

    if (t === 'select') {
      const hit = hitTest(pt);
      E.sel = hit || null;
      if (hit) E.drag = { mode: 'move', ann: hit, orig: JSON.parse(JSON.stringify(hit)), start: pt, moved: false };
      paintEditor();
      return;
    }
    if (t === 'erase') {
      const hit = hitTest(pt);
      if (hit) {
        p.ann.splice(p.ann.indexOf(hit), 1);
        E.sel = null;
        commit(p, '删除元素');
        paintEditor();
      }
      return;
    }
    if (t === 'retouch') { e.preventDefault(); E.hover = null; retouchAt(pt); return; }
    if (t === 'wm') { e.preventDefault(); E.hover = null; removeWmAt(pt); return; }
    if (t === 'text') {
      e.preventDefault();
      requestAnimationFrame(() => openTextInput(pt, null));
      return;
    }
    if (t === 'image') { e.preventDefault(); pickImage(pt); return; }

    let ann;
    if (t === 'draw') ann = { type: 'path', pts: [[pt.x, pt.y]], color: E.color, width: E.width };
    else ann = { type: t, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, color: E.color, width: E.width };
    p.ann.push(ann);
    E.drag = { mode: 'new', ann, start: pt };
    paintEditor();
  }

  function onMove(e) {
    if (!E.page) return;
    if (!E.drag) {
      if (E.tool === 'retouch' || E.tool === 'wm') updateHover(toPage(e));
      else if (E.tool === 'select') hoverText(toPage(e));
      return;
    }
    const pt = toPage(e);
    const d = E.drag, a = d.ann;
    if (d.mode === 'new') {
      if (a.type === 'path') {
        const last = a.pts[a.pts.length - 1];
        if (Math.hypot(pt.x - last[0], pt.y - last[1]) > 1.2 / E.k) a.pts.push([pt.x, pt.y]);
      } else {
        a.x2 = pt.x; a.y2 = pt.y;
      }
    } else {
      const dx = pt.x - d.start.x, dy = pt.y - d.start.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.4) return;
      d.moved = true;
      moveAnn(a, d.orig, dx, dy);
    }
    paintEditor();
  }

  function onUp() {
    if (!E.drag) return;
    const d = E.drag, p = E.page;
    E.drag = null;
    if (d.mode === 'new') {
      if (d.ann.type !== 'path') {
        const r = norm(d.ann);
        if (Math.abs(r.w) < 2 && Math.abs(r.h) < 2) {
          p.ann.pop();
          paintEditor();
          return;
        }
      }
      commit(p, '添加标注');
    } else if (d.moved) {
      commit(p, '移动元素');
    }
    paintEditor();
  }

  function moveAnn(a, orig, dx, dy) {
    if (a.type === 'path') a.pts = orig.pts.map(q => [q[0] + dx, q[1] + dy]);
    else if (a.type === 'cover') { a.cx = orig.cx + dx; a.cy = orig.cy + dy; }
    else if (a.type === 'text' || a.type === 'image') { a.x = orig.x + dx; a.y = orig.y + dy; }
    else { a.x1 = orig.x1 + dx; a.y1 = orig.y1 + dy; a.x2 = orig.x2 + dx; a.y2 = orig.y2 + dy; }
  }

  /* ---------- 改字 / 去水印 ---------- */
  function updateHover(pt) {
    const p = E.page;
    if (!p || !p.tc) { if (E.hover) { E.hover = null; paintEditor(); } return; }
    const it = pickItem(p.tc, pt);
    if (it !== E.hover) { E.hover = it; paintEditor(); }
  }
  canvas.addEventListener('pointerleave', () => {
    if (E.hover) { E.hover = null; paintEditor(); }
  });

  // 选择工具下：鼠标停在一行原文上就高亮它，提示「双击修改」
  function hoverText(pt) {
    const p = E.page;
    if (!p) return;
    if (E.lockHover && Date.now() < E.lockHover) return;
    if (!p.tc) { if (E.hover) { E.hover = null; canvas.style.cursor = 'default'; setHint(hintBase); paintEditor(); } return; }
    const ann = hitTest(pt);
    const it = ann ? null : pickItem(p.tc, pt, 3);
    if (it !== E.hover) {
      E.hover = it;
      canvas.style.cursor = it ? 'text' : 'default';
      setHint(it ? '双击即可修改这一行：' + clip(normStr(it.s), 26) : hintBase);
      paintEditor();
    }
  }

  async function prefetchText() {
    const p = E.page;
    if (!p || p.tc) return;
    $('#peHint').textContent = '正在读取文字层…';
    await getTextItems(p);
    if (E.page === p) { setPeTool(E.tool, true); paintEditor(); }
  }

  async function retouchAt(pt, quiet) {
    const p = E.page;
    if (!p) return;
    const items = await getTextItems(p);
    if (!items.length) {
      if (!quiet) toast('这页没有文字层（多半是扫描件/图片型 PDF），无法直接改字。可以先用「白块遮盖」涂掉原文，再用「文字」写上去');
      return;
    }
    const it = pickItem(items, pt, 4);
    if (!it) {
      if (!quiet) toast('没点到文字上。请对准某一行字的中间点一下；要新增文字请用「文字」工具');
      return;
    }
    const lrs = paraRun(items, it, p.w);
    const run = lrs[0].run;
    const key = itemKey(run);
    const prev = p.ann.find(a => a.__k === key && a.type === 'text');
    const hi = await sampleBaseHi();
    const color = prev ? prev.color : textColorOf(run, hi && hi.cv, hi && hi.sc);
    const lh = lrs.length > 1
      ? Math.min(2.4, Math.max(1.05, Math.abs(lrs[1].run.py - lrs[0].run.py) / run.size))
      : 1.25;
    const text = prev ? prev.lines.join('\n') : lrs.map(x => x.text).join('\n');
    const covs = lrs.map(x => makeCover(x.run, hi && hi.cv, hi && hi.sc));
    E.sel = null;
    E.hover = null;
    E.tmpCover = covs.length === 1 ? covs[0] : null;   // 单行用整块预览，多行逐行预览
    E.tmpCovers = covs.length > 1 ? covs : null;
    paintEditor();
    openTextEditor({
      x: run.px, y: run.py, size: run.size, color, rot: run.angle, alpha: true, text,
      lh, bg: covs[0].fill,
      tip: covs.length > 1 ? '改整段中：Enter 保存 · Esc 取消' : '改字中：Enter 保存 · Esc 取消 · 留空=删除',
      onCancel: () => { E.tmpCover = null; E.tmpCovers = null; paintEditor(); },
      onDone: txt => {
        E.tmpCover = null;
        E.tmpCovers = null;
        p.ann = p.ann.filter(a => a.__k !== key);
        covs.forEach(c => { c.__k = key; p.ann.push(c); });
        if (txt.trim()) {
          p.ann.push({ type: 'text', x: run.px, y: run.py, lines: txt.split('\n'),
            size: run.size, color, rot: run.angle, alpha: true, lh, __k: key });
        }
        lrs.forEach(l => (l.seg || []).forEach(x => { x.__done = true; }));
        E.hover = null;
        E.lockHover = Date.now() + 700;
        commit(p, '改字');
        paintEditor();
        toast(txt.trim() ? '已替换为「' + clip(txt.replace(/\n/g, ' '), 14) + '」' : '已删除这段文字');
      }
    });
  }

  async function removeWmAt(pt) {
    const p = E.page;
    if (!p) return;
    const items = await getTextItems(p);
    const it = pickItem(items, pt);
    if (!it) {
      toast('这里没有文字水印；图片型水印请用「白块遮盖」框住，或点顶栏「智能去水印」');
      return;
    }
    const key = normStr(it.s);
    const same = items.filter(x => normStr(x.s) === key);
    const runs = groupRuns(same);
    runs.forEach(r => p.ann.push(makeCover(r, E.base, E.baseScale)));
    commit(p, '去水印');
    paintEditor();
    toast('已抹掉 ' + runs.length + ' 处「' + clip(key, 12) + '」；每页都有的同类水印请用「智能去水印」');
  }

  /* ---------- 文字 ---------- */
  function openTextEditor(o) {
    document.querySelectorAll('.pe-text').forEach(n => n.remove());
    const p = E.page;
    if (!p) return;
    const { rot } = dims(p);
    const total = rot + (o.rot || 0);
    const css = pageToCss(o.x, o.y + (o.alpha ? -o.size * 0.86 : 0));
    const d = document.createElement('div');
    d.className = 'pe-text';
    d.contentEditable = 'true';
    d.spellcheck = false;
    d.style.left = css.x + 'px';
    d.style.top = css.y + 'px';
    d.style.font = (o.size * E.k) + 'px/' + (o.lh || 1.25) + ' ' + FONT_STACK;
    d.style.color = o.color;
    if (o.bg) d.style.background = o.bg;   // 彩色/扫描件底纹上也让输入框融进纸面
    if (total) d.style.transform = 'rotate(' + total + 'deg)';
    d.textContent = o.text || '';
    wrap.appendChild(d);
    const tip = document.createElement('div');
    tip.className = 'pe-edit-tip';
    tip.textContent = o.tip || 'Enter 保存 · Esc 取消';
    tip.style.left = css.x + 'px';
    tip.style.top = Math.max(2, css.y - 28) + 'px';
    wrap.appendChild(tip);
    try { d.focus({ preventScroll: true }); } catch (err) { d.focus(); }
    const rg = document.createRange();
    rg.selectNodeContents(d);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(rg);

    let done = false;
    const finish = keep => {
      if (done) return;
      done = true;
      const txt = keep ? d.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, '') : null;
      d.remove();
      tip.remove();
      if (keep && o.onDone) o.onDone(txt);
      else { if (o.onCancel) o.onCancel(); paintEditor(); }
    };
    d.addEventListener('blur', () => finish(true));
    d.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      if (ev.key === 'Tab') { ev.preventDefault(); finish(true); }
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); d.blur(); }
    });
  }

  function openTextInput(pt, existing) {
    const p = E.page;
    if (!p) return;
    const size = existing ? existing.size : E.fontSize;
    const col = existing ? existing.color : E.color;
    const x = existing ? existing.x : pt.x;
    const y = existing ? existing.y : pt.y;
    openTextEditor({
      x, y, size, color: col,
      rot: existing ? (existing.rot || 0) : 0,
      text: existing ? existing.lines.join('\n') : '',
      onDone: txt => {
        if (existing) {
          if (!txt.trim()) {
            const i = p.ann.indexOf(existing);
            if (i >= 0) p.ann.splice(i, 1);
            commit(p, '删除文字');
          } else {
            existing.lines = txt.split('\n');
            commit(p, '编辑文字');
          }
        } else if (txt.trim()) {
          p.ann.push({ type: 'text', x, y, lines: txt.split('\n'), size, color: col });
          commit(p, '添加文字');
        }
        paintEditor();
      }
    });
  }

  /* ---------- 图片 ---------- */
  const imgCache = new Map();
  function getImage(src) {
    let im = imgCache.get(src);
    if (!im) {
      im = new Image();
      im.onload = () => { if (E.page) paintEditor(); };
      im.src = src;
      imgCache.set(src, im);
    }
    return im;
  }
  function readAsDataURL(file) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = rej;
      fr.readAsDataURL(file);
    });
  }
  const imgInput = document.createElement('input');
  imgInput.type = 'file';
  imgInput.accept = 'image/png,image/jpeg,image/webp';
  imgInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(imgInput);
  imgInput.addEventListener('change', async () => {
    const f = imgInput.files && imgInput.files[0];
    imgInput.value = '';
    if (!f || !E.page) return;
    try {
      const url = await readAsDataURL(f);
      const im = getImage(url);
      if (!im.complete) await new Promise(r => { im.onload = r; });
      const p = E.page;
      const maxW = p.w * 0.5, maxH = p.h * 0.35;
      const s = Math.min(1, maxW / im.naturalWidth, maxH / im.naturalHeight);
      const w = im.naturalWidth * s, h = im.naturalHeight * s;
      const pt = pendingPt || { x: p.w / 2, y: p.h / 2 };
      p.ann.push({ type: 'image', src: url, x: pt.x - w / 2, y: pt.y - h / 2, w, h });
      commit(p, '插入图片');
      paintEditor();
    } catch (err) { console.error(err); toast('图片读取失败'); }
  });
  function pickImage(pt) {
    if (!E.page) return;
    pendingPt = pt;
    imgInput.value = '';
    imgInput.click();
  }

  /* ---------- 编辑器：工具栏 ---------- */
  $$('.pe-tool').forEach(b => b.addEventListener('click', () => setPeTool(b.dataset.pe)));

  const PE_HINTS = {
    select: '双击页面上的原文即可直接改字；也可以拖动已添加的元素',
    text: '点页面任意位置输入文字，Enter 确认，Shift+Enter 换行',
    retouch: '点任意一行原文即可改字：原文先被盖掉，输入新字后回车生效；留空等于删除',
    wm: '把鼠标移到水印上会高亮，点一下就抹掉（本页同类一起抹）；整份文件的水印用顶栏「智能去水印」',
    draw: '按住拖动即可手写，适合签名、圈画',
    high: '拖出矩形做荧光高亮',
    rect: '拖出矩形框', ellipse: '拖出椭圆框', line: '拖出直线', arrow: '拖出箭头',
    white: '拖出白块覆盖原文（涂改），图片型水印也用它框住',
    image: '点击要放图片的位置，再选择图片文件',
    erase: '点击元素即可删除'
  };
  let hintBase = '';
  function setHint(txt) {
    const el = $('#peHint');
    if (el && el.textContent !== txt) el.textContent = txt;
  }
  function setPeTool(t, silent) {
    E.tool = t;
    $$('.pe-tool').forEach(b => b.classList.toggle('active', b.dataset.pe === t));
    hintBase = PE_HINTS[t] || '';
    $('#peHint').textContent = hintBase;
    canvas.style.cursor = t === 'select' ? 'default'
      : (t === 'text' || t === 'retouch') ? 'text'
      : (t === 'wm' || t === 'erase') ? 'pointer' : 'crosshair';
    if (t === 'select') { E.tmpCover = null; E.tmpCovers = null; }
    $('#peFontLab').style.opacity = t === 'text' ? '1' : '.45';
    if (t !== 'select' && t !== 'erase') E.sel = null;
    if (t === 'retouch' || t === 'wm') prefetchText();
    else E.hover = null;
    if (!silent) paintEditor();
  }

  $('#peColor').addEventListener('input', e => { E.color = e.target.value; });
  $('#peColor').addEventListener('change', () => {
    if (E.sel && E.sel.color) { E.sel.color = E.color; commit(E.page, '改颜色'); paintEditor(); }
  });
  $('#peWidth').addEventListener('input', e => {
    E.width = +e.target.value;
    $('#peWidthV').textContent = E.width;
  });
  $('#peWidth').addEventListener('change', () => {
    if (E.sel && E.sel.type !== 'text' && E.sel.type !== 'image') {
      E.sel.width = E.width;
      commit(E.page, '改粗细');
      paintEditor();
    }
  });
  $('#peFont').addEventListener('input', e => {
    E.fontSize = +e.target.value;
    $('#peFontV').textContent = E.fontSize;
  });
  $('#peFont').addEventListener('change', () => {
    if (E.sel && E.sel.type === 'text') {
      E.sel.size = E.fontSize;
      commit(E.page, '改字号');
      paintEditor();
    }
  });

  $('#peUndo').addEventListener('click', undoPe);
  $('#peRedo').addEventListener('click', redoPe);
  $('#peDelSel').addEventListener('click', () => {
    if (!E.sel || !E.page) return;
    const i = E.page.ann.indexOf(E.sel);
    if (i >= 0) {
      E.page.ann.splice(i, 1);
      E.sel = null;
      commit(E.page, '删除元素');
      paintEditor();
    }
  });
  $('#peClearPage').addEventListener('click', () => {
    if (!E.page || !E.page.ann.length) { toast('本页还没有标注'); return; }
    const m = openModal('清除本页标注？',
      '<p style="margin:0;font-size:13px;line-height:1.7;color:#c2c2cf">将删除第 ' +
      (pages.findIndex(x => x.uid === E.page.uid) + 1) + ' 页上全部手写、文字、图形与图片，页面本身不受影响。</p>',
      '<button class="btn ghost" data-close>取消</button><button class="btn danger" id="clrPe">清除</button>');
    m.querySelector('#clrPe').addEventListener('click', () => {
      E.page.ann = [];
      E.sel = null;
      commit(E.page, '清除标注');
      paintEditor();
      closeModal();
    });
  });

  $('#peRotL').addEventListener('click', () => rotatePage(E.page, -90));
  $('#peRotR').addEventListener('click', () => rotatePage(E.page, 90));

  /* ---------- 画布缩放（只缩放文件，界面不动） ---------- */
  $('#peZoomIn').addEventListener('click', () => setZoom(E.zoom * 1.15));
  $('#peZoomOut').addEventListener('click', () => setZoom(E.zoom / 1.15));
  $('#peZoomV').addEventListener('click', () => setZoom(1));
  stageEl.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(E.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
  }, { passive: false });
  function rotatePage(p, deg) {
    if (!p) return;
    p.rot = ((p.rot + deg) % 360 + 360) % 360;
    p._t = null;
    p.annVer++;
    if (E.page === p) { E.sel = null; layoutEditor(); }
    if (E.hist && p.hist.length) { /* 旋转不改变标注，不写历史 */ }
  }

  $('#pePrev').addEventListener('click', () => navPage(-1));
  $('#peNext').addEventListener('click', () => navPage(1));
  function navPage(d) {
    const i = pages.findIndex(x => x.uid === (E.page && E.page.uid));
    const t = pages[i + d];
    if (t) openEditor(t);
    else toast(d > 0 ? '已经是最后一页' : '已经是第一页');
  }

  $('#peDone').addEventListener('click', closeEditor);
  $('#peBack').addEventListener('click', closeEditor);
  function closeEditor() {
    editorEl.classList.remove('on');
    E.page = null;
    E.sel = null;
    E.hover = null;
    E.base = null;
    E.sb2 = null;
    document.querySelectorAll('.pe-text').forEach(n => n.remove());
    renderGrid();
  }

  window.addEventListener('resize', () => {
    if (editorEl.classList.contains('on')) layoutEditor();
  });

  document.addEventListener('keydown', e => {
    if (!editorEl.classList.contains('on')) return;
    const t = e.target;
    if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redoPe() : undoPe(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redoPe(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (E.sel) { e.preventDefault(); $('#peDelSel').click(); }
      return;
    }
    if (e.key === 'Escape') { closeEditor(); return; }
    const map = { v: 'select', t: 'text', e: 'retouch', q: 'wm', b: 'draw', h: 'high', r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', w: 'white', i: 'image', x: 'erase' };
    if (!e.ctrlKey && !e.metaKey && map[k]) { e.preventDefault(); setPeTool(map[k]); }
  });

  /* ---------- 页面列表 ---------- */
  function thumbOf(p) {
    const key = p.rot + '|' + p.annVer;
    if (p._t && p._tKey === key) return p._t;
    if (!p.base) return null;
    const { dw, dh } = dims(p);
    const ks = p.baseScale;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(dw * ks));
    c.height = Math.max(1, Math.round(dh * ks));
    paintPage(c.getContext('2d'), p, p.base, ks, 1, false);
    p._t = c;
    p._tKey = key;
    return c;
  }

  function fmtSize(n) {
    if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function shortName(p) {
    const f = files.find(x => x.id === p.src);
    return f ? f.name.replace(/\.pdf$/i, '') : '';
  }

  function renderFiles() {
    listEl.innerHTML = '';
    $('#pdfFileCount').textContent = files.length ? files.length + ' 个' : '';
    if (!files.length) return;
    files.forEach(f => {
      const row = document.createElement('div');
      row.className = 'file-item';
      row.innerHTML = '<div class="fi-main"><div class="fi-name" title="' + esc(f.name) + '">' + esc(f.name) + '</div>' +
        '<div class="fi-sub">' + f.numPages + ' 页 · ' + fmtSize(f.size) + '</div></div>';
      const rm = document.createElement('button');
      rm.className = 'rm';
      rm.title = '移除该文件';
      rm.innerHTML = '<svg class="ico" viewBox="0 0 24 24" style="width:13px;height:13px"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      rm.addEventListener('click', () => removeFile(f.id));
      row.appendChild(rm);
      listEl.appendChild(row);
    });
  }

  function removeFile(id) {
    pages = pages.filter(p => p.src !== id);
    const f = files.find(x => x.id === id);
    files = files.filter(x => x.id !== id);
    if (f && f.pdf && f.pdf.destroy) { try { f.pdf.destroy(); } catch (e) {} }
    if (E.page && E.page.src === id) closeEditor();
    renderFiles();
    renderGrid();
  }

  function renderEmpty() {
    const card = document.createElement('div');
    card.className = 'upload-card';
    card.innerHTML =
      '<div class="up-ico"><svg class="ico" viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 18v-5M9.5 15.5 12 13l2.5 2.5"/></svg></div>' +
      '<b>上传 PDF，或直接把文件拖进来</b>' +
      '<span class="btn primary">选择 PDF 文件</span>';
    card.addEventListener('click', pickFile);
    grid.appendChild(card);
  }

  function renderGrid() {
    grid.innerHTML = '';
    $('#pdfStat').textContent = pages.length
      ? '共 ' + pages.length + ' 页 · ' + files.length + ' 个文件 · 拖动缩略图排序，点缩略图进入编辑'
      : '尚未添加文件';
    $('#pdfPageCount').textContent = pages.length + ' 页';
    $('#pdfSizeInfo').textContent = files.length ? files.length + ' 个文件' : '';

    if (!pages.length) { renderEmpty(); return; }

    pages.forEach((p, i) => {
      const card = document.createElement('div');
      card.className = 'page-card';
      card.draggable = true;
      card.dataset.uid = p.uid;
      card.title = '点击编辑这一页';

      if (p.ann.length) {
        const b = document.createElement('span');
        b.className = 'badge';
        b.textContent = '已标注 ' + p.ann.length;
        card.appendChild(b);
      }

      const box = document.createElement('div');
      box.className = 'thumbbox';
      const th = thumbOf(p);
      if (th) box.appendChild(th);
      else box.innerHTML = '<span class="hint" style="padding:30px 0">渲染中…</span>';
      box.addEventListener('click', () => openEditor(p));

      const bar = document.createElement('div');
      bar.className = 'pbar';
      const num = document.createElement('div');
      num.className = 'pnum';
      num.textContent = (i + 1) + ' · ' + shortName(p);
      num.title = shortName(p) + ' · 原第 ' + (p.pageIdx + 1) + ' 页';

      const mk = (title, svg, fn, cls) => {
        const b = document.createElement('button');
        b.className = 'pbtn' + (cls ? ' ' + cls : '');
        b.title = title;
        b.innerHTML = '<svg class="ico" viewBox="0 0 24 24">' + svg + '</svg>';
        b.addEventListener('click', e => { e.stopPropagation(); fn(); });
        return b;
      };

      const edit = mk('编辑这一页',
        '<path d="M15.5 4.5 19.5 8.5 10 18H6v-4z"/><path d="M4 21h16"/>',
        () => openEditor(p), 'edit');
      const rotL = mk('左转 90°',
        '<path d="M9 14 4 9l5-5"/><path d="M4 9h8.5a6.5 6.5 0 0 1 0 13H9"/>',
        () => rotatePage(p, -90));
      const rotR = mk('右转 90°',
        '<path d="m15 14 5-5-5-5"/><path d="M20 9h-8.5a6.5 6.5 0 0 0 0 13H15"/>',
        () => rotatePage(p, 90));
      const del = mk('删除本页',
        '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
        () => { pages = pages.filter(x => x.uid !== p.uid); renderGrid(); toast('已删除 1 页'); }, 'del');

      bar.append(num, edit, rotL, rotR, del);
      card.append(box, bar);

      card.addEventListener('dragstart', e => {
        dragUid = p.uid;
        card.classList.add('dragging');
        try { e.dataTransfer.setData('text/plain', String(p.uid)); e.dataTransfer.effectAllowed = 'move'; } catch (er) {}
      });
      card.addEventListener('dragend', () => { card.classList.remove('dragging'); dragUid = null; });
      card.addEventListener('dragover', e => { if (dragUid) { e.preventDefault(); card.classList.add('over'); } });
      card.addEventListener('dragleave', () => card.classList.remove('over'));
      card.addEventListener('drop', e => {
        e.preventDefault();
        card.classList.remove('over');
        if (!dragUid) return;
        const from = pages.findIndex(x => x.uid === dragUid);
        const to = pages.findIndex(x => x.uid === p.uid);
        if (from < 0 || to < 0 || from === to) return;
        const [m] = pages.splice(from, 1);
        pages.splice(to, 0, m);
        dragUid = null;
        renderGrid();
        toast('已调整页面顺序');
      });

      grid.appendChild(card);
    });
  }

  /* ---------- 导 出 ---------- */
  async function getSrcDoc(cache, fileId) {
    if (cache.has(fileId)) return cache.get(fileId);
    const f = files.find(x => x.id === fileId);
    if (!f) throw new Error('源文件缺失');
    const doc = await window.PDFLib.PDFDocument.load(f.bytes, { ignoreEncryption: true });
    cache.set(fileId, doc);
    return doc;
  }

  async function exportPdf() {
    if (!pages.length) { toast('请先上传 PDF 文件'); return; }
    if (!window.PDFLib) { toast('PDF 生成组件未加载，请刷新页面'); return; }
    const btn = $('#btnExportPdf');
    const oldText = btn.textContent;
    btn.disabled = true;

    const { PDFDocument, degrees, StandardFonts, rgb } = window.PDFLib;
    let wmFail = false;
    try {
      const out = await PDFDocument.create();
      const dpi = clamp(parseInt($('#expDpi').value, 10) || 150, 72, 400);
      const k = dpi / 72;
      const cache = new Map();

      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        btn.textContent = '正在生成 ' + (i + 1) + ' / ' + pages.length + '…';
        await nextFrame();
        const f = files.find(x => x.id === p.src);
        if (!f) continue;
        const { rot, dw, dh } = dims(p);

        if (!p.ann.length) {
          const src = await getSrcDoc(cache, p.src);
          const copied = await out.copyPages(src, [p.pageIdx]);
          const pgc = copied[0];
          let baseDeg = 0;
          try { const r0 = pgc.getRotation(); baseDeg = r0 ? r0.angle : 0; } catch (e) {}
          if (rot || baseDeg) pgc.setRotation(degrees(((baseDeg + rot) % 360 + 360) % 360));
          out.addPage(pgc);
          continue;
        }

        if (!p.w) {
          const pg0 = await f.pdf.getPage(p.pageIdx + 1);
          const v = pg0.getViewport({ scale: 1 });
          p.w = v.width; p.h = v.height;
        }
        const page = await f.pdf.getPage(p.pageIdx + 1);
        const base = await renderBase(page, k);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(dw * k));
        c.height = Math.max(1, Math.round(dh * k));
        paintPage(c.getContext('2d'), p, base, k, 1, false);
        const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
        if (!blob) throw new Error('页面渲染失败');
        const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        const pg = out.addPage([dw, dh]);
        pg.drawImage(img, { x: 0, y: 0, width: dw, height: dh });
      }

      if (!out.getPageCount()) throw new Error('没有可导出的页面');

      const wm = ($('#wmText').value || '').trim();
      if (wm) {
        try {
          const font = await out.embedFont(StandardFonts.HelveticaBold);
          const size = clamp(parseInt($('#wmSize').value, 10) || 54, 8, 240);
          const op = clamp(parseInt($('#wmOpacity').value, 10) || 14, 2, 100) / 100;
          for (const pg of out.getPages()) {
            const { width, height } = pg.getSize();
            const tw = font.widthOfTextAtSize(wm, size);
            const ang = Math.atan2(height, width);
            pg.drawText(wm, {
              x: width / 2 - Math.cos(ang) * tw / 2,
              y: height / 2 - Math.sin(ang) * tw / 2,
              size, font, color: rgb(0.35, 0.36, 0.42), opacity: op,
              rotate: degrees(ang * 180 / Math.PI)
            });
          }
        } catch (err) { console.error(err); wmFail = true; }
      }

      if ($('#optPageNum').checked) {
        try {
          const font = await out.embedFont(StandardFonts.Helvetica);
          const all = out.getPages();
          all.forEach((pg, i) => {
            const { width } = pg.getSize();
            const label = (i + 1) + ' / ' + all.length;
            const s = 9;
            const tw = font.widthOfTextAtSize(label, s);
            pg.drawText(label, { x: (width - tw) / 2, y: 14, size: s, font, color: rgb(0.45, 0.46, 0.52) });
          });
        } catch (err) { console.error(err); }
      }

      const bytes = await out.save();
      const name = (($('#pdfName').value || '').trim() || 'EasyPDF-输出').replace(/[\\/:*?"<>|]/g, '_');
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), name + '.pdf');
      toast(wmFail
        ? '已导出 ' + pages.length + ' 页；水印含非英文字符，已自动跳过'
        : '已导出 PDF，共 ' + pages.length + ' 页');
    } catch (err) {
      console.error(err);
      toast('导出失败：' + (err && err.message ? err.message : '未知错误'));
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  $('#btnExportPdf').addEventListener('click', exportPdf);

  /* ---------- 智能去水印 ---------- */
  const WM_SKIP = [
    /^[-–—_·.\s]*\d{1,4}[-–—_·.\s]*$/,
    /第\s*\d+\s*页/,
    /^\d+\s*[\/|]\s*\d+$/,
    /^page\s*\d+(\s*(of|\/)\s*\d+)?$/i,
    /^\d{4}[-\/]\d{1,2}[-\/]\d{1,2}$/
  ];
  function looksLikePageNum(s) { return WM_SKIP.some(r => r.test(s)); }

  async function detectWatermarks() {
    const total = pages.length;
    const map = new Map();
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const items = await getTextItems(p);
      for (const it of items) {
        const key = normStr(it.s);
        if (!key || key.length > 90) continue;
        let g = map.get(key);
        if (!g) { g = { key, pgs: new Set(), count: 0, per: new Map(), it, pg: p }; map.set(key, g); }
        g.pgs.add(p.uid);
        g.count++;
        g.per.set(p.uid, (g.per.get(p.uid) || 0) + 1);
      }
      if (total > 6) $('#pdfStat').textContent = '正在分析文字层 ' + (i + 1) + ' / ' + total + ' 页…';
      if (i % 4 === 3) await nextFrame();
    }

    // 正文字号的参考值，用来判断“是否明显偏大”
    let medianSize = 11;
    const first = await getTextItems(pages[0]);
    if (first.length) {
      const sz = first.map(x => x.size).sort((a, b) => a - b);
      medianSize = sz[Math.floor(sz.length * 0.5)] || 11;
    }

    const bases = new Map();
    async function inkOf(g) {
      const p = g.pg;
      let sb = bases.get(p.uid);
      if (sb === undefined) {
        sb = null;
        const pg = await pageOf(p);
        if (pg) { try { sb = { cv: await renderBase(pg, 0.9), sc: 0.9 }; } catch (e) { sb = null; } }
        bases.set(p.uid, sb);
      }
      if (!sb) return 255;
      const sam = sampleItem(g.it, sb.cv, sb.sc, 0, 0, 0, 0);
      let m = 255;
      sam.forEach(c => { const l = lumOf(c); if (l < m) m = l; });
      return m;
    }

    const few = total <= 2;
    const out = [];
    let probe = 0;
    for (const g of map.values()) {
      if (looksLikePageNum(g.key) || g.key.length < 3) continue;
      const np = g.pgs.size;
      let maxPer = 0;
      g.per.forEach(v => { if (v > maxPer) maxPer = v; });
      const ang = Math.abs(g.it.angle || 0);
      const diag = ang > 8;
      const big = g.it.size >= Math.max(22, medianSize * 1.7);
      const repeat = np >= Math.max(2, Math.ceil(total * 0.5));
      const tiled = maxPer >= 3;
      if (!(diag || big || repeat || tiled)) continue;
      if (!diag && !big && !repeat) continue;
      if (probe++ > 60) break;
      const ink = await inkOf(g);
      const faint = ink > 148;          // 浅灰 → 典型水印
      let score = 0;
      if (diag) score += 3;
      if (faint) score += 3;
      if (repeat) score += 2;
      if (tiled) score += 2;
      if (big) score += 1;
      const need = few ? 3 : 4;
      if (score < need) continue;
      if (!diag && !faint && !big) continue;
      out.push({ key: g.key, np, count: g.count, per: maxPer, ink: Math.round(ink),
        size: g.it.size, angle: g.it.angle, score });
    }
    bases.clear();
    out.sort((a, b) => b.score - a.score || b.np - a.np || b.count - a.count);
    return out.slice(0, 12);
  }

  async function sampleBaseFor(p) {
    if (E.page === p && E.base) return { cv: E.base, sc: E.baseScale };
    if (!p._sb) {
      const pg = await pageOf(p);
      if (!pg) return null;
      try { p._sb = await renderBase(pg, 0.9); p._sbSc = 0.9; } catch (e) { return null; }
    }
    return { cv: p._sb, sc: p._sbSc || 0.9 };
  }

  // 同一处水印在不同页面（甚至页面自带旋转）上字号不变，角度会变，故只比字符串与字号
  function sameFace(it, c) {
    return normStr(it.s) === c.key && Math.abs(it.size - c.size) < 1.6;
  }

  async function applyWm(cands) {
    let hitPages = 0, hits = 0;
    for (const p of pages) {
      const items = (p.tc || []).filter(it => cands.some(c => sameFace(it, c)));
      if (!items.length) continue;
      const sb = await sampleBaseFor(p);
      const runs = groupRuns(items);
      runs.forEach(r => p.ann.push(makeCover(r, sb && sb.cv, sb && sb.sc)));
      commit(p, '去水印');
      hitPages++; hits += runs.length;
      p._sb = null;
      if (hitPages % 4 === 0) await nextFrame();
    }
    renderGrid();
    if (E.page) paintEditor();
    return { hitPages, hits };
  }

  async function openWmDialog() {
    if (!pages.length) { toast('请先上传 PDF 文件'); return; }
    const btn = $('#btnDetectWm');
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '分析中…';
    let cands = [];
    try { cands = await detectWatermarks(); }
    catch (e) { console.error(e); toast('分析失败：' + ((e && e.message) || '未知错误')); }
    btn.disabled = false;
    btn.textContent = label;
    renderGrid();

    if (!cands.length) {
      openModal('没有识别到文字水印',
        '<p class="hint" style="line-height:1.9;margin:0">这份文件里的水印可能是<b>图片或矢量线条</b>，从文字层里读不出来。可以这样处理：<br>' +
        '① 打开某一页，切到「<b>去水印</b>」工具，把鼠标移到水印上高亮后点一下；<br>' +
        '② 水印如果是图片，用「<b>白块遮盖</b>」工具框住它；<br>' +
        '③ 扫描件里的水印本质上已经是图像的一部分，只能用遮盖的方式处理。</p>',
        '<button class="btn ghost" data-close>知道了</button>', true);
      return;
    }

    const rows = cands.map((c, i) =>
      '<label class="wm-row">' +
        '<input type="checkbox" data-wmi="' + i + '" checked>' +
        '<span class="wm-txt">' + esc(clip(c.key, 48)) + '</span>' +
        '<span class="wm-meta">' + c.np + ' 页 · ' + c.count + ' 处 · ' +
          Math.round(c.size) + 'px' +
          (Math.abs(c.angle) > 8 ? ' · 斜 ' + Math.round(Math.abs(c.angle)) + '°' : '') +
          (c.ink > 148 ? ' · 浅色' : '') +
        '</span>' +
      '</label>').join('');

    const m = openModal('检测到 ' + cands.length + ' 类疑似水印',
      '<p class="hint" style="margin:0 0 8px">按「出现页数 / 倾斜角 / 字号」判断。勾选要清理的项，点击下方按钮一次性抹掉。</p>' +
      '<div class="wm-list">' + rows + '</div>' +
      '<p class="hint" style="margin:10px 0 0">清理方式是在水印位置铺一层取色自页面底色的遮盖块，所以视觉上完全消失，导出时该页会转成图片（清晰度按右侧设置）。',
      '<button class="btn ghost" data-close>取消</button><button class="btn primary" id="wmGo">去掉选中的水印</button>', true);

    m.querySelector('#wmGo').addEventListener('click', async () => {
      const picked = [];
      m.querySelectorAll('input[data-wmi]').forEach(cb => {
        if (cb.checked) picked.push(cands[+cb.dataset.wmi]);
      });
      if (!picked.length) { toast('至少勾选一类水印'); return; }
      closeModal();
      const r = await applyWm(picked);
      if (!r.hits) { toast('这些水印已经不在了'); return; }
      toast('已抹掉 ' + r.hits + ' 处水印，涉及 ' + r.hitPages + ' 页；进页面按 Ctrl+Z 可逐页撤销');
    });
  }
  $('#btnDetectWm').addEventListener('click', openWmDialog);

  /* ---------- 顶部工具栏 ---------- */
  $('#btnRotateAll').addEventListener('click', () => {
    if (!pages.length) { toast('还没有页面'); return; }
    pages.forEach(p => { p.rot = (p.rot + 90) % 360; p._t = null; p.annVer++; });
    renderGrid();
    if (editorEl.classList.contains('on')) layoutEditor();
    toast('全部页面已旋转 90°');
  });

  $('#btnClearPages').addEventListener('click', () => {
    if (!pages.length) return;
    const m = openModal('清空所有文件？',
      '<p style="margin:0;font-size:13px;line-height:1.7;color:#c2c2cf">将移除已添加的 ' + files.length +
      ' 个文件、' + pages.length + ' 个页面以及上面所有标注，页面顺序与旋转设置也会丢失。已导出的 PDF 不受影响。</p>',
      '<button class="btn ghost" data-close>取消</button><button class="btn danger" id="clrOk">确认清空</button>');
    m.querySelector('#clrOk').addEventListener('click', () => {
      closeEditor();
      files.forEach(f => { try { f.pdf.destroy(); } catch (e) {} });
      files = []; pages = [];
      renderFiles(); renderGrid();
      closeModal();
      toast('已清空');
    });
  });

  /* ---------- 拖放 ---------- */
  const pdfView = $('#view-pdf');
  pdfView.addEventListener('dragover', e => {
    if (editorEl.classList.contains('on')) return;
    e.preventDefault();
    dz.classList.add('on');
  });
  pdfView.addEventListener('dragleave', e => {
    if (!pdfView.contains(e.relatedTarget)) dz.classList.remove('on');
  });
  pdfView.addEventListener('drop', e => {
    if (editorEl.classList.contains('on')) return;
    e.preventDefault();
    dz.classList.remove('on');
    const fs = Array.from(e.dataTransfer.files || []);
    if (fs.length) addFiles(fs);
  });

  renderFiles();
  renderGrid();

  return { addFiles: addFiles, openEditor: openEditor };
})();
