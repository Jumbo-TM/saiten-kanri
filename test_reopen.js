'use strict';
// 「直前に終了したラウンドを再開して提出を修正する」の通し試験(jsdom があれば画面も確認)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
let JSDOM = null; try { ({ JSDOM } = require('jsdom')); } catch (e) {}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-')), PORT = 19300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: ['A', 'B', 'C', 'D', 'E'], event: null, entries: [], round: null, rounds: [] }));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const logs = () => fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });
    let r = await raw('/api/admin/round/reopen', { roundId: 'x' }); ok(r.status === 400, '終了ラウンドなしは拒否');
    // 予選: E のタンゴが未提出のまま強制終了
    await call('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    const rid1 = (await call('/api/admin/status')).round.id;
    const sets = { A: [1, 2, 3, 4], B: [1, 2, 3, 4], C: [1, 2, 3, 5], D: [1, 2, 4, 5], E: [1, 2, 3, 4] };
    for (const j in sets) for (const d of ['ワルツ', 'タンゴ']) if (!(j === 'E' && d === 'タンゴ')) await call('/api/submit', { type: 'check', roundId: rid1, judge: j, dance: d, marks: sets[j] });
    let st = (await raw('/api/admin/round/close', { force: true })).j;
    ok(st.rounds.length === 1 && !st.round && st.rounds[0].forced, '強制終了済み');
    await raw('/api/admin/round/confirm', { roundId: rid1, confirmed: true });
    // 進行中があると再開できない / 別IDは拒否はあとで。まず再開
    r = await raw('/api/admin/round/reopen', { roundId: 'zzz' }); ok(r.status === 409, '直前でないIDは拒否');
    r = await raw('/api/admin/round/reopen', { roundId: rid1 });
    ok(r.status === 200 && r.j.round && r.j.round.id === rid1 && r.j.rounds.length === 0, '再開すると進行中に戻る');
    const rr = r.j.round;
    ok(!rr.closedAt && !rr.forced && !rr.missing && !rr.confirmed && rr.judges.join() === 'A,B,C,D,E' && rr.required === 4 && rr.heats.length === 2, '終了時の付加情報が外れ、設定は残る');
    ok(Object.keys(r.j.submissions).length === 5 && r.j.submissions.A['ワルツ'].marks.join() === '1,2,3,4', '提出済みの内容は残っている');
    ok(!r.j.submissions.E['タンゴ'], '未提出欄は未提出のまま');
    // 修正と代理入力 → 通常の終了
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 2, 3, 6] }); ok(r.status === 200, '再開後に修正できる');
    r = await raw('/api/admin/submission/edit', { judge: 'E', dance: 'タンゴ', marks: [1, 2, 3, 4] }); ok(r.status === 200, '再開後に代理入力できる');
    r = await raw('/api/admin/round/close', {}); ok(r.status === 200 && r.j.rounds.length === 1 && !r.j.rounds[0].forced && r.j.rounds[0].submitted === 10, '全部そろえて通常終了できる(強制終了の印は付かない)');
    ok(!r.j.results[rid1].missing.length && !r.j.results[rid1].confirmedAt, '結果に未提出なし・古い確認済みは残らない');
    ok(r.j.rounds[0].id === rid1, 'ラウンドIDは変わらない');
    const lg = logs().filter((x) => x.action === 'round-reopen');
    ok(lg.length === 1 && lg[0].previous.forced === true && lg[0].previous.missing.length === 1 && !!lg[0].previous.confirmed, '再開の記録(再開前の未提出・確認済み)がログに残る');
    // 後続ラウンドを作ったら、前のラウンドは再開できない
    await call('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: ['ワルツ'], couples: [1, 2, 3, 4, 5], required: 3, heats: [[1, 2, 3], [4, 5]] });
    const rid2 = (await call('/api/admin/status')).round.id;
    r = await raw('/api/admin/round/reopen', { roundId: rid1 }); ok(r.status === 409 && /先に終了/.test(r.j.error), '進行中があるときは再開不可');
    for (const j of ['A', 'B', 'C', 'D', 'E']) await call('/api/submit', { type: 'check', roundId: rid2, judge: j, dance: 'ワルツ', marks: [1, 2, 3] });
    await call('/api/admin/round/close', {});
    r = await raw('/api/admin/round/reopen', { roundId: rid1 }); ok(r.status === 409 && /直前/.test(r.j.error), '後続ラウンドがあるので前のラウンドは再開不可');
    // 「全員通過」の判断は再開で外れる(第2次予選: 境目に同点を作る)
    let ss = await call('/api/admin/status');
    ok(ss.results[rid2].status === 'done', '第2次予選は同点なし(3人通過)');
    // 同点決勝の親子: 同点がある予選を作る
    await call('/api/admin/round/start', { name: '準決勝', type: 'check', dances: ['ワルツ'], couples: [1, 2, 3, 4], required: 3, heats: [[1, 2, 3, 4]] });
    const rid3 = (await call('/api/admin/status')).round.id;
    const m3 = { A: [1, 2, 3], B: [1, 2, 4], C: [1, 3, 4], D: [1, 2, 3], E: [1, 2, 4] };
    for (const j in m3) await call('/api/submit', { type: 'check', roundId: rid3, judge: j, dance: 'ワルツ', marks: m3[j] });
    await call('/api/admin/round/close', {});
    ss = await call('/api/admin/status'); ok(ss.results[rid3].status === 'needDecision', '境目同点で判断待ち: ' + ss.results[rid3].status);
    await call('/api/admin/decision', { roundId: rid3, nodeId: rid3, mode: 'all' });
    ss = await call('/api/admin/status'); ok(ss.rounds.find((x) => x.id === rid3).decision.mode === 'all', '全員通過を選択');
    r = await raw('/api/admin/round/reopen', { roundId: rid3 });
    ok(r.status === 200 && !r.j.round.decision, '再開すると「全員通過」の判断は外れる');
    ok(logs().filter((x) => x.action === 'round-reopen').pop().previous.decision.mode === 'all', '外れた判断がログに残る');
    r = await raw('/api/admin/submission/edit', { judge: 'D', dance: 'ワルツ', marks: [1, 2, 4] }); ok(r.status === 200, '同点を解消する修正');
    await call('/api/admin/round/close', {});
    ss = await call('/api/admin/status'); ok(ss.results[rid3].status === 'done' && ss.results[rid3].advance.length === 3, '再集計で同点が解消し通過3組');
    // 再起動後も保たれる
    ok(JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8')).sections[0].rounds.length === 3, 'state.json に保存');
    // 画面
    if (JSDOM) {
      const dom = await JSDOM.fromURL(base + '/admin.html', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return true; }; w.matchMedia = () => ({ matches: false }); } });
      const w = dom.window; await sleep(900);
      w.document.querySelector('nav button[data-t=hist]').click(); await sleep(300);
      const btns = [...w.document.querySelectorAll('[data-act=reopen]')];
      ok(btns.length >= 1 && btns.every((b) => b.dataset.rid === rid3), '再開ボタンは直前のラウンドにだけ出る: ' + btns.map((b) => b.dataset.rid));
      btns[0].click(); await sleep(1000);
      ok((w._confirms || []).length === 1 && /進行中に戻します/.test(w._confirms[0]), '確認ダイアログが出る');
      ok(!!(await call('/api/admin/status')).round, '画面の操作で再開された');
      ok(w.document.querySelectorAll('[data-act=reopen]').length === 0, '進行中は再開ボタンが消える');
      w.close();
    }
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
