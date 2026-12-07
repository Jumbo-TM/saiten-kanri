'use strict';
// 規定10(a/b)・11 の検算。別実装(oracle)とランダムデータで突き合わせる。
const S = require('./skating.js');
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const EPS = 1e-9, sum = (a) => a.reduce((x, y) => x + y, 0);
const maj = (n) => Math.floor(n / 2) + 1;

// 検算用: 規定9→10a→10b→11 を「1位から順に、残り全員で毎回やり直す」素直な書き方。
// 規定11に進んだ組は、規定10で脱落した組より上位(解説書 p.44-46): 先に進んだ組だけで最後まで決め、そのあと脱落組を決める
function oracle(singles, raw, n) {
  const ids = Object.keys(singles), tot = {}, out = {};
  ids.forEach((i) => (tot[i] = sum(singles[i].map((d) => d.avg))));
  function tie(G, p) {
    G = G.slice();
    while (G.length) {
      if (G.length === 1) { out[G[0]] = p; return; }
      const take1 = (i) => { out[i] = p; G = G.filter((x) => x !== i); p++; };
      const c = (i) => singles[i].filter((d) => d.ceil <= p).length, mc = Math.max(...G.map(c));
      let T = G.filter((i) => c(i) === mc); if (T.length === 1) { take1(T[0]); continue; }
      const s = (i) => sum(singles[i].filter((d) => d.ceil <= p).map((d) => d.avg)), ms = Math.min(...T.map(s));
      T = T.filter((i) => Math.abs(s(i) - ms) < EPS); if (T.length === 1) { take1(T[0]); continue; }
      const key = (i) => { const m = raw[i], k = []; for (let q = p; q <= n; q++) { const h = m.filter((x) => x <= q); k.push(h.length >= maj(m.length) ? [1, -h.length, sum(h)] : [0]); } return k; };
      const cmp = (a, b) => { const A = key(a), B = key(b); for (let q = 0; q < A.length; q++) { if (A[q][0] !== B[q][0]) return B[q][0] - A[q][0]; if (A[q][0]) for (let z = 1; z < 3; z++) if (A[q][z] !== B[q][z]) return A[q][z] - B[q][z]; } return 0; };
      let best = [T[0]]; for (const i of T.slice(1)) { const r = cmp(i, best[0]); if (r < 0) best = [i]; else if (r === 0) best.push(i); }
      best.forEach((i) => (out[i] = p));
      tie(T.filter((i) => !best.includes(i)), p + best.length); // 規定11に進んだ組を先に
      tie(G.filter((i) => !T.includes(i)), p + T.length); // 脱落した組はそのあと
      return;
    }
  }
  const keys = [...new Set(ids.map((i) => Math.round(tot[i] * 1000)))].sort((a, b) => a - b); let start = 1;
  for (const k of keys) { const g = ids.filter((i) => Math.round(tot[i] * 1000) === k); tie(g, start); start += g.length; }
  return out;
}
function gen() {
  const C = 4 + Math.floor(rnd() * 5), D = rnd() < 0.5 ? 5 : 3, J = [3, 5, 7, 9][Math.floor(rnd() * 4)], noise = 0.8 + rnd() * 3;
  const str = Array.from({ length: C }, (_, i) => i * 0.7 + rnd()), dances = [];
  for (let d = 0; d < D; d++) {
    const marks = {}; for (let c = 0; c < C; c++) marks[100 + c] = [];
    for (let j = 0; j < J; j++) { const o = str.map((s, c) => [s + (rnd() - 0.5) * noise * 2, 100 + c]).sort((a, b) => a[0] - b[0]); o.forEach(([, id], r) => marks[id].push(r + 1)); }
    dances.push({ name: 'd' + d, marks });
  }
  return dances;
}
// ---- 固定の事例 ----
let fixFail = 0; const ck = (c, m) => { if (!c) { fixFail++; console.log('NG:', m); } };
{ // 規定10a: 1位の同点をA(1位2回)がB(0回)に勝つ
  const sg = (a) => a.map((v) => ({ avg: v, ceil: v }));
  const r = S.rankOverall({ A: sg([1, 1, 4]), B: sg([2, 2, 2]), C: sg([3, 3, 1]), D: sg([4, 4, 3]) }, {}, 4).places;
  ck(r.A.place === 1 && r.A.via === 'r10a' && r.B.place === 2 && r.C.place === 3 && r.D.place === 4, '規定10a 基本: ' + JSON.stringify(r));
}
{ // 3組同点(合計10): 1位は10a・10bで100と101が並び、規定11で100。規定11に進んだ101は、脱落した102より上位(解説書 p.44)なので
  // 2位=101、3位=102(以前は102が2位だった。解説書の扱いに合わせて変更)
  const sg = (a) => a.map((v) => ({ avg: v, ceil: v }));
  const r = S.rankOverall({ 100: sg([3, 1, 1, 3, 2]), 101: sg([1, 2, 3, 1, 3]), 102: sg([2, 3, 2, 2, 1]), 103: sg([4, 4, 4, 4, 4]) },
    { 100: [1, 1, 1, 3, 3, 2], 101: [1, 2, 2, 3, 3, 1] }, 4).places;
  ck(r[100].place === 1 && r[100].via === 'r11' && r[101].place === 2 && r[102].place === 3 && r[103].place === 4, '規定11に進んだ組が先(グループ分け): ' + JSON.stringify(r));
}
const N = 200000, via = {}, diffs = []; let bad = 0, inv = 0;
for (let t = 0; t < N; t++) {
  const dances = gen(), C = Object.keys(dances[0].marks).length;
  let r; try { r = S.scoreFinal(dances); } catch (e) { bad++; continue; }
  const pl = r.overall.places, ids = Object.keys(pl);
  ids.forEach((i) => (via[pl[i].via] = (via[pl[i].via] || 0) + 1));
  // 不変条件: 合計が小さい組は必ず上位 / 順位は競技順位(1,2,2,4…)
  const sorted = ids.slice().sort((a, b) => pl[a].place - pl[b].place);
  for (const a of ids) for (const b of ids) if (pl[a].total < pl[b].total - EPS && pl[a].place >= pl[b].place) { inv++; break; }
  const ps = sorted.map((i) => pl[i].place); let exp = 1, okp = true;
  for (let k = 0; k < ps.length; k++) { if (k > 0 && ps[k] !== ps[k - 1]) exp = k + 1; if (ps[k] !== exp) okp = false; }
  if (!okp) inv++;
  // oracle 比較
  const singles = {}, raw = {};
  for (const id of ids) { singles[id] = r.perDance.map((d) => ({ avg: d.result[id].avg, ceil: d.result[id].ceil })); raw[id] = [].concat(...dances.map((d) => d.marks[id])); }
  const o = oracle(singles, raw, C);
  if (ids.some((i) => o[i] !== pl[i].place)) diffs.push({ dances, cur: Object.fromEntries(ids.map((i) => [i, pl[i].place + (pl[i].via)])), ora: o });
}
console.log('試行', N, '／ 例外', bad, '／ 不変条件違反', inv);
console.log('決まった規定の内訳(組数):', JSON.stringify(via));
console.log('oracle と不一致:', diffs.length, '件');
diffs.slice(0, 3).forEach((d, k) => { console.log('--- 不一致例', k + 1); console.log(' skating.js:', JSON.stringify(d.cur)); console.log(' oracle    :', JSON.stringify(d.ora)); });
process.exit(diffs.length || inv || bad || fixFail ? 1 : 0);
