'use strict';
// 「未提出のまま終了 → 運営が確認済みにする」の通し試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-')), PORT = 19900 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: ['A', 'B', 'C', 'D', 'E'], event: null, entries: [], round: null, rounds: [] }));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) {
  const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return true; }; w.matchMedia = () => ({ matches: false }); w.print = () => { w._printed = true; }; } });
  await sleep(800); return dom.window;
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });
    // 決勝: E のタンゴが未提出(タンゴは4人=偶数)
    await call('/api/admin/round/start', { name: '決勝', type: 'rank', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4] });
    let rid = (await call('/api/admin/status')).round.id;
    const order = { A: [1, 2, 3, 4], B: [1, 2, 4, 3], C: [2, 1, 3, 4], D: [1, 3, 2, 4], E: [1, 2, 3, 4] };
    const rk = (j) => { const x = {}; order[j].forEach((no, i) => (x[no] = i + 1)); return x; };
    for (const j of ['A', 'B', 'C', 'D']) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'rank', roundId: rid, judge: j, dance: d, ranks: rk(j) });
    await call('/api/submit', { type: 'rank', roundId: rid, judge: 'E', dance: 'ワルツ', ranks: rk('E') });
    let st = (await raw('/api/admin/round/close', { force: true })).j;
    ok(!st.results[rid].confirmedAt && st.results[rid].evenDances.join() === 'タンゴ', '終了直後は未確認(暫定)');
    // 確認済みにする
    let r = await raw('/api/admin/round/confirm', { roundId: rid, confirmed: true });
    ok(r.status === 200 && !!r.j.results[rid].confirmedAt, '確認済みにできる');
    ok(r.j.results[rid].missing.length === 1 && r.j.results[rid].evenDances.length === 1, '確認済みでも事実(未提出・偶数)は残る');
    const lg = fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.action === 'round-confirm');
    ok(lg.length === 1 && lg[0].missing.length === 1 && lg[0].evenDances[0] === 'タンゴ', '確認の記録がログに残る');
    // 状態が再起動後も保たれる(state.json に保存)
    ok(JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8')).sections[0].rounds[0].confirmed.at, '確認が state.json に保存される');
    // 印刷ページ
    let w = await page('/print.html'); let t = w.document.getElementById('page').textContent;
    ok(!/暫定/.test(t) && !w.document.querySelector('#page .warn.inc'), '確認済みなら掲示用に「暫定」の警告は出ない');
    w.document.getElementById('bPrint').click(); await sleep(500); ok(w._printed === true && !(w._confirms || []).length, '確認済みなら印刷前の確認ダイアログは出ない');
    w.document.querySelector('input[name=mode][value=admin]').click(); await sleep(700); t = w.document.getElementById('page').textContent;
    ok(/運営確認済み/.test(t) && /タンゴ\(4人\)/.test(t) && !/暫定/.test(t), '運営控えには「未提出あり・運営確認済み・偶数の種目」が出る: ' + t.slice(0, 160)); w.close();
    // 運営画面
    w = await page('/admin.html'); w.document.querySelector('nav button[data-t=hist]').click(); await sleep(300);
    let h = w.document.getElementById('hist').textContent;
    ok(/確認済みにしました|確認済み/.test(h) && !/この結果は暫定です/.test(h) && !!w.document.querySelector('[data-act=unconfirm]'), '履歴: 確認済み表示と取り消しボタン');
    w.document.querySelector('[data-act=unconfirm]').click(); await sleep(900);
    ok(!(await call('/api/admin/status')).results[rid].confirmedAt, '画面から確認済みを取り消せる(暫定に戻る)');
    w.document.querySelector('nav button[data-t=hist]').click(); await sleep(300);
    ok(/この結果は暫定です/.test(w.document.getElementById('hist').textContent) && !!w.document.querySelector('[data-act=confirm]'), '取り消すと暫定表示と「確認済みにする」ボタンに戻る');
    w.document.querySelector('[data-act=confirm]').click(); await sleep(900);
    ok(/偶数/.test((w._confirms || []).join()) && !!(await call('/api/admin/status')).results[rid].confirmedAt, '画面から確認済みにでき、確認文に偶数の種目が出る'); w.close();
    // 未提出がないラウンドには使えない
    await call('/api/admin/round/start', { name: '準決勝', type: 'check', dances: ['ワルツ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    const rid2 = (await call('/api/admin/status')).round.id;
    for (const j of ['A', 'B', 'C', 'D', 'E']) await call('/api/submit', { type: 'check', roundId: rid2, judge: j, dance: 'ワルツ', marks: [1, 2, 3, 4] });
    await call('/api/admin/round/close', {});
    r = await raw('/api/admin/round/confirm', { roundId: rid2, confirmed: true }); ok(r.status === 400, '未提出なしのラウンドは確認操作を拒否');
    r = await raw('/api/admin/round/confirm', { roundId: 'zzz', confirmed: true }); ok(r.status === 400, '存在しないラウンドは拒否');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
