'use strict';
// ヒート表(案→確定・次ラウンドの自動案・上限超過の確認・結果変更で案に戻る・開始時の引き継ぎ・印刷・運営画面)の通し試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-')), PORT = 19500 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], D2 = ['ワルツ', 'タンゴ'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const plan = async () => (await call('/api/admin/status')).heatPlan, tab = async (k) => (await plan()).tables.find((t) => t.key === k);
const sendAll = async (rid, sets) => { for (const j of J) for (const d of D2) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: sets[j] }); };
const same = (m) => Object.fromEntries(J.map((j) => [j, m]));
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    // ===== Excel に Heat 列があれば、それが最初の案になる =====
    const mk = (withHeat) => rng(1, 30).map((i) => Object.assign({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }, withHeat ? { heat: Math.ceil(i / 10) } : {}));
    const meta = { competition: '試験大会', category: 'テスト部門', section: 'Standard' };
    await call('/api/admin/event', { parsed: { entries: mk(true), meta, source: 't' } });
    let t = await tab('first'); ok(t && t.heats.length === 3 && t.heats[0].length === 10 && !t.confirmed && t.kind === 'heat', 'Excelのヒート列が最初の案: ' + JSON.stringify(t && t.heats.map((h) => h.length)));
    await call('/api/admin/event', { parsed: { entries: mk(false), meta, source: 't' } });
    // ===== 最初のラウンド前: 上限12組 → 30組は3ヒート(10組ずつ・背番号順) =====
    let p = await plan(); t = await tab('first');
    ok(p.limit === 12 && p.curKey === 'first' && t.heats.length === 3 && t.heats.every((h) => h.length === 10) && t.heats[1][0] === 11 && !t.confirmed && !t.stale, '上限12組なら3ヒート・背番号順・案: ' + JSON.stringify(t.heats.map((h) => h.length)));
    let r = await raw('/api/admin/heats/limit', { limit: 0 }); ok(r.status === 400, '上限は1以上');
    await call('/api/admin/heats/limit', { limit: 8 }); r = await raw('/api/admin/heats/set', { key: 'first', confirmed: false });
    t = await tab('first'); ok(r.status === 200 && t.heats.length === 4 && t.heats.map((h) => h.length).join() === '8,8,7,7', '上限8組なら4ヒート(8,8,7,7)');
    await call('/api/admin/heats/limit', { limit: 12 }); await call('/api/admin/heats/set', { key: 'first', confirmed: false });
    t = await tab('first'); ok(t.heats.length === 3, '上限を戻すと3ヒート');
    // ヒート数指定
    r = await raw('/api/admin/heats/set', { key: 'first', count: 2, confirmed: false }); t = await tab('first'); ok(t.heats.length === 2 && t.over.length === 2 && t.need === 3, 'ヒート数2 → 15組ずつで上限超過が示される');
    // 確定しようとすると確認(409 overlimit)。force で確定できる
    r = await raw('/api/admin/heats/set', { key: 'first', count: 2, confirmed: true });
    ok(r.status === 409 && r.j.error === 'overlimit' && r.j.over.length === 2 && r.j.need === 3 && r.j.limit === 12, '上限超過の確定は確認(overlimit)が返る');
    ok(!(await tab('first')).confirmed, '確認で止まった間は確定しない');
    r = await raw('/api/admin/heats/set', { key: 'first', count: 2, confirmed: true, force: true }); ok(r.status === 200 && (await tab('first')).confirmed, 'force(はい)なら確定できる');
    // 手書きのヒート分け(検証)
    r = await raw('/api/admin/heats/set', { key: 'first', heats: [[1, 2, 3], [4, 5]], confirmed: false }); ok(r.status === 400, '足りない・余る組があると拒否');
    r = await raw('/api/admin/heats/set', { key: 'first', heats: [rng(1, 15), rng(15, 30)], confirmed: false }); ok(r.status === 400, '重複は拒否');
    const manual = [rng(1, 10), rng(11, 20), rng(21, 29).concat([30])];
    r = await raw('/api/admin/heats/set', { key: 'first', heats: [rng(1, 10), rng(11, 20), rng(21, 30)], confirmed: true }); ok(r.status === 200 && (await tab('first')).confirmed && (await tab('first')).heats.length === 3, '3ヒートで確定(上限内なら確認なし)');
    // 確定を外して(案に戻して)直す
    r = await raw('/api/admin/heats/set', { key: 'first', heats: [rng(1, 10), rng(11, 20), rng(21, 30)], confirmed: false }); ok(!(await tab('first')).confirmed, '案に戻せる');
    await call('/api/admin/heats/set', { key: 'first', heats: [rng(1, 10), rng(11, 20), rng(21, 30)], confirmed: true });
    // ===== 印刷: 最初のラウンド前のヒート分け表(ヒートごとに背番号のみ) =====
    let w = await page('/print.html?rid=' + encodeURIComponent('heat:first')); let txt = w.document.getElementById('page').textContent;
    ok(/ヒート分け/.test(txt) && /ヒート1/.test(txt) && /ヒート3/.test(txt) && !/案/.test(txt) && !/男1/.test(txt) && w.document.querySelectorAll('#page .hnums span').length === 30, '掲示用: ヒートごとに背番号のみ・確定なので「案」なし');
    w.close();
    await call('/api/admin/heats/set', { key: 'first', heats: [rng(1, 10), rng(11, 20), rng(21, 30)], confirmed: false });
    w = await page('/print.html?rid=' + encodeURIComponent('heat:first')); ok(/案/.test(w.document.getElementById('page').textContent), '案のうちは「案」と表示される'); w.close();
    // ===== 運営画面: ヒート表パネル =====
    w = await page('/admin.html'); let pn = w.document.getElementById('heatPanel');
    ok(!pn.classList.contains('hide') && /ヒート表/.test(pn.textContent) && /案/.test(pn.textContent) && !!pn.querySelector('[data-hact=confirm]'), '運営画面: ヒート表パネル(案・確定ボタン)');
    pn.querySelector('[data-hact=confirm]').click(); await sleep(900);
    ok((await tab('first')).confirmed, '画面の「ヒート表を確定」で確定');
    ok(/確定/.test(w.document.getElementById('heatPanel').textContent) && !!w.document.querySelector('#heatPanel [data-hact=unconfirm]'), '確定後は「案に戻して直す」に変わる');
    ok(w.document.getElementById('fHeats').value.split('\n').length === 3, '開始フォームにも確定したヒート分けが入る');
    w.close();
    // ===== 開始: ヒート指定なしなら確定済みのヒート表を使う =====
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: rng(1, 30), required: 15 });
    let st = r.j; ok(r.status === 200 && st.round.heats.length === 3 && st.round.heats[2][0] === 21, 'ヒート指定なしで開始 → 確定したヒート表がそのまま使われる');
    r = await raw('/api/admin/heats/set', { key: 'first', count: 3, confirmed: true }); ok(r.status === 409 && /開始/.test(r.j.error), '開始したラウンドのヒート表は変更できない');
    const rid1 = st.round.id; await sendAll(rid1, same(rng(1, 15))); await call('/api/admin/round/close', {});
    // ===== 次ラウンドの案: 前のラウンドのヒート数の半分(奇数は切り上げ) =====
    p = await plan(); t = await tab(rid1);
    ok(p.curKey === rid1 && t && t.couples.length === 15 && t.prevHeats === 3 && t.heats.length === 2 && t.heats.map((h) => h.length).join() === '8,7' && !t.confirmed && t.kind === 'heat', '3ヒート → 次は2ヒート(8,7)・案: ' + JSON.stringify(t && t.heats.map((h) => h.length)));
    // 印刷: 結果の下に「次のラウンド ヒート分け(案)」
    w = await page('/print.html'); txt = w.document.getElementById('page').textContent;
    ok(/次のラウンド ヒート分け/.test(txt) && /案/.test(txt) && w.document.querySelectorAll('#page .hnums span').length === 15 && w.document.querySelectorAll('#page .nums span').length === 0, '結果の印刷: 通過者の下に次のラウンドのヒート分け(案)'); w.close();
    r = await raw('/api/admin/heats/set', { key: rid1, confirmed: true }); ok(r.status === 200 && (await tab(rid1)).confirmed, '確定');
    w = await page('/print.html'); txt = w.document.getElementById('page').textContent; ok(/次のラウンド ヒート分け/.test(txt) && !/ヒート分け\(案\)/.test(txt), '確定後は「案」の表記が消える'); w.close();
    // 決勝(ヒートなし)を選ぶと1グループ
    r = await raw('/api/admin/heats/set', { key: rid1, kind: 'final', confirmed: false }); t = await tab(rid1); ok(t.kind === 'final' && t.heats.length === 1 && t.heats[0].length === 15, '「決勝(ヒートなし)」は1グループ');
    await call('/api/admin/heats/set', { key: rid1, kind: 'heat', confirmed: false }); ok((await tab(rid1)).heats.length === 2, 'ヒートありに戻せる');
    await call('/api/admin/heats/set', { key: rid1, count: 2, confirmed: true });
    // ===== 第2次予選: 境目に同点 → ヒート表は「結果待ち」 =====
    r = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: D2, couples: rng(1, 15), required: 8 });
    const rid2 = r.j.round.id; ok(r.j.round.heats.length === 2, '第2次予選: 確定したヒート表(2ヒート)で開始');
    await sendAll(rid2, { A: rng(1, 7).concat([8]), B: rng(1, 7).concat([9]), C: rng(1, 7).concat([8]), D: rng(1, 7).concat([9]), E: rng(1, 7).concat([10]) });
    await call('/api/admin/round/close', {});
    t = await tab(rid2); ok(t && t.waiting && t.status === 'needDecision' && !t.heats.length, '同点の扱いが未決定の間は、ヒート表は作られない(結果待ち)');
    r = await raw('/api/admin/heats/set', { key: rid2, confirmed: true }); ok(r.status === 409, '結果待ちの間は保存できない');
    w = await page('/admin.html'); ok(/同点/.test(w.document.getElementById('heatPanel').textContent) && !w.document.querySelector('#heatPanel [data-hact=confirm]'), '運営画面: 結果待ちの案内(確定ボタンなし)'); w.close();
    await call('/api/admin/decision', { roundId: rid2, nodeId: rid2, mode: 'all' });
    t = await tab(rid2); ok(t && !t.waiting && t.couples.length === 9 && t.prevHeats === 2 && t.heats.length === 1, '全員通過(9組)で作成: 2ヒート → 1ヒート');
    await call('/api/admin/heats/set', { key: rid2, confirmed: true });
    // ===== 結果が変わったら、確定済みのヒート表は「案」に戻る =====
    r = await raw('/api/admin/round/reopen', { roundId: rid2 }); ok(r.status === 200, '第2次予選を再開');
    r = await raw('/api/admin/submission/edit', { judge: 'B', dance: 'ワルツ', marks: rng(1, 8) }); r = await raw('/api/admin/submission/edit', { judge: 'D', dance: 'ワルツ', marks: rng(1, 8) });
    r = await raw('/api/admin/submission/edit', { judge: 'B', dance: 'タンゴ', marks: rng(1, 8) }); r = await raw('/api/admin/submission/edit', { judge: 'D', dance: 'タンゴ', marks: rng(1, 8) });
    r = await raw('/api/admin/round/close', {}); ok(r.status === 200, '修正して終了');
    t = await tab(rid2); ok(t && !t.waiting && t.couples.length === 8 && !t.confirmed && t.stale, '通過者が変わったので「案」に戻り、注意が出る(stale)');
    w = await page('/print.html'); txt = w.document.getElementById('page').textContent; ok(/作り直してください/.test(txt) && /案/.test(txt), '印刷にも「作り直してください」の注意'); w.close();
    w = await page('/admin.html'); ok(/に戻しました/.test(w.document.getElementById('heatPanel').textContent), '運営画面にも注意'); w.close();
    // ===== 確定 → 開始(ヒート指定なし) =====
    await call('/api/admin/heats/set', { key: rid2, count: 1, confirmed: true }); t = await tab(rid2); ok(t.confirmed && !t.stale, '作り直して確定');
    r = await raw('/api/admin/round/start', { name: '準決勝', type: 'check', dances: D2, couples: rng(1, 8), required: 4 });
    ok(r.status === 200 && r.j.round.heats.length === 1 && r.j.round.heats[0].length === 8, '準決勝: 確定済みの1ヒートで開始');
    const rid3 = r.j.round.id; await sendAll(rid3, same(rng(1, 4))); await call('/api/admin/round/close', {});
    // ===== 開始時に別のヒート分けにしたら、ヒート表も実際のヒートに置き換わる =====
    await call('/api/admin/heats/set', { key: rid3, count: 1, confirmed: true });
    r = await raw('/api/admin/round/start', { name: '準決勝2', type: 'check', dances: D2, couples: rng(1, 4), required: 2, heats: [[1, 2], [3, 4]] });
    t = await tab(rid3); ok(r.status === 200 && t.used && t.heats.length === 2 && t.confirmed, '開始時に変更したヒート分けが、ヒート表の記録になる');
    // 決勝(順位法)には新しいヒート表は作られない
    const rid4 = r.j.round.id; await sendAll(rid4, same([1, 2])); await call('/api/admin/round/close', {});
    await call('/api/admin/round/start', { name: '決勝', type: 'rank', dances: D2, couples: [1, 2] });
    st = await call('/api/admin/status'); ok(st.heatPlan.tables.length === 5 && !!st.round, '決勝は順位法(ヒートなし)で開始できる: 表' + st.heatPlan.tables.length + '件');
    ok(JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8')).sections[0].heatTables.first.confirmed === true, 'state.json にヒート表が保存される');
    const lg = fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => /^heat-/.test(x.action || ''));
    ok(lg.some((x) => x.action === 'heat-confirm' && x.forced) && lg.some((x) => x.action === 'heat-draft'), '確定・案・強制確定の記録がログに残る');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
