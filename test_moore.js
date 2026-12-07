'use strict';
// moore型(第1予選の前から種目別に分岐)+ ラウンド名の表記ゆれ の通し試験(jsdom が必要)
//  1 親のラウンド0個で分岐 / 欠場は子にコピーしない / シード設定のコピー  2 取り消し(未開始のみ)
//  3 通し: W・T を第1次予選から別々に流し、総合成績を数え直しと照合(bandLabels は子のラウンド名から)
//  4 表記ゆれ(abbr/full・ラウンド開始時の正規化)  5 運営画面(分岐カード・取り消しボタン)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const S = require('./skating.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-')), PORT = 19600 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return true; }; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), W = 'ワルツ', T = 'タンゴ';
function rngSeed(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }
const R = rngSeed(Number(process.env.SEED || 20261113));
const strength = {}; rng(1, 60).forEach((n) => { strength[n] = R() * 10; });
const view = (nos, noise) => J.map(() => Object.fromEntries(nos.map((n) => [n, strength[n] + (R() - 0.5) * noise])));
const checks = (nos, need, noise) => view(nos, noise).map((v) => nos.slice().sort((a, b) => v[b] - v[a]).slice(0, need).sort((a, b) => a - b));
const rankings = (nos, noise) => view(nos, noise).map((v) => { const o = nos.slice().sort((a, b) => v[b] - v[a]), x = {}; o.forEach((n, i) => (x[n] = i + 1)); return x; });
function oracleAdvance(nos, marks, need) { const t = Object.fromEntries(nos.map((n) => [n, 0])); marks.forEach((m) => m.forEach((n) => t[n]++)); const cut = nos.map((n) => t[n]).sort((a, b) => b - a)[need - 1]; return nos.filter((n) => t[n] >= cut); }
async function playCheck(secId, name, dance, nos, need) {
  const k = Math.ceil(nos.length / 12), hs = Array.from({ length: k }, (_, i) => nos.filter((_, j) => j % k === i));
  const r = await raw('/api/admin/round/start', { sectionId: secId, name, type: 'check', dances: [dance], couples: nos, required: need, heats: hs }); if (r.status !== 200) throw new Error(name + ' 開始失敗: ' + (r.j.error || r.status));
  const rid = r.j.round.id, per = checks(nos, need, 4);
  for (let i = 0; i < J.length; i++) await call('/api/submit', { type: 'check', roundId: rid, judge: J[i], dance, marks: per[i] });
  const cl = await raw('/api/admin/round/close', { sectionId: secId }); if (cl.status !== 200) throw new Error(name + ' 終了失敗: ' + (cl.j.error || cl.status));
  let st = await call('/api/admin/status?sec=' + secId), res = st.results[rid];
  if (res.status === 'needDecision') { await call('/api/admin/decision', { sectionId: secId, roundId: rid, nodeId: rid, mode: 'all' }); res = (await call('/api/admin/status?sec=' + secId)).results[rid]; }
  const exp = oracleAdvance(nos, per, need);
  ok(res.status === 'done' && JSON.stringify(res.advance.map(Number).sort((a, b) => a - b)) === JSON.stringify(exp), `${secId} ${name}: 通過者が数え直しと一致(${exp.length}組)`);
  return { nos, adv: res.advance.map(Number).sort((a, b) => a - b), name };
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    // ===== 4. 表記ゆれ(skating.js) =====
    const outCell = (nm) => S.overallFromSections({ couples: [{ no: 1 }], dances: [{ key: 'W', name: W, rounds: [{ name: nm, entered: 10, advanced: 5 }], finalists: {}, out: { 1: 0 } }], bandLabels: ['準決勝'] }).rows[0].cells[0];
    for (const nm of ['第1予選', '第1次予選', '1予選', '第１次予選', '１予選']) { const c = outCell(nm); ok(c.full === '1予選' && c.abbr === '1予選' && S.abbrRound(nm) === '1予選', `「${nm}」→ full/abbr とも「1予選」: ${c.full}/${c.abbr}`); }
    ok(outCell('第３次予選').full === '3予選' && outCell('第３次予選').abbr === '3予選', '全角「第３次予選」→「3予選」');
    ok(outCell('最終予選').full === '終予選' && outCell('準々決勝').full === '準々決勝' && outCell('準々決勝').abbr === '準々決', '最終予選=終予選・準々決勝はそのまま');

    // ===== 1. 親のラウンド0個で分岐 =====
    const entries = rng(1, 16).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    entries[15].absent = true; entries[14].seed = 2; // 16番は欠場・15番は第2ラウンドからのシード
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'MOORE', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let st = await call('/api/admin/status'), bp = st.branchPlan;
    ok(bp && bp.ready && bp.zero && bp.roundId === null && bp.firstRound === '第1次予選' && bp.couples === 14 && bp.entries === 15 && bp.firstRoundChoices.includes('第1次予選'), 'ラウンド0個でも分岐プランが出る(最初のラウンド名=第1次予選): ' + JSON.stringify(bp));
    let r = await raw('/api/admin/branch/flag', { sectionId: 's1', roundId: 'x', on: true }); ok(r.status === 409, 'ラウンドがないと「次から分ける」の設定は不要(409)');
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [], heats: 2 }); ok(r.status === 400, '種目が空は拒否');
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [W, T], heats: 2, roundName: '第1予選' });
    ok(r.status === 200 && r.j.sections.length === 3 && r.j.branchOut && r.j.branchOut.roundId === null && r.j.branchOut.roundName === null && r.j.branchOut.firstRound === '第1次予選', '親のラウンド0個で分岐できる(以前は409): ' + (r.j.error || '') + ' / 最初のラウンド名「第1予選」→「第1次予選」');
    const kW = r.j.sections.find((x) => x.branch && x.branch.abbr === 'W'), kT = r.j.sections.find((x) => x.branch && x.branch.abbr === 'T');
    ok(kW.name === 'プロ ボールルーム W' && kW.entries === 15 && kW.panel.join() === J.join() && kW.branch.roundId === null && kW.branch.firstRound === '第1次予選' && kW.state === 'ready', '子: 名前・審査員コピー・欠場を除く15組');
    const kst = await call('/api/admin/status?sec=' + kW.id);
    ok(!kst.entries.some((e) => e.no === 16) && kst.entries.find((e) => e.no === 3).male === '男3' && kst.entries.find((e) => e.no === 15).seed === 2 && kst.event.dances.join() === W && kst.branchFrom.abbr === 'W', '子: 欠場16番はコピーされない・氏名・シード設定(15番=2)がコピー');
    const t0 = kst.heatPlan.tables.find((t) => t.key === 'first');
    ok(t0 && t0.couples.length === 14 && !t0.couples.includes(15) && t0.heats.length === 2, '子の最初のヒート案: シード(15番)を除く14組・2ヒート');
    ok((await call('/api/admin/status?sec=s1')).sections[0].kids.map((k) => k.abbr).join('') === 'WT', '親に子の一覧');
    // 親は閲覧のみ
    r = await raw('/api/admin/round/start', { sectionId: 's1', name: 'x', type: 'check', dances: [W], couples: rng(1, 8), required: 4, heats: [rng(1, 8)] }); ok(r.status === 409, '親ではラウンドを開始できない');
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [W], heats: 1 }); ok(r.status === 409, '二重に分岐できない');
    // ===== 2. 取り消し =====
    r = await raw('/api/admin/branch/undo', { sectionId: 's1' }); ok(r.status === 200 && r.j.sections.length === 1 && !r.j.branchOut, '子がすべて未開始なら分岐を取り消せる');
    r = await raw('/api/admin/branch/undo', { sectionId: 's1' }); ok(r.status === 409, '分岐していないと取り消せない');
    ok((await call('/api/admin/status?sec=s1')).branchPlan.zero === true, '取り消し後は、また分岐できる');
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [W, T], heats: 2 }); ok(r.status === 200 && r.j.branchOut.firstRound === '第1次予選', '再分岐(最初のラウンド名の既定=第1次予選)');
    const kids = r.j.sections.filter((x) => x.branch), kW2 = kids.find((x) => x.branch.abbr === 'W'), kT2 = kids.find((x) => x.branch.abbr === 'T');
    // 子Wの第1次予選を開始 → 取り消せない
    const start = rng(1, 14), seed = 15;
    const wr1 = await playCheck(kW2.id, '第1予選', W, start, 8); // 名前「第1予選」→「第1次予選」で保存される
    ok((await call('/api/admin/status?sec=' + kW2.id)).rounds[0].name === '第1次予選', 'ラウンド開始で「第1予選」→保存名「第1次予選」');
    r = await raw('/api/admin/branch/undo', { sectionId: 's1' }); ok(r.status === 409 && r.j.branch === 'started', '子が開始済みなら取り消せない: ' + (r.j.error || ''));
    ok((await call('/api/admin/status?sec=s1')).sections.length === 3, '拒否のあとも子は残る');
    // ===== 3. 通し(W: 第1次予選→準決勝→決勝 / T: 第1次予選→第2次予選→準決勝→決勝)=====
    const rec = {};
    const finish = async (k, d, dn, rounds) => { // rounds: 実施済みのラウンド記録の配列
      const last = rounds[rounds.length - 1], fr = await raw('/api/admin/round/start', { sectionId: k.id, name: '決勝', type: 'rank', dances: [d], couples: last.adv });
      ok(fr.status === 200, dn + ' 決勝開始(' + last.adv.length + '組): ' + (fr.j.error || ''));
      const rk = rankings(last.adv, 3); for (let i = 0; i < J.length; i++) await call('/api/submit', { type: 'rank', roundId: fr.j.round.id, judge: J[i], dance: d, ranks: rk[i] });
      await raw('/api/admin/round/close', { sectionId: k.id });
      rec[dn] = { rounds, exp: S.rankSingleDance(Object.fromEntries(last.adv.map((n) => [n, rk.map((x) => x[n])]))) };
    };
    const w2 = await playCheck(kW2.id, '準決勝', W, wr1.adv.concat([seed]).sort((a, b) => a - b), 6); // シード15番は第2ラウンドから
    await finish(kW2, W, 'W', [wr1, w2]);
    const tr1 = await playCheck(kT2.id, '第1次予選', T, start, 10), tr2 = await playCheck(kT2.id, '第2次予選', T, tr1.adv.concat([seed]).sort((a, b) => a - b), 8), tr3 = await playCheck(kT2.id, '準決勝', T, tr2.adv, 6);
    await finish(kT2, T, 'T', [tr1, tr2, tr3]);
    const o = (await call('/api/admin/status?sec=s1')).overall;
    ok(o && o.status === 'done' && o.dances.map((d) => d.key).join() === 'W,T' && o.rows.length === 16, '両種目が終わると総合成績が出る: ' + (o && (o.status + ' ' + (o.error || '') + o.waiting)));
    // 数え直し
    const drop = (e, a) => (e + a + 1) / 2, score = (n, x) => {
      if (x.exp[n]) return x.exp[n].avg;
      for (const q of x.rounds) { if (!q.nos.includes(n)) continue; if (!q.adv.includes(n)) return drop(q.nos.length, q.adv.length); }
      throw new Error(n + '番の結果が見つからない');
    };
    const actors = rng(1, 15), tot = {}, cell = {};
    for (const n of actors) { cell[n] = [score(n, rec.W), score(n, rec.T)]; tot[n] = cell[n][0] + cell[n][1]; }
    const rows = o.rows.filter((q) => !q.absent); let bad = 0;
    for (const q of rows) { if (Math.abs(q.total - tot[q.no]) > 1e-9 || q.cells.some((c, i) => Math.abs(c.score - cell[q.no][i]) > 1e-9)) { bad++; console.log('  差', q.no, q.total, tot[q.no]); } const exp = 1 + rows.filter((x) => tot[x.no] < tot[q.no] - 1e-9).length; if (q.place !== exp) { bad++; console.log('  順位差', q.no, q.place, exp); } }
    ok(rows.length === 15 && bad === 0, '15組の成績点・合計・順位(同点は同順位で次を飛ばす)が数え直しと一致: 不一致 ' + bad);
    ok(o.rows[15].no === 16 && o.rows[15].absent && o.rows[15].place === 16 && o.rows[15].cells.every((c) => c.kind === 'absent' && c.score === 16), '欠場(16番)は最後・出場15組の次の16位・成績点16');
    ok(o.bandLabels.join() === '準決勝,第2次予選,第1次予選', 'bandLabels は子のラウンド名から(最後のラウンドから逆順・重複なし): ' + o.bandLabels);
    ok(rows.filter((q) => q.place <= 6).every((q) => q.label === `第${q.place}位` && q.band === null) && rows.filter((q) => q.place > 6).every((q) => q.band === S.bandOf(q.place, o.bandLabels, 6) && q.label === q.band.replace('第1次予選', '1予選').replace('第2次予選', '2予選')), '総合成績の欄: 6位まで=第N位、7位以降=帯のラウンド名: ' + [...new Set(rows.filter((q) => q.place > 6).map((q) => q.place + ':' + q.label))].join(' '));
    const seedRow = rows.find((q) => q.no === 15); ok(!!seedRow && seedRow.cells.every((c) => c.kind === 'final' || c.round !== '第1次予選'), 'シード15番は第1次予選で落ちた扱いにならない');
    const dropped1 = rows.filter((q) => q.cells.some((c) => c.kind === 'out' && c.round === '第1次予選')); ok(dropped1.every((q) => q.cells.every((c) => c.kind !== 'out' || c.roundAbbr === S.abbrRound(c.round))) && dropped1.some((q) => q.cells.some((c) => c.roundAbbr === '1予選')), '第1次予選で落ちた組の表記は「1予選」');
    const x = await raw('/api/admin/overall/export', { sectionId: 's1', range: 'all', abbr: 'full', scores: 'yes' }); ok(x.status === 200 && x.j.count === 15, '最終結果のExcel出力まで通る: ' + x.status + ' ' + (x.j.error || x.j.count));
    { const wo = await page('/admin.html'); const d = wo.document, tabs = [...d.querySelectorAll('#subTabs .sbt')]; const ft = tabs.find((t) => /最終結果/.test(t.textContent));
      ok(tabs.length >= 3 && /親\(分岐前\)/.test(d.getElementById('subTabs').textContent) && !!ft, '親(ラウンド0個で分岐)の小タブ: 親(分岐前)・子・最終結果'); if (ft) { ft.click(); await sleep(1200); }
      ok(!(wo._alerts || []).length && /準決勝|1予選|第1位/.test(d.body.textContent) && d.querySelectorAll('table tbody tr').length >= 15, '「最終結果」タブが崩れず15組以上の行が出る(アラートなし): ' + (wo._alerts || []).join('|')); wo.close(); }
    console.log(`  (参考) W: ${rec.W.rounds.map((q) => q.adv.length).join('→')} / T: ${rec.T.rounds.map((q) => q.adv.length).join('→')}`);
    // 分岐前の親のカード・取り消しボタンの画面
    await call('/api/admin/section/add', {}); const s2 = (await call('/api/admin/status')).sections.slice(-1)[0].id;
    await call('/api/admin/event', { sectionId: s2, parsed: { entries: rng(1, 6).map((i) => ({ no: i, reg: 'R' + i, male: 'm' + i, female: 'f' + i })), meta: { competition: 'M2', category: 'シニア', section: 'ラテン' }, source: 't' } });
    // ===== 5. 運営画面 =====
    let w = await page('/admin.html'); w.document.querySelector('.stab[data-sec="' + s2 + '"]').click(); await sleep(1200);
    const card = w.document.getElementById('branchCard'), bo = card.querySelector('[data-act=bopen]');
    ok(!!bo && /最初から種目別/.test(card.textContent), '分岐前の親(ラウンド0個)に「種目別に分岐…」が出る');
    bo.click(); await sleep(300); const mb = w.document.getElementById('mB').textContent;
    ok(w.document.getElementById('ovl').classList.contains('show') && /第1次予選/.test(mb) && /シニア ラテン C/.test(mb) && w.document.querySelectorAll('#mB input[data-d]').length === 5, '分岐ダイアログ: 5種目・既定の最初のラウンド=第1次予選');
    const go = [...w.document.querySelectorAll('#mBtn button')].find((b) => b.classList.contains('pri')); ok(!go.disabled, 'ラウンドがなくても「分岐する」が押せる');
    go.click(); await sleep(1200);
    ok(/分岐済み/.test(w.document.getElementById('branchCard').textContent) && !!w.document.querySelector('#branchCard [data-act=bundo]') && !w.document.querySelector('#branchCard [data-act=bundo]').disabled && /親\(分岐前\)/.test(w.document.getElementById('subTabs').textContent), '分岐後: 親カードに「分岐を取り消す」・小タブは「親(分岐前)」');
    w.document.querySelector('#branchCard [data-act=bundo]').click(); await sleep(1200);
    ok((w._confirms || []).length === 1 && (await call('/api/admin/status?sec=' + s2)).sections.filter((x) => x.branch && x.branch.sectionId === s2).length === 0 && !(await call('/api/admin/status?sec=' + s2)).branchOut, '画面の「分岐を取り消す」で子が削除される'); w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
