const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '../src/app.html');
let h = fs.readFileSync(file, 'utf8');

// 去掉可视化编辑器注入的节点属性
h = h.replace(/ data-page-node-id="[^"]*"/g, '').replace(/ data-pnid-children="[^"]*"/g, '');

// PDF 视图区块 -> 占位
const vm = h.match(/<section[^>]*id="view-pdf">/);
if (!vm) throw new Error('view-pdf not found');
const vs = vm.index;
const ve = h.indexOf('</section>', vs) + '</section>'.length;
h = h.slice(0, vs) + '<!--PDF_VIEW-->' + h.slice(ve);

// PDF JS 模块 -> 占位
const jsStart = h.indexOf('/* ======================================================================\n   PDF 工具');
const jsEnd = h.indexOf('/* ======================================================================\n   视图切换');
if (jsStart < 0 || jsEnd < 0) throw new Error('pdf js markers not found');
h = h.slice(0, jsStart) + '/*PDF_JS*/\n' + h.slice(jsEnd);

// CDN 脚本 -> 占位
h = h.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/pdf-lib[^"]*"[^>]*><\/script>\s*/g, '');
h = h.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/pdfjs-dist[^"]*"[^>]*><\/script>\s*/g, '');

// 插入 vendor 占位到首个内联 script 前
const firstInline = h.indexOf('/* ======================================================================\n   共享工具');
h = h.slice(0, firstInline) + '<!--VENDOR-->\n' + h.slice(firstInline);

fs.writeFileSync(file, h);
console.log('ok', h.length, {
  view: h.includes('<!--PDF_VIEW-->'),
  js: h.includes('/*PDF_JS*/'),
  vendor: h.includes('<!--VENDOR-->'),
  pageIds: h.includes('data-page-node-id'),
  cdn: h.includes('cdn.jsdelivr')
});
