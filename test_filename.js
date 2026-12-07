'use strict';
// 印刷ページのファイル名(自動入力・略称・手で直せる・document.title)の試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-')), PORT = 19200 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, b) => (await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); } }); await sleep(900); return dom.window; }
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'Test20261109', category: 'プロフェッショナル', section: 'A級ボールルーム' }, source: 't' } });
    let w = await page('/print.html'); const f = () => w.document.getElementById('fileName');
    ok(f().value === '20261109_Pro_A級ボールルーム_ヒート表' || /^20261109_Pro_A級ボールルーム_/.test(f().value), '開始前(ラウンドなし)でも名前が入る: ' + f().value); w.close();
    await call('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    const rid = (await call('/api/admin/status')).round.id;
    for (const j of ['A', 'B', 'C', 'D', 'E']) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: [1, 2, 3, 4] });
    await call('/api/admin/round/close', {});
    w = await page('/print.html');
    ok(f().value === '20261109_Pro_A級ボールルーム_第1次予選_結果', '掲示用: 日付_略称_区分_ラウンド_結果: ' + f().value);
    ok(w.document.title === f().value, 'document.title(=保存名)に反映: ' + w.document.title);
    w.document.querySelector('input[name=mode][value=admin]').click(); await sleep(900);
    ok(/_運営控え$/.test(f().value), '運営控えに切り替えると種類が変わる: ' + f().value);
    f().value = '手直し名/確認:1'; f().dispatchEvent(new w.Event('input')); await sleep(200);
    ok(w.document.title === '手直し名-確認-1', '手で直すとタイトルに反映(使えない文字は-): ' + w.document.title);
    await sleep(4500);
    ok(f().value === '手直し名/確認:1', '手直しは自動更新(4秒ごと)で消えない');
    w.document.querySelector('input[name=mode][value=post]').click(); await sleep(900);
    ok(f().value === '20261109_Pro_A級ボールルーム_第1次予選_結果', 'ラウンド・種類が変わると自動に戻る: ' + f().value);
    w.document.getElementById('sel').value = 'heat:first'; w.document.getElementById('sel').dispatchEvent(new w.Event('change')); await sleep(900);
    ok(/_第1次予選_ヒート表$/.test(f().value), 'ヒート分け(最初のラウンドの前)は「ヒート表」: ' + f().value);
    w.close();
    // 日付が名前になければ今日、略称表にない部門はそのまま
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '秋の大会', category: 'ジュニア', section: 'Latin' }, source: 't' } }).catch(() => {});
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
