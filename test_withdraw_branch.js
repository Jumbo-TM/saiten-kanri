'use strict';
// 棄権(段階4: 単科戦の種目ごとの棄権と警告)の通し試験: 分岐の直前の棄権(親から子へ)・種目ごとの棄権・決勝(棄権)・他の種目の棄権の確認(出場する/この種目も棄権)・総合成績 (jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wdb-')), PORT = 20300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', T = 'タンゴ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const tab = async (k) => (await call('/api/admin/status')).heatPlan.tables.find((t) => t.key === k);
const sendAll = async (rid, marks, dances) => { for (const j of J) for (const d of dances) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks }); };
const S = require('./skating.js'), VW = 'ヴィニーズワルツ';
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'WDB', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T, VW], couples: rng(1, 12), required: 8, heats: [rng(1, 12)] }); const r1 = r.j.round.id;
    await sendAll(r1, rng(1, 8), [W, T, VW]); await call('/api/admin/round/close', {});
    await call('/api/admin/branch/flag', { roundId: r1, on: true });
    // ===== 1. 分岐の直前のラウンドの後の棄権(全種目共通)。親で入力 → 分岐できる =====
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: true }); ok(r.status === 200, '(準備)分岐の直前のラウンドの後に、8番の棄権を入力');
    r = await raw('/api/admin/branch', { dances: [W, T, VW], heats: 2, roundName: '準決勝' }); ok(r.status === 200, '棄権が入っていても分岐できる: ' + (r.j.error || ''));
    const secs = r.j.sections, kW = secs.find((x) => x.branch && x.branch.abbr === 'W'), kT = secs.find((x) => x.branch && x.branch.abbr === 'T'), kV = secs.find((x) => x.branch && x.branch.abbr === 'V');
    const ks = (k) => call('/api/admin/status?sec=' + k.id), ktab = async (k) => (await ks(k)).heatPlan.tables.find((t) => t.key === 'first');
    let t0 = await ktab(kW);
    ok(t0.couples.join() === rng(1, 7).join() && t0.withdrawn.join() === '8' && !t0.stale, '各種目の最初のラウンドの組は、棄権の8番を除いた7組(案のまま): ' + t0.couples + ' / stale=' + t0.stale);
    ok((await ks(kT)).entries.some((e) => e.no === 8), '子の出場者(entries)には8番が残る(記録は書き換えない)');
    // 親は、どの種目も始まっていなければ、分岐後も入力・取り消しできる
    let pst = await call('/api/admin/status?sec=s1'); ok(pst.results[r1].wd.can === true, '分岐後も、どの種目も始まっていなければ親で棄権を入力できる(can=true)');
    r = await raw('/api/admin/withdraw', { sectionId: 's1', roundId: r1, no: 7, withdrawn: true }); ok(r.status === 200, '分岐後に親で7番の棄権を追加');
    t0 = await ktab(kT); ok(t0.couples.join() === rng(1, 6).join() && t0.withdrawn.join() === '7,8' && !t0.stale, '全種目の最初のラウンドの組が6組になる: ' + t0.couples);
    r = await raw('/api/admin/withdraw', { sectionId: 's1', roundId: r1, no: 7, withdrawn: false }); ok(r.status === 200 && (await ktab(kW)).couples.join() === rng(1, 7).join(), '取り消すと7組に戻る');
    // 種目別のヒート表が確定している間は、親で変更できない
    await call('/api/admin/heats/set', { sectionId: kW.id, key: 'first', kind: 'heat', count: 1, confirmed: true });
    r = await raw('/api/admin/withdraw', { sectionId: 's1', roundId: r1, no: 7, withdrawn: true }); ok(r.status === 409 && /確定/.test(r.j.error), '子のヒート表が確定中は、親の棄権を変更できない: ' + r.j.error);
    await call('/api/admin/heats/set', { sectionId: kW.id, key: 'first', kind: 'heat', count: 1, confirmed: false });
    // 参加組に棄権者を入れて開始 → 400
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '準決勝', type: 'check', dances: [W], couples: rng(1, 8), required: 6, heats: [rng(1, 8)] }); ok(r.status === 400 && /棄権/.test(r.j.error), '棄権した8番を子の参加組に入れると拒否: ' + r.j.error);
    // ===== 2. ワルツ: 準決勝(7組→6組通過)。始まると親の棄権は変更できない =====
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '準決勝', type: 'check', dances: [W], couples: rng(1, 7), required: 6, heats: [rng(1, 7)] }); ok(r.status === 200, 'ワルツの準決勝を7組で開始: ' + (r.j.error || '')); const wSemi = r.j.round.id;
    r = await raw('/api/admin/withdraw', { sectionId: 's1', roundId: r1, no: 7, withdrawn: true }); ok(r.status === 409, '種目が始まったら、親の棄権は変更できない: ' + r.j.error);
    ok((await call('/api/admin/status?sec=s1')).results[r1].wd.code === 'started', '(案内 code=started)');
    await sendAll(wSemi, rng(1, 6), [W]); await call('/api/admin/round/close', { sectionId: kW.id });
    let wst = await ks(kW); ok(wst.results[wSemi].wd.can === true, '子でも結果表に棄権ボタンが出せる(can=true)');
    r = await raw('/api/admin/withdraw', { sectionId: kW.id, roundId: wSemi, no: 7, withdrawn: true }); ok(r.status === 400, '準決勝で落ちた7番は棄権にできない');
    r = await raw('/api/admin/withdraw', { sectionId: kW.id, roundId: wSemi, no: 6, withdrawn: true }); ok(r.status === 200, 'ワルツの準決勝を通過した6番の、決勝の棄権を入力: ' + (r.j.error || ''));
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '決勝', type: 'rank', dances: [W], couples: rng(1, 6) }); ok(r.status === 400 && /棄権/.test(r.j.error), '6番を決勝の参加組に入れると拒否');
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '決勝', type: 'rank', dances: [W], couples: rng(1, 5) }); ok(r.status === 200, 'ワルツの決勝を5組で開始: ' + (r.j.error || ''));
    const ranks = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 };
    for (const j of J) await call('/api/submit', { type: 'rank', roundId: r.j.round.id, judge: j, dance: W, ranks });
    await call('/api/admin/round/close', { sectionId: kW.id });
    wst = await ks(kW); const wfx = wst.results[r.j.round.id];
    ok(wfx.fin && wfx.fin.total === 6 && wfx.fin.held === 5 && wfx.fin.withdrawn.join() === '6' && wfx.fin.below === 7, '決勝(棄権): 進出6・実施5・棄権6番・準決勝落ちの最上位は7位: ' + JSON.stringify(wfx.fin));
    // ===== 3. 他の種目の棄権の確認(タンゴ・ヴィニーズワルツ) =====
    let tst = await ks(kT);
    ok(tst.wdAsk.length === 1 && tst.wdAsk[0].no === 6 && tst.wdAsk[0].from[0].abbr === 'W' && tst.wdAsk[0].from[0].after === '準決勝', 'タンゴ: ワルツで棄権した6番の確認が出る(8番は親の棄権なので出ない): ' + JSON.stringify(tst.wdAsk));
    r = await raw('/api/admin/round/start', { sectionId: kT.id, name: '準決勝', type: 'check', dances: [T], couples: rng(1, 7), required: 5, heats: [rng(1, 7)] }); ok(r.status === 409 && /他の種目/.test(r.j.error), '確認が済むまで、その組を含むラウンドは開始できない: ' + r.j.error);
    r = await raw('/api/admin/withdraw/ask', { sectionId: kT.id, no: 3, action: 'enter' }); ok(r.status === 400, '確認が必要でない組には操作できない');
    // この種目も棄権(最初のラウンドの前)→ 取り消し → 確認が戻る → もう一度
    r = await raw('/api/admin/withdraw/ask', { sectionId: kT.id, no: 6, action: 'withdraw' }); ok(r.status === 200, 'タンゴ: 「この種目も棄権にする」: ' + (r.j.error || ''));
    tst = await ks(kT); ok(tst.wdAsk.length === 0 && tst.firstWd.join() === '6,8', '確認は消え、最初のラウンドの棄権は6・8番');
    t0 = await ktab(kT); ok(t0.couples.join() === '1,2,3,4,5,7' && !t0.stale, 'タンゴの最初のラウンドの組は6組(6・8番を除く)');
    r = await raw('/api/admin/withdraw/ask', { sectionId: kT.id, no: 6, action: 'cancel' }); ok(r.status === 200 && (await ks(kT)).wdAsk.length === 1, '(始まる前なら)取り消せる。確認が戻る');
    await raw('/api/admin/withdraw/ask', { sectionId: kT.id, no: 6, action: 'withdraw' });
    r = await raw('/api/admin/round/start', { sectionId: kT.id, name: '準決勝', type: 'check', dances: [T], couples: [1, 2, 3, 4, 5, 6, 7], required: 5, heats: [[1, 2, 3, 4, 5, 6, 7]] }); ok(r.status === 400 && /棄権/.test(r.j.error), '棄権にした6番は参加組に入れられない');
    r = await raw('/api/admin/round/start', { sectionId: kT.id, name: '準決勝', type: 'check', dances: [T], couples: [1, 2, 3, 4, 5, 7], required: 5, heats: [[1, 2, 3, 4, 5, 7]] }); ok(r.status === 200, 'タンゴの準決勝を6組で開始: ' + (r.j.error || '')); const tSemi = r.j.round.id;
    r = await raw('/api/admin/withdraw/ask', { sectionId: kT.id, no: 6, action: 'cancel' }); ok(r.status === 409, '始まったら取り消せない');
    await sendAll(tSemi, rng(1, 5), [T]); await call('/api/admin/round/close', { sectionId: kT.id });
    r = await raw('/api/admin/round/start', { sectionId: kT.id, name: '決勝', type: 'rank', dances: [T], couples: rng(1, 5) }); ok(r.status === 200, 'タンゴの決勝を5組で開始: ' + (r.j.error || ''));
    for (const j of J) await call('/api/submit', { type: 'rank', roundId: r.j.round.id, judge: j, dance: T, ranks });
    await call('/api/admin/round/close', { sectionId: kT.id });
    // ヴィニーズワルツ: 6番の確認が2種目ぶん(ワルツ=準決勝のあと / タンゴ=最初のラウンドの前)
    let vst = await ks(kV); ok(vst.wdAsk.length === 1 && vst.wdAsk[0].from.length === 2, 'ヴィニーズワルツ: 6番について、ワルツとタンゴの両方が出る: ' + JSON.stringify(vst.wdAsk));
    const pw = await page('/admin.html'); await sleep(500); pw.document.querySelector(`#subTabs [data-sec="${kV.id}"]`).click(); await sleep(900);
    const wa = pw.document.getElementById('wdAsk');
    ok(/#6/.test(wa.textContent) && /ワルツ/.test(wa.textContent) && /タンゴ/.test(wa.textContent) && !!wa.querySelector('[data-ask=enter]') && !!wa.querySelector('[data-ask=withdraw]'), '運営画面: 確認の文と「出場する」「この種目も棄権にする」ボタンが出る: ' + wa.textContent.slice(0, 120));
    wa.querySelector('[data-ask=enter][data-no="6"]').click(); await sleep(900);
    ok((await ks(kV)).wdAsk.length === 0 && (await ks(kV)).wdConfirm.join() === '6', '運営画面の「出場する」で確認が消える(記録される)');
    ok(/確認済み/.test(pw.document.getElementById('wdAsk').textContent), '運営画面: 確認済みの表示が出る');
    r = await raw('/api/admin/withdraw/ask', { sectionId: kV.id, no: 6, action: 'reset' }); ok(r.status === 200 && (await ks(kV)).wdAsk.length === 1, '「出場する」を取り消すと確認が戻る');
    await raw('/api/admin/withdraw/ask', { sectionId: kV.id, no: 6, action: 'enter' });
    r = await raw('/api/admin/round/start', { sectionId: kV.id, name: '準決勝', type: 'check', dances: [VW], couples: rng(1, 7), required: 6, heats: [rng(1, 7)] }); ok(r.status === 200, '確認が済めば開始できる(6番は出場): ' + (r.j.error || '')); const vSemi = r.j.round.id;
    await sendAll(vSemi, rng(1, 6), [VW]); await call('/api/admin/round/close', { sectionId: kV.id });
    r = await raw('/api/admin/round/start', { sectionId: kV.id, name: '決勝', type: 'rank', dances: [VW], couples: rng(1, 6) }); ok(r.status === 200, 'ヴィニーズワルツの決勝を6組で開始');
    const ranksV = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 }; for (const j of J) await call('/api/submit', { type: 'rank', roundId: r.j.round.id, judge: j, dance: VW, ranks: ranksV });
    await call('/api/admin/round/close', { sectionId: kV.id });
    // ===== 4. 総合成績 =====
    const o = (await call('/api/admin/status?sec=s1')).overall; ok(o && o.status === 'done', '総合成績が集計できる: ' + (o && (o.error || o.status)));
    const row = (n) => o.rows.find((q) => q.no === n);
    ok(o.dances.map((d) => d.key).join() === 'W,T,V', '種目の順はW,T,V');
    ok(row(6).cells[0].kind === 'fwd' && row(6).cells[0].full === '決勝(棄権)' && row(6).cells[0].abbr === '決(棄)' && row(6).cells[0].score === 6, 'ワルツの6番: 「決勝(棄権)」・略称「決(棄)」・成績点 (実施5+1+進出6)/2=6: ' + JSON.stringify(row(6).cells[0]));
    ok(row(6).cells[1].kind === 'out' && row(6).cells[1].round === '準決勝' && row(6).cells[1].score === 7, 'タンゴの6番(最初のラウンド前に棄権): 準決勝落ちの扱い・参加8組に数えて (5+8+1)/2=7: ' + JSON.stringify(row(6).cells[1]));
    ok(row(6).cells[2].kind === 'final' && row(6).cells[2].place === 6, 'ヴィニーズワルツの6番は出場して6位');
    ok(row(6).total === 19 && row(6).place === 6 && row(6).label === '第6位', '6番: 合計19・6位(一部の種目だけの棄権は、総合成績の欄は通常の書き方): ' + row(6).total + ' ' + row(6).place + ' ' + row(6).label);
    ok(row(7).cells[0].score === 7.5 && row(8).cells[0].score === 7.5 && row(8).cells[0].round === '準決勝', 'ワルツの7番・8番(親で棄権)は準決勝落ちで同じ成績点 (6+8+1)/2=7.5: ' + JSON.stringify(row(8).cells[0]));
    ok(row(7).place === 7 && row(8).place === 7, '7番と8番は同順位(7位)');
    ok([9, 10, 11, 12].every((n) => row(n).place === 9 && row(n).cells[0].round === '第1次予選' && row(n).cells[0].score === 10.5), '第1次予選落ち: (8+12+1)/2=10.5・9位(棄権を数えても帯が崩れない)');
    r = await raw('/api/admin/overall/export', { sectionId: 's1', abbr: 'abbr' }); ok(r.status === 200 && r.j.count === 12 && r.j.data && r.j.data.length > 500, '最終結果のExcel出力が通る(決勝(棄権)を含んでも): ' + r.status + ' ' + (r.j.error || ''));
    const xb = Buffer.from(r.j.data || '', 'base64'); const xf = path.join(tmp, 'ov.xlsx'); fs.writeFileSync(xf, xb); const zt = require('child_process').spawnSync('unzip', ['-p', xf], { maxBuffer: 1 << 26 }); ok(/決\(棄\)/.test(zt.stdout.toString('utf8')), 'Excelに略称「決(棄)」が入る');
    // 全種目が「決勝(棄権)」の組は、総合成績の欄も「決勝(棄権)」
    const u = S.overallFromSections({ couples: [{ no: 1 }, { no: 2 }, { no: 3 }], dances: [
      { key: 'W', name: W, rounds: [{ name: '準決勝', entered: 3, advanced: 3 }], finalists: { 1: { place: 1, avg: 1 }, 2: { place: 2, avg: 2 } }, out: {}, fwd: { 3: { score: 3 } } },
      { key: 'T', name: T, rounds: [{ name: '準決勝', entered: 3, advanced: 3 }], finalists: { 1: { place: 1, avg: 1 }, 2: { place: 2, avg: 2 } }, out: {}, fwd: { 3: { score: 3 } } }], bandLabels: ['準決勝'], finalSize: 6 });
    const u3 = u.rows.find((q) => q.no === 3); ok(u3.label === '決勝(棄権)' && u3.place === 3 && u3.cells.every((c) => c.abbr === '決(棄)'), '全種目が決勝(棄権)なら総合の欄も「決勝(棄権)」(順位は成績点から3位): ' + JSON.stringify(u3.label + u3.place));
    // ===== 5. 運営画面 =====
    const pp = await page('/admin.html'); await sleep(500); pp.document.querySelector('#subTabs [data-sec="s1"]').click(); await sleep(900);
    pp.document.querySelector('#subTabs [data-ov]').click(); await sleep(500); const oc = pp.document.getElementById('overallCard'); ok(!!oc && /決勝\(棄権\)|決\(棄\)/.test(oc.textContent), '運営画面: 総合成績に「決勝(棄権)」が出る: ' + (oc ? oc.textContent.slice(0, 80) : 'なし'));
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  console.log(`withdraw_branch: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
