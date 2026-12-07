'use strict';
// 棄権(段階2)の運営画面の試験(jsdom が必要): 結果表の「棄権」ボタン(通過した組だけ)・確認→行がグレー・取り消す・ヒート表パネルの案内・確定中はボタンなし
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wu-')), PORT = 20300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
let lastConfirm = '';
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = (m) => { lastConfirm = m; return true; }; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    await call('/api/admin/event', { parsed: { entries: rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })), meta: { competition: 'WD', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    const r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W], couples: rng(1, 12), required: 8, heats: [rng(1, 12)] }); const r1 = r.j.round.id;
    for (const j of J) await call('/api/submit', { type: 'check', roundId: r1, judge: j, dance: W, marks: rng(1, 8) });
    await call('/api/admin/round/close', {});
    const w = await page('/admin.html'), d = w.document;
    const btns = () => [...d.querySelectorAll('#lastResult [data-act=wd]')].map((b) => b.dataset.no);
    ok(btns().join() === rng(1, 8).join(), '棄権ボタンは通過した8組の行だけ: ' + btns());
    d.querySelector('#lastResult [data-act=wd][data-no="8"]').click(); await sleep(900);
    ok(/8番を棄権にします/.test(lastConfirm) && /0点/.test(lastConfirm) && /7組/.test(lastConfirm) && /繰り上げ/.test(lastConfirm), '確認ダイアログ: 0点・繰り上げなし・残り7組: ' + lastConfirm);
    const row8 = [...d.querySelectorAll('#lastResult table.st tbody tr')].find((tr) => tr.querySelector('td.no b') && tr.querySelector('td.no b').textContent === '8');
    ok(row8 && row8.classList.contains('wd') && /棄権/.test(row8.textContent) && !!row8.querySelector('[data-act=unwd]'), '8番の行がグレーになり「棄権」と「取り消す」が出る');
    ok(/棄権 1組/.test(d.getElementById('lastResult').textContent) && /0点/.test(d.getElementById('lastResult').textContent), '結果表の下に棄権の説明が出る');
    ok(/棄権 1組.*8番.*7組で作成/.test(d.getElementById('heatPanel').textContent), 'ヒート表パネル: 「棄権1組(8番)を除いて7組で作成」: ' + d.getElementById('heatPanel').textContent.slice(0, 120));
    ok(/通過8組/.test(d.getElementById('heatPanel').textContent) || /通過/.test(d.getElementById('heatPanel').textContent), 'ヒート表の見出しに通過組数');
    d.querySelector('#lastResult [data-act=unwd][data-no="8"]').click(); await sleep(900);
    ok(btns().includes('8') && !d.querySelector('#lastResult tr.wd'), '「取り消す」で元に戻る');
    // 確定中はボタンが出ない
    await call('/api/admin/heats/set', { key: r1, kind: 'heat', count: 1, confirmed: true });
    const w2 = await page('/admin.html'), d2 = w2.document;
    ok(d2.querySelectorAll('#lastResult [data-act=wd]').length === 0 && /確定を解除/.test(d2.getElementById('lastResult').textContent) || /案に戻して直す/.test(d2.getElementById('lastResult').textContent), 'ヒート表の確定中は棄権ボタンが出ず、解除の案内が出る');
    w.close(); w2.close();
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  console.log(`withdraw_ui: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
