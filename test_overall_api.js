'use strict';
// 総合成績のサーバー側の通し試験(jsdom不要): 親→分岐→子(準々→決勝)→ status.overall / 欠場 / 取り込みの欠場列 / 分岐ダイアログの最初のラウンド名
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const IMP = require('./import-entries.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-')), PORT = 19800 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), W = 'ワルツ', T = 'タンゴ';
(async () => {
  // ===== 取り込み: Cancel(欠場)の列 =====
  const hdr = '<Competition>,試験大会\n<Category>,プロ\n<Section>,Standard\n\nEntry No.,Registration No.,Name Male,Name Female,Cancel\n';
  const pr = IMP.parseFile('t.csv', Buffer.from(hdr + '1,R1,m1,f1,\n2,R2,m2,f2,C\n3,R3,m3,f3,c\n4,R4,m4,f4,Ｃ\n5,R5,m5,f5,ｃ\n'));
  ok(pr.errors.length === 0 && pr.entries.filter((e) => e.absent).map((e) => e.no).join() === '2,3,4,5' && !pr.entries[0].absent, 'Cancel列: C・c・Ｃ・ｃ の4通りが欠場、空欄は出場');
  ok(pr.warnings.some((w) => /欠場 4組: 2・3・4・5番/.test(w)), '取り込み時に欠場の要約が出る: ' + pr.warnings);
  ok(['1', '○', 'x', 'yes', 'A', '欠', 'ａ', 'CC'].every((m) => IMP.parseFile('t.csv', Buffer.from(hdr + `1,R1,m,f,${m}\n`)).errors.some((e) => /E列\(Cancel\)/.test(e) && /背番号 1/.test(e))), 'Cancel列にC以外(旧仕様のA・欠も)はエラー。列(E列)と背番号を示す');
  ok(IMP.parseFile('t.csv', Buffer.from('Entry No.,Registration No.,Name Male,Name Female\n1,R1,m,f\n')).entries.every((e) => !e.absent), 'Cancel列なしは全員出場');
  const sh = IMP.parseFile('t.csv', Buffer.from('Entry No.,Registration No.,Name Male,Name Female,cancel ,Seed 1,Seed2\n1,R1,m,f,C,S,S\n2,R2,m,f,,S,\n'));
  ok(sh.errors.length === 0 && sh.entries[0].absent && sh.entries[0].seed === 3 && !sh.entries[1].absent && sh.entries[1].seed === 2 && sh.warnings.some((w) => /シードと欠場の両方が付いた組: 1番/.test(w)), '見出しの揺れ(大小・余計なスペース)を許容。シードと欠場の併記は有効で、警告に「欠場を優先」');
  for (const f of ['Entty_Test_cancel20261124.csv', 'Entty_Test_cancel20261124.xlsx']) { const fp = path.join(__dirname, f); if (fs.existsSync(fp)) { const r = IMP.parseFile(f, fs.readFileSync(fp)); ok(r.errors.length === 0 && r.entries.length === 48 && r.entries.find((e) => e.no === 4).absent && r.entries.find((e) => e.no === 4).seed === 3 && [2, 19, 30].every((n) => r.entries.find((e) => e.no === n).absent), '見本 ' + f + ': エラーなし・48組・2/4/19/30番が欠場・4番はシードも付く'); } }
  { const fp = path.join(__dirname, 'Entty_Test_cancel20261124.csv'); if (fs.existsSync(fp)) { const r = IMP.parseFile('x.csv', fs.readFileSync(fp)); ok(r.entries.filter((e) => e.absent).map((e) => e.no).join() === '2,4,9,19,30', '見本CSV: 欠場は 2・4・9・19・30 の5組(c / Ｃ / ｃ / C / c)'); } }

  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 14).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })); entries[13].absent = true;
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let st = await call('/api/admin/status'); const t0 = st.heatPlan.tables.find((t) => t.key === 'first');
    ok(t0.couples.length === 13 && !t0.couples.includes(14), '欠場(14番)は最初のラウンドの組に入らない: ' + t0.couples.length);
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 14), required: 8, heats: [rng(1, 14)] }); ok(r.status === 400 && /欠場/.test(r.j.error), '欠場の組を参加組に入れると拒否');
    r = await raw('/api/admin/entry/absent', { no: 13, absent: true }); ok(r.status === 200 && r.j.entries.find((e) => e.no === 13).absent === true, '運営画面から欠場の印を付けられる');
    r = await raw('/api/admin/entry/absent', { no: 13, absent: false }); ok(r.status === 200 && !r.j.entries.find((e) => e.no === 13).absent, '印を外せる');
    r = await raw('/api/admin/entry/absent', { no: 99, absent: true }); ok(r.status === 404, '存在しない背番号は拒否');
    // 親: 13組 → 8組通過(9〜13番は親で落ちる)
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 13), required: 8, heats: [rng(1, 13)] }); const rid = r.j.round.id;
    r = await raw('/api/admin/entry/absent', { no: 13, absent: true }); ok(r.status === 409, 'ラウンド開始後は欠場を変更できない');
    for (const j of J) for (const d of [W, T]) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: rng(1, 8) });
    await call('/api/admin/round/close', {});
    ok((await call('/api/admin/status')).overall === null, '分岐前は総合成績なし');
    await call('/api/admin/branch/flag', { roundId: rid, on: true });
    const bp = (await call('/api/admin/status')).branchPlan; ok(bp.ready && bp.firstRound === '準々決勝' && bp.firstRoundChoices.includes('最終予選'), '分岐プラン: 最初のラウンド名の候補');
    r = await raw('/api/admin/branch', { dances: [W, T], heats: 1, roundName: 'x|y' }); ok(r.status === 400, '最初のラウンド名に「|」は不可');
    r = await raw('/api/admin/branch', { dances: [W, T], heats: 1, roundName: '最終予選' }); ok(r.status === 200, '最初のラウンド名「最終予選」で分岐');
    const kW = r.j.sections.find((x) => x.branch && x.branch.abbr === 'W'), kT = r.j.sections.find((x) => x.branch && x.branch.abbr === 'T');
    ok(kW.branch.firstRound === '最終予選' && r.j.branchOut.firstRound === '最終予選', 'ラウンド名が子に入る');
    let o = (await call('/api/admin/status?sec=s1')).overall;
    ok(o && o.status === 'waiting' && o.waiting.length === 2 && o.progress.done === 0, '子の決勝が終わるまでは「待機」: ' + JSON.stringify(o.waiting));
    // 子: 最終予選(8組→4組)→決勝(4組)
    const play = async (kid, dance, finalOrder) => {
      await call('/api/admin/heats/set', { sectionId: kid.id, key: 'first', confirmed: true });
      let rr = await raw('/api/admin/round/start', { sectionId: kid.id, name: '最終予選', type: 'check', dances: [dance], couples: rng(1, 8), required: 4 }); ok(rr.status === 200, kid.name + ' 開始: ' + (rr.j.error || ''));
      const q = rr.j.round.id; for (const j of J) await call('/api/submit', { type: 'check', roundId: q, judge: j, dance, marks: rng(1, 4) });
      await call('/api/admin/round/close', { sectionId: kid.id });
      rr = await raw('/api/admin/round/start', { sectionId: kid.id, name: '決勝', type: 'rank', dances: [dance], couples: rng(1, 4) }); const f = rr.j.round.id;
      const ranks = {}; finalOrder.forEach((no, i) => (ranks[no] = i + 1));
      for (const j of J) await call('/api/submit', { type: 'rank', roundId: f, judge: j, dance, ranks });
      await call('/api/admin/round/close', { sectionId: kid.id });
    };
    await play(kW, W, [1, 2, 3, 4]);
    o = (await call('/api/admin/status?sec=s1')).overall; ok(o.status === 'waiting' && o.waiting.length === 1 && /T/.test(o.waiting[0]) && o.progress.done === 1, '片方の種目だけ終わった間も「待機」');
    await play(kT, T, [2, 1, 3, 4]);
    o = (await call('/api/admin/status?sec=s1')).overall;
    ok(o.status === 'done' && !o.provisional && o.dances.map((d) => d.key).join() === 'W,T' && o.rows.length === 14, '両種目が終わると集計: ' + o.status + ' ' + (o.error || ''));
    const row = (n) => o.rows.find((x) => x.no === n);
    ok(row(1).total === 3 && row(2).total === 3 && row(3).total === 6 && row(4).total === 8, '決勝の4組: 合計 3・3・6・8');
    ok(row(1).place === 1 && row(2).place === 1 && row(3).place === 3 && row(4).place === 4, '同点(1・2番)は同順位、次は3位');
    ok([5, 6, 7, 8].every((n) => row(n).total === 13 && row(n).place === 5 && row(n).cells[0].kind === 'out' && row(n).cells[0].round === '最終予選' && row(n).cells[0].roundAbbr === '終予選'), '子の最終予選で落ちた組: (4+8+1)/2=6.5 ×2=13・同順位5位(欠の並び)');
    ok([9, 10, 11, 12, 13].every((n) => row(n).total === 22 && row(n).place === 9 && row(n).cells.every((c) => c.round === '第1次予選' && c.roundAbbr === '1予選' && c.score === 11)), '親で落ちた組: (8+13+1)/2=11 を全種目に・9位');
    ok(row(1).band === null && row(9).band === '準決勝' && o.bandLabels.join() === '準決勝,最終予選,第1次予選', '帯: 1〜6位は第N位・9位は準決勝: ' + o.bandLabels);
    ok(row(14).absent && row(14).place === 14 && o.rows[13].no === 14 && row(14).total === 28 && row(14).cells.every((c) => c.kind === 'absent' && c.score === 14), '欠場(14番)は最後・出場13組の次の14位・成績点14(2種目で28)');
    ok(o.rows.map((x) => x.no).join() === '1,2,3,4,5,6,7,8,9,10,11,12,13,14' && row(1).male === '男1' && row(1).reg === 'R1', '並びは順位→背番号。氏名・登録番号が付く');
    ok(row(1).cells[0].kind === 'final' && row(1).cells[0].place === 1 && row(2).cells[0].place === 2, '決勝の組のセルは順位');
    // 子の画面からは総合成績は出ない(親の画面で見る)。親を変えると反映される: 親の status にだけ存在
    ok((await call('/api/admin/status?sec=' + kW.id)).overall === null, '子のstatusには総合成績なし');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
