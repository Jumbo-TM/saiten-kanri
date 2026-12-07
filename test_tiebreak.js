'use strict';
// 同点決勝が「前のラウンドと同じ全種目」で行われることの通し試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), PORT = 19400 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); } }); await sleep(800); return dom.window; }
const D4 = ['ワルツ', 'タンゴ', 'スローフォックストロット', 'クイックステップ'], J = ['A', 'B', 'C', 'D', 'E'];
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 6; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });
    await call('/api/admin/round/start', { name: '準決勝', type: 'check', dances: D4, couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]] });
    const rid = (await call('/api/admin/status')).round.id;
    const sets = { A: [1, 2, 3], B: [1, 2, 4], C: [1, 2, 3], D: [1, 2, 4], E: [1, 2, 5] };
    for (const j of J) for (const d of D4) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: sets[j] });
    await call('/api/admin/round/close', {});
    let st = await call('/api/admin/status'); ok(st.results[rid].status === 'needDecision' && st.results[rid].tied.join() === '3,4', '境目の同点(3と4・枠1)');
    st = await call('/api/admin/decision', { roundId: rid, nodeId: rid, mode: 'tiebreak' });
    ok(st.round && st.round.tiebreak && st.round.dances.join() === D4.join(), '同点決勝は前ラウンドと同じ4種目: ' + (st.round && st.round.dances));
    const rid2 = st.round.id;
    // 審査員端末にも4種目が出る
    const js = await (await fetch(`${base}/api/state?judge=A`)).json();
    ok(JSON.stringify(js).includes('スローフォックストロット'), '審査員端末の状態に4種目が含まれる');
    // 1種目だけでは終了できない
    const send = (j, d, first) => call('/api/submit', { type: 'rank', roundId: rid2, judge: j, dance: d, ranks: first === 3 ? { 3: 1, 4: 2 } : { 4: 1, 3: 2 } });
    for (const j of J) await send(j, 'ワルツ', j <= 'C' ? 3 : 4);
    let r = await raw('/api/admin/round/close', {}); ok(r.status === 409 && r.j.error === 'incomplete' && r.j.missing.length === 15, '1種目だけだと未提出15件で終了できない: ' + r.status + ' ' + (r.j.missing || []).length);
    // 残り3種目: A,B,C は タンゴ=3先 / スロー・クイック=4先、D,E は常に4先
    for (const j of J) { await send(j, 'タンゴ', j <= 'C' ? 3 : 4); await send(j, 'スローフォックストロット', 4); await send(j, 'クイックステップ', 4); }
    r = await raw('/api/admin/round/close', {}); ok(r.status === 200, '4種目そろえて終了');
    st = r.j; const x = st.results[rid];
    ok(x.status === 'done' && x.advance.join() === '1,2,4', '全種目まとめて集計: 通過=1,2,4 (1種目だけなら3になっていた): ' + x.advance + ' ' + x.status);
    const step = x.steps[1]; ok(step.kind === 'tiebreak' && step.cols.length === 20 && step.marks.length === 20, '20件(5人×4種目)を集計');
    const w = await page(`/print.html?rid=${rid}&sec=s1`); await sleep(300); w.document.querySelector('input[name=mode][value=admin]').click(); await sleep(700);
    const t = w.document.getElementById('page').textContent;
    ok(/同点決勝/.test(t) && /スローフォックストロット/.test(t) && w.document.querySelectorAll('#page table thead tr').length >= 3, '印刷(運営控え)に種目ごとの見出し'); w.close();
    const wa = await page('/admin.html'); wa.document.querySelector('nav button[data-t=hist]').click(); await sleep(400);
    ok(/クイックステップ/.test(wa.document.getElementById('hist').textContent), '運営画面の履歴にも種目別見出し'); wa.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
