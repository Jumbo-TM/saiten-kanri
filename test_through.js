'use strict';
// 通し試験(メモ6の未実施3): チェック法の採点 → 通過判定(selectCallbacks) → 分岐 → 子の予選・決勝 → 総合成績 までを、
// 実際の採点データ(疑似乱数で作った審査員の採点)で流し、結果を「別の書き方の検算」と突き合わせる。
//  検算1: 各予選の通過者 = 「チェック数がN位以上の組すべて」(境目の同点は全員通過を選んだ場合)。selectCallbacks を使わずに数え直す
//  検算2: 決勝の種目順位 = S.rankSingleDance(提出した順位) / 検算3: 総合成績 = 各種目の成績点の合計(落ちた組は (進んだ数+参加数+1)/2)、小さい順・同点は同順位
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const S = require('./skating.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'th-')), PORT = 19400 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const W = 'ワルツ', T = 'タンゴ', V = 'ヴィニーズワルツ', AB = { [W]: 'W', [T]: 'T', [V]: 'V' };
function rngSeed(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }
const R = rngSeed(Number(process.env.SEED || 20261110));
const strength = {}; rng(1, 40).forEach((n) => { strength[n] = R() * 10; });
// 審査員が見た「出来」= 実力 + その種目・その審査員だけの揺れ
const view = (nos, noise) => J.map(() => Object.fromEntries(nos.map((n) => [n, strength[n] + (R() - 0.5) * noise])));
const checks = (nos, need, noise) => view(nos, noise).map((v) => nos.slice().sort((a, b) => v[b] - v[a]).slice(0, need).sort((a, b) => a - b));
const rankings = (nos, noise) => view(nos, noise).map((v) => { const o = nos.slice().sort((a, b) => v[b] - v[a]), x = {}; o.forEach((n, i) => (x[n] = i + 1)); return x; });
// 検算1: チェック数がN位以上の組すべて
function oracleAdvance(nos, marksByJudge, need) {
  const tally = Object.fromEntries(nos.map((n) => [n, 0])); marksByJudge.forEach((m) => m.forEach((n) => tally[n]++));
  const cut = nos.map((n) => tally[n]).sort((a, b) => b - a)[need - 1]; return nos.filter((n) => tally[n] >= cut);
}
const drop = (entered, adv) => (entered + adv + 1) / 2;
// 1つのチェック法ラウンドを流す: 開始→全員提出→終了→(同点なら全員通過)→通過者を返す
async function playCheck(secId, name, dances, nos, need, heats) {
  const k = Math.ceil(nos.length / 12), hs = heats || Array.from({ length: k }, (_, i) => nos.filter((_, j) => j % k === i)); // 1ヒート12組まで
  const body = { sectionId: secId, name, type: 'check', dances, couples: nos, required: need, heats: hs };
  const r = await raw('/api/admin/round/start', body); if (r.status !== 200) throw new Error(name + ' 開始失敗: ' + (r.j.error || r.status));
  const rid = r.j.round.id, per = {};
  for (const d of dances) { per[d] = checks(nos, need, 4); for (let i = 0; i < J.length; i++) await call('/api/submit', { type: 'check', roundId: rid, judge: J[i], dance: d, marks: per[d][i] }); }
  const cl = await raw('/api/admin/round/close', { sectionId: secId }); if (cl.status !== 200) throw new Error(name + ' 終了失敗: ' + (cl.j.error || cl.status));
  let st = await call('/api/admin/status?sec=' + secId), res = st.results[rid], tie = false;
  if (res.status === 'needDecision') { tie = true; await call('/api/admin/decision', { sectionId: secId, roundId: rid, nodeId: rid, mode: 'all' }); st = await call('/api/admin/status?sec=' + secId); res = st.results[rid]; }
  // 検算1(種目の合計で数える。複数種目の予選は全種目の合計チェック数)
  const all = [].concat(...dances.map((d) => per[d])), exp = oracleAdvance(nos, all, need);
  ok(res.status === 'done' && JSON.stringify(res.advance.map(Number).sort((a, b) => a - b)) === JSON.stringify(exp), `${name}: 通過者が数え直しと一致(${exp.length}組${tie ? '・境目同点→全員通過' : ''}): sys=${res.advance.length} 検算=${exp.length}`);
  return { rid, adv: res.advance.map(Number).sort((a, b) => a - b) };
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 40).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })); entries[39].absent = true; entries[38].absent = true; // 39・40番は欠場
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC20261110', category: 'プロフェッショナル', section: 'ボールルーム' }, source: 't' } });
    const start = rng(1, 38), D3 = [W, T, V];
    // ---- 親: 第1次予選 38組 → 24組(複数種目をまとめて採点) ----
    const p1 = await playCheck('s1', '第1次予選', D3, start, 24, [rng(1, 19), rng(20, 38)]);
    await call('/api/admin/branch/flag', { sectionId: 's1', roundId: p1.rid, on: true });
    let r = await raw('/api/admin/branch', { sectionId: 's1', dances: D3, heats: 2, roundName: '準々決勝' }); ok(r.status === 200, '分岐(W・T・V): ' + (r.j.error || ''));
    const kids = r.j.sections.filter((x) => x.branch);
    // ---- 子: 準々決勝 24→12 → 準決勝 12→6 → 決勝 6 ----
    const rec = {}; // 種目ごとの記録
    for (const k of kids) {
      const d = k.branch.abbr === 'W' ? W : k.branch.abbr === 'T' ? T : V, nm = AB[d];
      await call('/api/admin/heats/set', { sectionId: k.id, key: 'first', confirmed: true });
      const q = await playCheck(k.id, '準々決勝', [d], p1.adv, 12, null);
      await call('/api/admin/heats/set', { sectionId: k.id, key: q.rid, confirmed: true });
      const s = await playCheck(k.id, '準決勝', [d], q.adv, 6, null);
      // 決勝(順位法): 決勝進出の組(同点を全員通過にした場合は7組以上)
      const fr = await raw('/api/admin/round/start', { sectionId: k.id, name: '決勝', type: 'rank', dances: [d], couples: s.adv }); ok(fr.status === 200, nm + ' 決勝開始(' + s.adv.length + '組): ' + (fr.j.error || ''));
      const rk = rankings(s.adv, 3); for (let i = 0; i < J.length; i++) await call('/api/submit', { type: 'rank', roundId: fr.j.round.id, judge: J[i], dance: d, ranks: rk[i] });
      await raw('/api/admin/round/close', { sectionId: k.id });
      const marks = Object.fromEntries(s.adv.map((n) => [n, rk.map((x) => x[n])]));
      rec[nm] = { q, s, marks, exp: S.rankSingleDance(marks), kid: k };
    }
    // ---- 総合成績 ----
    const o = (await call('/api/admin/status?sec=s1')).overall;
    ok(o && o.status === 'done', '総合成績が集計できた: ' + (o && (o.status + ' ' + (o.error || '') + (o.waiting || []))));
    const expTot = {}, expCell = {};
    for (const n of start) {
      expTot[n] = 0; expCell[n] = {};
      for (const nm of ['W', 'T', 'V']) {
        const x = rec[nm]; let sc;
        if (x.exp[n]) sc = x.exp[n].avg;
        else if (x.s.adv.includes(n)) throw new Error('決勝に出たのに結果がない');
        else if (x.q.adv.includes(n)) sc = drop(x.q.adv.length, x.s.adv.length);
        else if (p1.adv.includes(n)) sc = drop(p1.adv.length, x.q.adv.length);
        else sc = drop(start.length, p1.adv.length);
        expTot[n] += sc; expCell[n][nm] = sc;
      }
    }
    const rows = o.rows.filter((q) => !q.absent);
    ok(rows.length === 38 && o.rows.length === 40 && o.rows.slice(38).every((q) => q.absent && q.place === 39 && q.total === 3 * 39.5 && q.cells.every((c) => c.score === 39.5)), '38組を集計し、欠場2組(39・40番)は最後・同順位39位・成績点 38+(2+1)/2=39.5 を3種目');
    let bad = 0; for (const q of rows) { if (Math.abs(q.total - expTot[q.no]) > 1e-9) { bad++; console.log('  合計差', q.no, q.total, expTot[q.no]); } q.cells.forEach((c, i) => { if (Math.abs(c.score - expCell[q.no]['WTV'[i]]) > 1e-9) { bad++; console.log('  成績点差', q.no, 'WTV'[i], c.score, expCell[q.no]['WTV'[i]]); } }); }
    ok(bad === 0, '全38組の各種目の成績点・合計が検算と一致: 不一致 ' + bad);
    let bp = 0; for (const q of rows) { const exp = 1 + rows.filter((x) => expTot[x.no] < expTot[q.no] - 1e-9).length; if (q.place !== exp) { bp++; console.log('  順位差', q.no, q.place, exp); } }
    ok(bp === 0, '順位は「合計が小さい順・同点は同順位(次は人数分飛ばす)」と一致: 不一致 ' + bp);
    ok(rows.every((q, i) => i === 0 || q.place > rows[i - 1].place || (q.place === rows[i - 1].place && q.no > rows[i - 1].no)), '並びは 順位→背番号');
    // 決勝に出た組の表示
    const finalists = rows.filter((q) => q.cells.some((c) => c.kind === 'final'));
    ok(finalists.every((q) => q.cells.every((c, i) => c.kind === 'final' ? c.place === rec['WTV'[i]].exp[q.no].place : true)), '決勝のセルの順位が rankSingleDance と一致');
    // 総合成績の欄(1〜6位=第N位 / それ以降=帯のラウンド名)と、成績点どうしの整合(帯=順位に応じたラウンド名)
    ok(rows.filter((q) => q.place <= 6).every((q) => q.label === `第${q.place}位`) && rows.filter((q) => q.place > 6).every((q) => q.label && !/^第\d+位$/.test(q.label)), '総合成績の欄: 6位まで=第N位、7位以降=ラウンド名: ' + [...new Set(rows.filter((q) => q.place > 6).map((q) => q.place + ':' + q.label))].slice(0, 6).join(' '));
    const ties = rows.filter((q) => rows.filter((x) => x.place === q.place).length > 1).length;
    console.log(`  (参考) 親通過 ${p1.adv.length}組 / 子の準々 W${rec.W.q.adv.length} T${rec.T.q.adv.length} V${rec.V.q.adv.length} / 準決勝 W${rec.W.s.adv.length} T${rec.T.s.adv.length} V${rec.V.s.adv.length} / 同順位の組 ${ties}`);
    // ---- Excel出力まで通る(登録番号・パートナー列つき) ----
    const x = await raw('/api/admin/overall/export', { sectionId: 's1', range: 'all', abbr: 'full', scores: 'yes' });
    ok(x.status === 200 && x.j.count === 38 && x.j.data.length > 1000, '最終結果のExcel出力まで通る: ' + x.status + ' ' + (x.j.error || x.j.count));
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
