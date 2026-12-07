'use strict';
// 総合成績(overallFromSections)の検算。組数はメモ2章(SJC PDFの検算結果)のとおり。
// 注意: メモには各組の「種目ごとの結果」がなく合計だけなので、組ごとの結果は構成例(合計が一致するよう組んだもの)。
const S = require('./skating.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const eq = (a, b) => Math.abs(a - b) < 1e-9;

// ---- 1. 成績点の式: (進んだ組数 + 参加組数 + 1) / 2。メモ2章の組数表から、各セクション・各種目の値を確認 ----
// [参加, 進んだ, 決勝組数]: 1つ目のラウンド 参加→進んだ / 準決勝 進んだ→決勝組数
const T = {
  PBr: { W: [24, 14, 6], T: [24, 12, 6], V: [24, 17, 6], F: [24, 12, 6], Q: [24, 12, 7] },
  PLa: { C: [24, 12, 6], S: [24, 12, 6], R: [24, 12, 6], P: [24, 13, 7], J: [24, 12, 6] },
  ABr: { W: [24, 12, 6], T: [24, 14, 6], V: [24, 12, 7], F: [24, 13, 6], Q: [24, 15, 6] },
  ALa: { C: [24, 15, 6], S: [24, 12, 6], R: [24, 14, 6], P: [24, 15, 6], J: [24, 12, 6] },
};
ok(eq(S.dropScore(24, 14), 19.5) && eq(S.dropScore(14, 6), 10.5), 'PBr-W: 準々で落ち19.5 / 準決勝で落ち10.5');
ok(eq(S.dropScore(24, 17), 21) && eq(S.dropScore(17, 6), 12), 'PBr-V: 21 / 12');
ok(eq(S.dropScore(12, 7), 10) && eq(S.dropScore(24, 12), 18.5), 'PBr-Q(決勝7組): 準決勝落ち10 / 準々落ち18.5');
ok(eq(S.dropScore(24, 13), 19) && eq(S.dropScore(13, 7), 10.5), 'PLa-P: 19 / 10.5');

// セクション1つ分の入力を組み立てる(親のラウンドは省略可: parent=[{name,entered,advanced}...])
const mkInp = (sec, parent, couples, perDance, extra) => ({
  couples, bandLabels: ['準決勝', '準々決勝'].concat(parent.map((r) => r.name).reverse()),
  dances: Object.keys(T[sec]).map((k) => {
    const [n, a, f] = T[sec][k], d = perDance[k] || {};
    return { key: k, name: k, rounds: parent.concat([{ name: '準々決勝', entered: n, advanced: a }, { name: '準決勝', entered: a, advanced: f }]), finalists: d.finalists || {}, out: d.out || {} };
  }),
});
const parent0 = [{ name: '第1次予選', entered: 60, advanced: 40 }, { name: '第2次予選', entered: 40, advanced: 24 }];
const R1 = parent0.length, R2 = parent0.length + 1; // 子の準々・準決勝の添字

// ---- 2. 構成例: PLa 松岡(37.5)= C・S・R は準決勝落ち(各9.5) + P は決勝3.5(同点) + J は決勝5.5(同点)。合計 28.5+3.5+5.5 = 37.5 ----
{
  const fin = (place, avg, tied) => ({ place, avg, tied: !!tied });
  const inp = mkInp('PLa', parent0, [{ no: 1 }, { no: 2 }, { no: 3 }], {
    C: { out: { 1: R2, 2: R1, 3: R1 }, finalists: {} }, S: { out: { 1: R2, 2: R1, 3: R1 } }, R: { out: { 1: R2, 2: R1, 3: R1 } },
    P: { finalists: { 1: fin(3, 3.5, true) }, out: { 2: R1, 3: R1 } }, J: { finalists: { 1: fin(5, 5.5, true) }, out: { 2: R1, 3: R1 } },
  });
  // 2番・3番: 全種目で準々落ち。C・S・R: 18.5、P: 19、J: 18.5
  inp.dances[0].finalists = {}; // C
  const r = S.overallFromSections(inp), a = r.rows.find((x) => x.no === 1), b = r.rows.find((x) => x.no === 2);
  ok(eq(a.total, 9.5 * 3 + 3.5 + 5.5) && a.total === 37.5, '松岡型: 合計37.5(準決勝落ち×3 + 決勝3.5 + Jive同点5.5): ' + a.total);
  ok(a.cells[3].kind === 'final' && a.cells[3].tied && a.cells[4].avg === 5.5, '同点の決勝は avg(平均)を成績点に使う');
  ok(eq(b.total, 18.5 * 4 + 19), '準々落ち×5: 18.5+18.5+18.5+19+18.5=93: ' + b.total);
  ok(r.rows[0].no === 1 && r.rows[0].place === 1 && r.rows[1].place === 2 && r.rows[2].place === 2 && r.rows[1].no === 2 && r.rows[2].no === 3, '同点(2番と3番)は同順位・背番号順');
}

// ---- 3. 親で落ちた組: 全種目に同じ値(親の落ちたラウンドで計算) ----
{
  const inp = mkInp('PBr', parent0, [{ no: 1 }, { no: 2 }], { W: { out: { 1: 0, 2: 1 } }, T: { out: { 1: 0, 2: 1 } }, V: { out: { 1: 0, 2: 1 } }, F: { out: { 1: 0, 2: 1 } }, Q: { out: { 1: 0, 2: 1 } } });
  const r = S.overallFromSections(inp), a = r.rows.find((x) => x.no === 1), b = r.rows.find((x) => x.no === 2);
  ok(a.cells.every((c) => c.score === (40 + 60 + 1) / 2 && c.round === '第1次予選') && a.total === 50.5 * 5, '第1次予選落ちは全種目50.5');
  ok(b.cells.every((c) => c.score === (24 + 40 + 1) / 2 && c.round === '第2次予選') && b.total === 32.5 * 5 && r.rows[0].no === 2, '第2次予選落ちは全種目32.5。上位に並ぶ');
}

// ---- 4. 同点は同順位、次は人数分飛ばす(8・8・8の次は11)。同点の並びは背番号順 ----
{
  // 合計が 小さい順に: 3組(1位〜)…  構成: 背番号 → 全種目同値の合計。PBrの準決勝落ち(W10.5 T9.5 V12 F9.5 Q10)=51.5 を3組、次に全種目準々落ち
  const tot = [10, 20, 30, 40, 50, 60, 70].map((x) => x);
  const mk1 = (n) => ({ key: 'X', name: 'X', rounds: [{ name: 'r', entered: 10, advanced: 5 }], finalists: { [n]: { place: n, avg: n, tied: false } }, out: {} });
  // 5種目ぶん: 背番号ごとに 決勝の順位を割り当てて合計が同じになるよう組む(3組が同点)
  const place = { 7: [1, 2, 3, 4, 5], 8: [2, 1, 5, 3, 4], 9: [5, 4, 1, 2, 3], 4: [4, 5, 2, 1, 1], 5: [3, 3, 4, 5, 2], 6: [1, 1, 1, 1, 1] };
  const dn = ['W', 'T', 'V', 'F', 'Q'];
  const dances = dn.map((k, i) => ({ key: k, name: k, rounds: [], out: {}, finalists: Object.fromEntries(Object.keys(place).map((n) => [n, { place: place[n][i], avg: place[n][i], tied: false }])) }));
  const r = S.overallFromSections({ couples: Object.keys(place).map((n) => ({ no: +n })), dances, bandLabels: ['準決勝'] });
  const tt = Object.fromEntries(r.rows.map((x) => [x.no, x.total]));
  ok(tt[6] === 5 && tt[7] === 15 && tt[8] === 15 && tt[9] === 15 && tt[4] === 13 && tt[5] === 17, '合計の確認: ' + JSON.stringify(tt));
  ok(r.rows.map((x) => x.no + ':' + x.place).join() === '6:1,4:2,7:3,8:3,9:3,5:6', '同点(15)は3位が3組・次は6位・背番号順: ' + r.rows.map((x) => x.no + ':' + x.place));
}

// ---- 5. 帯: 1〜6位=null(第N位) / 7〜12位=準決勝 / 13〜24位=準々決勝 / 25〜48位=親の最後のラウンド ----
{
  const L = ['準決勝', '準々決勝', '第2次予選', '第1次予選'];
  ok(S.bandOf(6, L) === null && S.bandOf(7, L) === '準決勝' && S.bandOf(12, L) === '準決勝' && S.bandOf(13, L) === '準々決勝' && S.bandOf(24, L) === '準々決勝', '帯: 6/7/12/13/24位');
  ok(S.bandOf(25, L) === '第2次予選' && S.bandOf(48, L) === '第2次予選' && S.bandOf(49, L) === '第1次予選' && S.bandOf(500, L) === '第1次予選', '帯: 25/48/49位と、ラベルが足りないとき最後に合わせる');
  ok(S.bandOf(7, ['最終予選']) === '最終予選' && S.bandOf(7, [], 6) === '', 'ラベルなし/1つだけ');
}

// ---- 6. 決勝7組(PBr-Q): 第7位まで決勝。7位の組の成績点は7 ----
{
  const dn = Object.keys(T.PBr);
  const dances = dn.map((k) => ({ key: k, name: k, rounds: [{ name: '準決勝', entered: 12, advanced: T.PBr[k][2] }], finalists: k === 'Q' ? { 1: { place: 7, avg: 7, tied: false } } : { 1: { place: 1, avg: 1, tied: false } }, out: {} }));
  const r = S.overallFromSections({ couples: [{ no: 1 }], dances, bandLabels: ['準決勝'] });
  ok(r.rows[0].total === 11 && r.rows[0].cells[4].place === 7, '決勝7組の7位: 成績点7(合計11)');
}

// ---- 7. 欠場(Cancel): 第1次予選落ちより下。順位は出場した全組の次(N+1位)、複数組は同順位。成績点は N+(k+1)/2 を全種目に。結果がない組は例外 ----
{
  const dances = ['W', 'T'].map((k) => ({ key: k, name: k, rounds: [{ name: '準々決勝', entered: 3, advanced: 1 }], finalists: { 2: { place: 1, avg: 1, tied: false } }, out: { 3: 0 } }));
  const r = S.overallFromSections({ couples: [{ no: 1, absent: true }, { no: 2 }, { no: 3 }], dances, bandLabels: ['準決勝'] });
  const a = r.rows[2];
  ok(r.rows.map((x) => x.no).join() === '2,3,1' && a.absent && a.place === 3 && a.cells.every((c) => c.kind === 'absent' && c.score === 3) && a.total === 6 && a.label === '欠　場' && r.rows[1].total === 2 * (1 + 3 + 1) / 2, '欠場1組: 最後・出場2組の次の3位・成績点 2+(1+1)/2=3 を2種目で合計6。落ちた組=(1+3+1)/2');
  // 欠場が複数: 同順位・同じ成績点(出場2組、欠場3組 → 帯3〜5位の平均4)
  const m = S.overallFromSections({ couples: [{ no: 1, absent: true }, { no: 2 }, { no: 3 }, { no: 4, absent: true }, { no: 5, absent: true }], dances, bandLabels: ['準決勝'] });
  const ab = m.rows.filter((x) => x.absent);
  ok(m.rows.map((x) => x.no).join() === '2,3,1,4,5' && ab.length === 3 && ab.every((x) => x.place === 3 && x.total === 8 && x.cells.every((c) => c.score === 4)), '欠場3組: 同順位(3位)・成績点は帯(3〜5位)の平均4');
  // 欠場は必ず出場した組より下(どの組の合計より大きい)
  ok(m.rows.filter((x) => !x.absent).every((x) => x.total < ab[0].total), '欠場の合計は、出場したどの組よりも大きい');
  // 結果表に出ない(結果が無い)組が欠場なら例外にならない
  const ok2 = S.overallFromSections({ couples: [{ no: 9, absent: true }], dances, bandLabels: [] }); ok(ok2.rows.length === 1 && ok2.rows[0].place === 1, '全員欠場でも例外にならない(出場0組 → 1位)');
  let threw = false; try { S.overallFromSections({ couples: [{ no: 9 }], dances, bandLabels: [] }); } catch (e) { threw = /9番/.test(e.message); }
  ok(threw, '結果のない組は例外(黙って0点にしない)');
}

// ---- 8. 略称(個別PDFの最終結果の書き方) ----
ok(S.abbrRound('第1次予選') === '1予選' && S.abbrRound('第3次予選') === '3予選' && S.abbrRound('最終予選') === '終予選' && S.abbrRound('準々決勝') === '準々決' && S.abbrRound('準決勝') === '準決勝' && S.abbrRound('変な名前') === '変な名前', '略称: 1予選・終予選・準々決・準決勝');

// ---- 9. 表記(総合PDF=full / 個別PDF=abbr)と「総合成績」欄 ----
{
  const dances = ['W', 'T', 'V', 'F', 'Q'].map((k) => ({ key: k, name: k, rounds: [{ name: '第1次予選', entered: 30, advanced: 24 }, { name: '最終予選', entered: 24, advanced: 12 }, { name: '準決勝', entered: 12, advanced: 6 }],
    finalists: { 1: { place: 5, avg: 5.5, tied: true }, 2: { place: 2, avg: 2, tied: false } }, out: { 3: 0, 4: 1, 5: 2, 7: 0 } }));
  const r = S.overallFromSections({ couples: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ no: n, absent: n === 6 })), dances: dances.map((d) => Object.assign(d, { finalists: d.key === 'W' || d.key === 'T' ? d.finalists : Object.assign({}, d.finalists) })), bandLabels: ['準決勝', '最終予選', '第1次予選'] });
  const row = (n) => r.rows.find((x) => x.no === n);
  ok(row(1).cells[0].full === '第5.5位' && row(1).cells[0].abbr === '同5位 5.5' && row(2).cells[0].full === '第2位' && row(2).cells[0].abbr === '第2位 2.0', '決勝の表記: 同点 full=第5.5位 / abbr=同5位 5.5。整数 full=第2位 / abbr=第2位 2.0');
  ok(row(3).cells[0].full === '1予選' && row(3).cells[0].abbr === '1予選' && row(4).cells[0].full === '終予選' && row(4).cells[0].abbr === '終予選' && row(5).cells[0].full === '準決勝' && row(5).cells[0].abbr === '準決勝', '落ちた組: full=N予選・終予選(第N次予選は「N予選」) / abbr=略称');
  ok(row(6).cells[0].full === '欠　場' && row(6).cells[0].abbr === '欠　場' && row(6).label === '欠　場' && row(6).place === 7, '欠場の表記(出場6組の次の7位)');
  ok(row(2).label === '第1位' && row(1).label === '第2位' && row(5).label !== '' , '総合成績の欄(1〜6位は第N位): ' + r.rows.map((x) => x.no + ':' + x.place + ':' + x.label));
  // 7位以降は帯のラウンド名
  const many = Array.from({ length: 30 }, (_, i) => ({ no: i + 1 })), fin = {}, out = {};
  many.forEach((c, i) => { if (i < 6) fin[c.no] = { place: i + 1, avg: i + 1, tied: false }; else out[c.no] = 0; });
  const m = S.overallFromSections({ couples: many, dances: [{ key: 'W', name: 'W', rounds: [{ name: '第1次予選', entered: 30, advanced: 6 }], finalists: fin, out }], bandLabels: ['準決勝', '最終予選', '第1次予選'] });
  const m2 = S.overallFromSections({ couples: many, dances: [{ key: 'W', name: 'W', rounds: [{ name: '第1次予選', entered: 30, advanced: 6 }], finalists: fin, out }], bandLabels: ['最終予選', '第1次予選'] });
  ok(m2.rows[6].band === '最終予選' && m2.rows[6].label === '終予選', '帯が最終予選なら「総合成績」の欄は終予選');
  ok(m.rows[0].label === '第1位' && m.rows[5].label === '第6位' && m.rows[6].label === '準決勝', '7位以降の「総合成績」欄は帯のラウンド名(同点で7位に全員が並ぶ例): ' + m.rows[6].place + m.rows[6].label);
}

console.log(`合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
