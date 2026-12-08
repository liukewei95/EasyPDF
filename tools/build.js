const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('src/app.html');

const inject = (marker, content) => {
  if (!html.includes(marker)) throw new Error('marker not found: ' + marker);
  html = html.replace(marker, () => content);
};

inject('<!--PDF_VIEW-->', read('src/partials/pdf-view.html'));
inject('/*PDF_JS*/', read('src/partials/pdf.js'));

const lib = read('vendor/pdf-lib.min.js');
const pdfjs = read('vendor/pdf.min.js');
const worker = read('vendor/pdf.worker.min.js');

inject('<!--VENDOR-->',
  '<script>/*pdf-lib 1.17.1*/</script>\n' +
  '<script>' + lib + '</script>\n' +
  '<script>' + pdfjs + '</script>\n' +
  '<script id="pdfWorkerSrc" type="text/plain">' + worker + '</script>'
);

for (const m of ['<!--PDF_VIEW-->', '<!--PDF_JS-->', '<!--VENDOR-->', '/*PDF_JS*/']) {
  if (html.includes(m)) throw new Error('leftover marker: ' + m);
}

fs.writeFileSync(path.join(root, 'index.html'), html);

// 语法自检：抽出内联脚本（排除 worker 文本块）
const blocks = [...html.matchAll(/<script(?![^>]*type="text\/plain")[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const tmp = path.join(root, '.syntax-check.js');
fs.writeFileSync(tmp, blocks.join('\n;\n'));
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
  console.log('build ok · syntax ok · ' + Math.round(html.length / 1024) + ' KB · ' + blocks.length + ' scripts');
} catch (e) {
  console.log('SYNTAX ERROR');
  console.log(String(e.stderr || e.stdout).slice(0, 1200));
  process.exitCode = 1;
} finally {
  fs.unlinkSync(tmp);
}
