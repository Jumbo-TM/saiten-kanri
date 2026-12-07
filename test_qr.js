'use strict';
// 審査員タブのQRコード試験(jsdom が必要。jsqr があればQRを実際に読み取って中身を確認する)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
let jsQR = null; try { jsQR = require('jsqr'); } catch (e) {}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-')), PORT = 19100 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// SVG(<rect>または<path d="M x,y l..">)から白黒の画素配列を作る
function svgToImage(svg, scale) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg), W = +vb[1], H = +vb[2], px = new Uint8Array(W * H);
  for (const m of svg.matchAll(/<rect[^>]*x="([\d.]+)"[^>]*y="([\d.]+)"[^>]*width="([\d.]+)"[^>]*height="([\d.]+)"/g)) { for (let y = +m[2]; y < +m[2] + +m[4]; y++) for (let x = +m[1]; x < +m[1] + +m[3]; x++) px[y * W + x] = 1; }
  for (const pm of svg.matchAll(/d="([^"]+)"/g)) for (const s of pm[1].matchAll(/M(\d+),(\d+)l(\d+),0/g)) { const x0 = +s[1], y0 = +s[2], w = +s[3]; for (let y = y0; y < y0 + 4; y++) for (let x = x0; x < x0 + w; x++) px[y * W + x] = 1; }
  const Q = 4, out = new Uint8ClampedArray((W + 2 * Q * scale) * (H + 2 * Q * scale) * 4).fill(255), OW = W + 2 * Q * scale;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[y * W + x]) { const o = ((y + Q * scale) * OW + x + Q * scale) * 4; out[o] = out[o + 1] = out[o + 2] = 0; }
  return { data: out, width: OW, height: H + 2 * Q * scale };
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const dom = await JSDOM.fromURL(base + '/admin.html', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } });
    const w = dom.window; await sleep(900);
    w.document.querySelector('nav button[data-t=judge]').click(); await sleep(300);
    const st = await (await fetch(base + '/api/admin/status')).json(), rows = [...w.document.querySelectorAll('#urls .urlrow')];
    if (!st.urls.length) { console.log('(この環境にはLAN接続がないためQRの章は省略)'); }
    else {
      ok(rows.length === st.urls.length && rows.every((r) => r.querySelector('.qr svg')), 'URLごとにQRコード(SVG)が横に出る: ' + rows.length + '件');
      ok(rows.every((r, i) => r.textContent.includes(st.urls[i])), 'URLの文字も残っている');
      const before = rows[0].querySelector('svg'); await sleep(4500);
      ok(w.document.querySelector('#urls .urlrow svg') === before, '定期更新(4秒ごと)でQRを描き直さない');
      if (jsQR) { let good = 0; rows.forEach((r, i) => { const img = svgToImage(r.querySelector('svg').outerHTML, 3), res = jsQR(img.data, img.width, img.height); if (res && res.data === st.urls[i]) good++; }); ok(good === rows.length, 'QRを読み取るとURLと一致する: ' + good + '/' + rows.length); }
      else console.log('(jsqr がないため読み取りの確認は省略)');
    }
    ok(/qrcode\s*=|var qrcode/.test(fs.readFileSync(path.join(tmp, 'admin.html'), 'utf8')) && !/<script[^>]+src=/.test(fs.readFileSync(path.join(tmp, 'admin.html'), 'utf8')), 'QRライブラリは admin.html に内蔵(外部読み込みなし=オフラインで動く)');
    w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
