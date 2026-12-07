'use strict';
// 棄権(段階5): 予選のチェック表(印刷)に、そのラウンドで棄権した組を0点の行・備考「棄権」で載せる。ヒート分けの掲示には載せない。 (jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-')), PORT = 20300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url, after) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); } }); await sleep(900); if (after) { await after(dom.window); await sleep(600); } return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', T = 'タンゴ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const sendAll = async (rid, marks, dances) => { for (const j of J) for (const d of dances) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks }); };
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'WP', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 12), required: 8, heats: [rng(1, 12)] }); const r1 = r.j.round.id;
    await sendAll(r1, rng(1, 8), [W, T]); await call('/api/admin/round/close', {});
    ok((await call('/api/admin/status')).results[r1].wdIn.length === 0, '棄権なしなら wdIn は空');
    await call('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: true });
    await call('/api/admin/withdraw', { roundId: r1, no: 3, withdrawn: true });
    r = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: [W, T], couples: [1, 2, 4, 5, 6, 7], required: 4, heats: [[1, 2, 4], [5, 6, 7]] }); ok(r.status === 200, '(準備)第2次予選を開始(棄権2組を除く6組)'); const r2 = r.j.round.id;
    await sendAll(r2, [1, 2, 4, 5], [W, T]); await call('/api/admin/round/close', {});
    let st = await call('/api/admin/status');
    ok(st.results[r2].wdIn.join() === '3,8', '第2次予選の結果に wdIn=[3,8]: ' + st.results[r2].wdIn);
    ok(!Object.keys(st.results[r2].tally).includes('3') && !Object.keys(st.results[r2].tally).includes('8'), '集計(tally)・通過枠の計算には入らない');
    ok(st.results[r2].advance.length === 4, '通過は4組(繰り上げなし)');
    ok(st.results[r1].wdIn.length === 0, '第1次予選の結果には棄権者の行は出ない(棄権は次のラウンドの話)');
    // 印刷(運営控え)
    let w = await page('/print.html?mode=admin'); let h = w.document.getElementById('page');
    const text = h.textContent;
    ok(w.document.querySelectorAll('tr.wd').length >= 2, '運営控え: 棄権の行(tr.wd)が出る: ' + w.document.querySelectorAll('tr.wd').length);
    ok(/3、8番は前のラウンドを通過しましたが/.test(text) || /棄権したため/.test(text), '説明文が出る');
    ok(/棄権/.test(text), '備考「棄権」');
    ok(!/class="hnums"[^>]*>[^<]*<span>3<\/span>/.test(h.innerHTML), 'ヒート分けの掲示に3番は出ない');
    w.close();
    // 掲示用でも チェック表に出る / 分割表示でも出る
    w = await page('/print.html', async (win) => { const s = win.document.getElementById('fmtSel'); if (s) { s.value = 'split'; s.dispatchEvent(new win.Event('change')); } });
    h = w.document.getElementById('page');
    ok(h.querySelectorAll('table.sp tr.wd').length >= 4, '分割表示(種目ごと+総合)にも棄権の行が出る: ' + h.querySelectorAll('table.sp tr.wd').length);
    w.close();
  } finally { srv.kill(); }
  console.log(`test_withdraw_print: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
