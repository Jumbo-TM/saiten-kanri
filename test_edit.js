'use strict';
// ①未提出で強制終了したときの警告 / ②提出内容の運営画面での直接修正・代理入力 の通し試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-')), PORT = 19700 + Math.floor(Math.random() * 250), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: ['A', 'B', 'C', 'D', 'E'], event: null, entries: [], round: null, rounds: [] }));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url, after) {
  const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return w._yes !== false; }; w.matchMedia = () => ({ matches: false }); } });
  await sleep(700); if (after) { await after(dom.window); await sleep(500); } return dom.window;
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });

    // ===== 予選(チェック法): 修正・代理入力 =====
    await call('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    let rid = (await call('/api/admin/status')).round.id;
    const sets = { A: [1, 2, 3, 4], B: [1, 2, 3, 4], C: [1, 2, 3, 5], D: [1, 2, 4, 6] }; // E は出さない
    for (const j in sets) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: sets[j] });
    // 検証: 数が違う / 範囲外 / 存在しない審査員
    let r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 2, 3] }); ok(r.status === 400 && /チェック数/.test(r.j.error), '指定数と違う修正は拒否: ' + JSON.stringify(r.j));
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 2, 3, 99] }); ok(r.status === 400, '範囲外の背番号は拒否');
    r = await raw('/api/admin/submission/edit', { judge: 'Z', dance: 'ワルツ', marks: [1, 2, 3, 4] }); ok(r.status === 400, '存在しない審査員は拒否');
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 1, 2, 3] }); ok(r.status === 400, '重複チェックは拒否');
    // 修正(A のワルツ: 4→8 に)
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 2, 3, 8] });
    ok(r.status === 200 && r.j.submissions.A['ワルツ'].marks.join() === '1,2,3,8' && r.j.submissions.A['ワルツ'].editedByAdmin === true, '修正が反映され、運営修正の印が付く');
    ok(r.j.submissions.A['タンゴ'].marks.join() === '1,2,3,4', '他の種目は変わらない');
    let log = fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.action === 'submission-edit');
    ok(log.length === 1 && log[0].original && log[0].original.marks.join() === '1,2,3,4' && log[0].edited.marks.join() === '1,2,3,8', '修正前の内容がログに残る');
    // 代理入力(E の2種目)
    r = await raw('/api/admin/submission/edit', { judge: 'E', dance: 'ワルツ', marks: [1, 2, 3, 4] }); ok(r.status === 200 && r.j.submissions.E['ワルツ'], '未提出欄への代理入力');
    log = fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.action === 'submission-edit');
    ok(log[1].original === null, '代理入力は元データなし(null)で記録');
    // 審査員端末から同じ欄が後から届いても上書きされない
    r = await raw('/api/submit', { type: 'check', roundId: rid, judge: 'E', dance: 'ワルツ', marks: [5, 6, 7, 8] }); ok(r.j.duplicate === true, '代理入力済みの欄に端末から再送されても無視(重複扱い)');
    ok((await call('/api/admin/status')).submissions.E['ワルツ'].marks.join() === '1,2,3,4', '代理入力の内容が保たれる');

    // ===== ①未提出で強制終了 =====
    r = await raw('/api/admin/round/close', {}); ok(r.status === 409 && r.j.error === 'incomplete' && r.j.missing.length === 1 && r.j.missing[0].judge === 'E' && r.j.missing[0].dance === 'タンゴ', '未提出があると通常は終了できない');
    r = await raw('/api/admin/round/close', { force: true });
    let st = r.j; const rd = st.rounds[0];
    ok(rd.forced === true && rd.missing.length === 1 && rd.submitted === 9 && rd.expected === 10, '強制終了の記録(forced / missing / 9/10)');
    ok(st.results[rd.id].missing.length === 1, '結果にも未提出が載る');
    // 修正は終了後は不可
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', marks: [1, 2, 3, 4] }); ok(r.status === 400, '進行中でなければ修正できない');

    // ===== 印刷ページの警告 =====
    let w = await page('/print.html'); let t = w.document.getElementById('page').textContent;
    ok(/暫定/.test(t) && /E:タンゴ/.test(t), '掲示用モードでも未提出の警告が出る: ' + t.slice(0, 80));
    ok(!!w.document.querySelector('#page .warn.inc'), '警告は印刷物にも出る(noprintではない)');
    w._yes = false; w.document.getElementById('bPrint').click(); ok((w._confirms || []).length === 1 && /未提出/.test(w._confirms[0]), '印刷ボタンで未提出の確認が出る'); w.close();

    // ===== 決勝: 審査員が欠けて偶数になる =====
    await call('/api/admin/round/start', { name: '決勝', type: 'rank', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4] });
    rid = (await call('/api/admin/status')).round.id;
    const order = { A: [1, 2, 3, 4], B: [1, 2, 4, 3], C: [2, 1, 3, 4], D: [1, 3, 2, 4], E: [1, 2, 3, 4] };
    const rk = (j) => { const x = {}; order[j].forEach((no, i) => (x[no] = i + 1)); return x; };
    // 検証(順位の重複・欠け)
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', ranks: { 1: 1, 2: 1, 3: 3, 4: 4 } }); ok(r.status === 400, '順位の重複は拒否');
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', ranks: { 1: 1, 2: 2, 3: 3 } }); ok(r.status === 400, '順位の欠けは拒否');
    for (const j of ['A', 'B', 'C', 'D']) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'rank', roundId: rid, judge: j, dance: d, ranks: rk(j) });
    await call('/api/submit', { type: 'rank', roundId: rid, judge: 'E', dance: 'ワルツ', ranks: rk('E') }); // E のタンゴは未提出
    r = await raw('/api/admin/submission/edit', { judge: 'A', dance: 'ワルツ', ranks: { 1: 2, 2: 1, 3: 3, 4: 4 } }); ok(r.status === 200 && r.j.submissions.A['ワルツ'].ranks[1] === 2, '順位の修正が反映');
    st = (await raw('/api/admin/round/close', { force: true })).j;
    const fr = st.results[st.rounds[1].id];
    ok(fr.missing.length === 1 && fr.counts['ワルツ'] === 5 && fr.counts['タンゴ'] === 4 && fr.evenDances.join() === 'タンゴ', '決勝: 審査員数が偶数になった種目を検出: ' + JSON.stringify([fr.counts, fr.evenDances]));
    w = await page('/print.html'); t = w.document.getElementById('page').textContent;
    ok(/暫定/.test(t) && /偶数/.test(t), '決勝の掲示用にも偶数の警告'); w.close();
    w = await page('/admin.html', async (w) => { w.document.querySelector('nav button[data-t=hist]').click(); }); t = w.document.getElementById('hist').textContent;
    ok(/未提出あり/.test(t), '履歴に「未提出あり」の表示'); ok(/暫定/.test(t), '履歴の結果にも暫定の警告'); w.close();

    // ===== 運営画面の操作(クリック) =====
    await call('/api/admin/round/start', { name: '第2ラウンド', type: 'check', dances: ['ワルツ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]] });
    rid = (await call('/api/admin/status')).round.id;
    await call('/api/submit', { type: 'check', roundId: rid, judge: 'A', dance: 'ワルツ', marks: [1, 2, 4] });
    w = await page('/admin.html');
    const doc = w.document; const click = (el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(/未提出が 4 件/.test(doc.getElementById('active').textContent) && /暫定/.test(doc.getElementById('active').textContent), '進行中の画面に「未提出 4件・暫定」の注意');
    click(doc.querySelector('.cell.ok')); await sleep(200);
    ok(doc.getElementById('ovl').classList.contains('show') && !!doc.getElementById('mEdit'), '提出内容の確認に「内容を修正」ボタン');
    click(doc.getElementById('mEdit')); await sleep(200);
    ok(doc.querySelectorAll('#mB .eb').length === 6 && doc.getElementById('mSave').disabled === false, '修正画面: 6組のボタン、現在3組で保存可');
    click(doc.querySelector('#mB .eb[data-no="3"]')); await sleep(100); // 3 を足して4組に → 保存不可
    ok(doc.getElementById('mSave').disabled === true && /1組多い/.test(doc.getElementById('mB').textContent), '指定数より多いと保存できない');
    click(doc.querySelector('#mB .eb[data-no="1"]')); click(doc.querySelector('#mB .eb[data-no="5"]')); await sleep(100); // 1を外して5を足す → 2,4,3,5 = 4組? 
    // 現在 {2,4,3,5}=4 → さらに2を外して3組
    click(doc.querySelector('#mB .eb[data-no="2"]')); await sleep(100);
    ok(doc.getElementById('mSave').disabled === false, '3組(4,3,5)で保存可');
    click(doc.getElementById('mSave')); await sleep(900);
    ok(/修正前|/.test('') && (await call('/api/admin/status')).submissions.A['ワルツ'].marks.join() === '3,4,5', '画面から修正が保存された');
    ok(!doc.getElementById('ovl').classList.contains('show'), '保存後に画面が閉じる');
    ok(/✎/.test(doc.getElementById('active').textContent), '修正済みの印(✎)が表示');
    // 未提出セルから代理入力
    click(doc.querySelector('.cell.no')); await sleep(200);
    ok(/未提出\(運営が代わりに入力\)/.test(doc.getElementById('mT').textContent) && doc.getElementById('mSave').disabled === true, '未提出欄: 代理入力の画面(0組なので保存不可)');
    [1, 2, 4].forEach((n) => click(doc.querySelector(`#mB .eb[data-no="${n}"]`))); await sleep(100);
    click(doc.getElementById('mSave')); await sleep(900);
    const sb = (await call('/api/admin/status')).submissions; ok(Object.keys(sb).length === 2, '代理入力が保存された: ' + Object.keys(sb));
    w.close();
    // 順位法の修正画面
    await call('/api/admin/round/cancel', {}).catch(() => {}); // 提出があるので取り消せない(想定どおり)
    st = (await raw('/api/admin/round/close', { force: true })).j;
    await call('/api/admin/round/start', { name: '決勝2', type: 'rank', dances: ['ワルツ'], couples: [1, 2, 3, 4] });
    rid = (await call('/api/admin/status')).round.id;
    await call('/api/submit', { type: 'rank', roundId: rid, judge: 'A', dance: 'ワルツ', ranks: { 1: 1, 2: 2, 3: 3, 4: 4 } });
    w = await page('/admin.html'); const d2 = w.document; const click2 = (el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    click2(d2.querySelector('.cell.ok')); await sleep(200); click2(d2.getElementById('mEdit')); await sleep(200);
    const sels = [...d2.querySelectorAll('#mB table.rk select')];
    ok(sels.length === 4 && d2.getElementById('mSave').disabled === false, '順位の修正画面: 4組・現在は全員に順位あり');
    sels[0].value = '2'; sels[0].dispatchEvent(new w.Event('change')); await sleep(100); // 1番も2位 → 重複
    ok(d2.getElementById('mSave').disabled === true && d2.querySelectorAll('table.rk tr.dup').length === 2, '順位の重複は赤表示で保存不可');
    sels[0].value = '2'; sels[1].value = '1'; sels[1].dispatchEvent(new w.Event('change')); await sleep(100);
    ok(d2.getElementById('mSave').disabled === false, '入れ替えれば保存可');
    click2(d2.getElementById('mSave')); await sleep(900);
    const rk2 = (await call('/api/admin/status')).submissions.A['ワルツ'].ranks; ok(rk2[1] === 2 && rk2[2] === 1 && rk2[3] === 3, '順位の修正が保存された: ' + JSON.stringify(rk2));
    w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
