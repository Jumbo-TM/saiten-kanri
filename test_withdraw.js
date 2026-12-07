'use strict';
// 棄権(段階2: 予選の棄権)の通し試験: 保存(sec.withdrawals)・ヒート表の組から除外・確定中は拒否・取り消し・次ラウンド開始後は不可・開始時の拒否・再開で取り消し・総合成績での扱い・運営画面のボタン (jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-')), PORT = 20100 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', T = 'タンゴ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const tab = async (k) => (await call('/api/admin/status')).heatPlan.tables.find((t) => t.key === k);
const sendAll = async (rid, marks, dances) => { for (const j of J) for (const d of dances) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks }); };
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'WD', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 12), required: 8, heats: [rng(1, 12)] }); const r1 = r.j.round.id;
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 1, withdrawn: true }); ok(r.status === 400, 'ラウンドが終わる前は棄権を入力できない(結果がまだ無い): ' + r.status);
    await sendAll(r1, rng(1, 8), [W, T]); await call('/api/admin/round/close', {});
    let st = await call('/api/admin/status'), x = st.results[r1];
    ok(x.wd && x.wd.can === true && x.wd.withdrawn.length === 0, '結果が出ると棄権ボタンが出せる(can=true)');
    let t = await tab(r1); ok(t.couples.length === 8 && !t.withdrawn.length, '棄権前: 次のラウンドの組は通過の8組');
    // 通過していない組は棄権にできない(落選の扱い)
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 10, withdrawn: true }); ok(r.status === 400 && /通過していない/.test(r.j.error), '落選した組は棄権にできない: ' + r.j.error);
    r = await raw('/api/admin/withdraw', { roundId: 'nothing', no: 1, withdrawn: true }); ok(r.status === 400, '存在しないラウンドは拒否');
    // 棄権を入力 → 次の組から除く(通過枠のぶんの繰り上げはしない)
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: true }); ok(r.status === 200, '通過した組の棄権を入力できる');
    t = await tab(r1); ok(t.couples.join() === rng(1, 7).join() && t.withdrawn.join() === '8' && t.passed === 8, '次のラウンドの組は7組(8番を除く)・繰り上げなし(9番は入らない): ' + t.couples);
    ok((await call('/api/admin/status')).withdrawals.length === 1 && (await call('/api/admin/status')).withdrawals[0].afterRoundId === r1, '記録はセクション側の別リスト(withdrawals)に残る');
    ok((await call('/api/admin/status')).entries.every((e) => !e.absent), '出場者(entries)の欠場の印は変わらない(欠場とは別物)');
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: true }); ok(r.status === 200 && (await call('/api/admin/status')).withdrawals.length === 1, '同じ組を二重に入力しても1件のまま');
    // ヒート表を確定している間は入力・取り消しできない(確定を解除してから)
    await call('/api/admin/heats/set', { key: r1, kind: 'heat', count: 1, confirmed: true });
    ok((await tab(r1)).confirmed, '(準備)ヒート表を確定');
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 7, withdrawn: true }); ok(r.status === 409 && /確定/.test(r.j.error), '確定中は棄権を入力できない: ' + r.j.error);
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: false }); ok(r.status === 409, '確定中は取り消しもできない');
    ok((await call('/api/admin/status')).results[r1].wd.code === 'confirmed', '確定中は、画面にも案内が出せる(code=confirmed)');
    await call('/api/admin/heats/set', { key: r1, kind: 'heat', count: 1, confirmed: false });
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 7, withdrawn: true }); ok(r.status === 200, '確定を解除すると入力できる');
    t = await tab(r1); ok(t.couples.join() === rng(1, 6).join() && !t.confirmed && !t.stale, '2組棄権で6組。ヒート表は案のまま(署名の食い違いなし)');
    // 取り消し
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 7, withdrawn: false }); ok(r.status === 200 && (await tab(r1)).couples.join() === rng(1, 7).join(), '取り消すと組に戻る');
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 7, withdrawn: false }); ok(r.status === 404, '入力されていない棄権の取り消しは404');
    // 次のラウンドの開始
    r = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: [W, T], couples: rng(1, 8), required: 4, heats: [rng(1, 8)] }); ok(r.status === 400 && /棄権/.test(r.j.error), '棄権した組は参加組に入れられない: ' + r.j.error);
    r = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: [W, T], couples: rng(1, 7), required: 4, heats: [rng(1, 7)] }); ok(r.status === 200, '棄権を除いた7組で開始できる: ' + (r.j.error || '')); const r2 = r.j.round.id;
    ok(!JSON.stringify(r.j.round.heats).includes('8') || r.j.round.heats.every((h) => !h.includes(8)), '審査員用のヒートに棄権者は出ない');
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 7, withdrawn: true }); ok(r.status === 409 && /始まって/.test(r.j.error), '次のラウンドが始まったら棄権の入力はできない: ' + r.j.error);
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: false }); ok(r.status === 409, '開始後は取り消しもできない');
    await sendAll(r2, rng(1, 4), [W, T]); await call('/api/admin/round/close', {});
    // 第2次予選を再開すると、そのラウンドの後の棄権は取り消される / 前の棄権は残る
    r = await raw('/api/admin/withdraw', { roundId: r2, no: 4, withdrawn: true }); ok(r.status === 200, '第2次予選の結果が出たあと、通過した4番の棄権を入力');
    ok((await call('/api/admin/status')).withdrawals.length === 2, '(準備)棄権が2件');
    r = await raw('/api/admin/round/reopen', { roundId: r2 }); ok(r.status === 200, '第2次予選を再開');
    const wl = (await call('/api/admin/status')).withdrawals; ok(wl.length === 1 && wl[0].no === 8 && wl[0].afterRoundId === r1, '再開すると、そのラウンドの後の棄権(4番)だけ取り消され、第1次予選の後の棄権(8番)は残る');
    await call('/api/admin/round/close', {});
    // ===== 総合成績: 8番は「第2次予選に進出して落ちた組」として数える =====
    r = await raw('/api/admin/withdraw', { roundId: r2, no: 4, withdrawn: true }); ok(r.status === 200, '(準備)4番の棄権');
    r = await raw('/api/admin/withdraw', { roundId: r2, no: 4, withdrawn: false }); ok(r.status === 200, '(準備)取り消す(分岐前は棄権なしにする)');
    await call('/api/admin/branch/flag', { roundId: r2, on: true });
    r = await raw('/api/admin/withdraw', { roundId: r2, no: 4, withdrawn: true }); ok(r.status === 200, '(準備)分岐の直前のラウンドの後に棄権を入力');
    // (段階4で変更: 分岐の直前のラウンドの後に棄権があっても分岐できる。test_withdraw_branch.js で試験)
    await raw('/api/admin/withdraw', { roundId: r2, no: 4, withdrawn: false });
    r = await raw('/api/admin/branch', { dances: [W], heats: 1, roundName: '決勝' }); ok(r.status === 200, '棄権を取り消すと分岐できる: ' + (r.j.error || ''));
    const kW = r.j.sections.find((x) => x.branch && x.branch.abbr === 'W');
    await call('/api/admin/heats/set', { sectionId: kW.id, key: 'first', confirmed: true });
    let rr = await raw('/api/admin/round/start', { sectionId: kW.id, name: '決勝', type: 'rank', dances: [W], couples: rng(1, 4) }); ok(rr.status === 200, '子の決勝を開始: ' + (rr.j.error || ''));
    const ranks = { 1: 1, 2: 2, 3: 3, 4: 4 }; for (const j of J) await call('/api/submit', { type: 'rank', roundId: rr.j.round.id, judge: j, dance: W, ranks });
    await call('/api/admin/round/close', { sectionId: kW.id });
    const o = (await call('/api/admin/status?sec=s1')).overall; ok(o && o.status === 'done', '総合成績が集計できる: ' + (o && (o.error || o.status)));
    const row = (n) => o.rows.find((q) => q.no === n);
    ok(row(8).cells[0].round === '第2次予選' && row(8).cells[0].score === 6.5, '棄権の8番: 「第2次予選」で落ちた扱い・成績点 (4+8+1)/2=6.5(参加8組に数える): ' + JSON.stringify(row(8).cells[0]));
    ok([5, 6, 7].every((n) => row(n).cells[0].round === '第2次予選' && row(n).cells[0].score === 6.5) && [5, 6, 7, 8].every((n) => row(n).place === 5), '第2次予選落ちの7番まで・8番(棄権)は同じ帯・同順位(5位)');
    ok([9, 10, 11, 12].every((n) => row(n).cells[0].round === '第1次予選' && row(n).cells[0].score === 10.5 && row(n).place === 9), '第1次予選落ち: (8+12+1)/2=10.5・9位(棄権を数えても帯が崩れない)');
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  console.log(`withdraw: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
