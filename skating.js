/*
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Tatsushi Miyake (三宅建史)
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of
 * the GNU Affero General Public License as published by the Free Software Foundation, either
 * version 3 of the License, or (at your option) any later version.
 * This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY;
 * without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the GNU Affero General Public License for more details. You should have received a copy
 * of the GNU Affero General Public License along with this program (file: LICENSE).
 * If not, see <https://www.gnu.org/licenses/>.
 * Source code: https://github.com/Jumbo-TM/saiten-kanri
 */
/*
 * skating.js — スケーティングシステム集計ロジック(通信・画面とは独立した計算専用モジュール)
 *
 * 根拠: JDSF「スケーティングシステム解説書(第5版)」。JBDF規則書との差分は入手後に確認する。
 *   予選: チェック法(規定1)            → tallyChecks / selectCallbacks / resolveTiebreakRound
 *   決勝・単科: 置換え法(規定5〜8)      → rankSingleDance
 *   決勝・総合: 規定9〜11               → rankOverall / scoreFinal
 *
 * 取り決め(解説書29ページの表からの読み取り。要検証):
 *   ・単科で同点の組の「順位点」は占有順位の平均値(例: 2位同点2組 → 2.5)
 *   ・規定10aの個数判定は、その平均値を切り上げた整数順位(2.5 → 3)で数える
 *   ・規定10bの合計は、平均値(小数)のまま足す
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Skating = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EPS = 1e-9;
  const sum = (a) => a.reduce((x, y) => x + y, 0);

  /** 過半数(奇数・偶数共通): 人数÷2の切り捨て + 1。例 5→3, 7→4, 6→4 */
  function majority(n) {
    return Math.floor(n / 2) + 1;
  }

  // ------------------------------------------------------------------
  // 入力検証
  // ------------------------------------------------------------------

  /** 予選の審査票検証(規定1): 指定数ちょうど、重複なし、出場者のみ */
  function validateCheckSheet(checked, couples, required) {
    const errors = [];
    const set = new Set(couples);
    const seen = new Set();
    for (const c of checked) {
      if (!set.has(c)) errors.push(`出場していない背番号です: ${c}`);
      if (seen.has(c)) errors.push(`同じ背番号に重複してチェックされています: ${c}`);
      seen.add(c);
    }
    if (seen.size !== required) {
      errors.push(`チェック数が指定数(${required})と一致しません: ${seen.size}`);
    }
    return { ok: errors.length === 0, errors };
  }

  /** 決勝の審査票検証(規定3・4): 全員に1〜Nの順位を、同順位なしで付ける */
  function validateRankSheet(ranksById, couples) {
    const errors = [];
    const n = couples.length;
    const used = new Map();
    for (const c of couples) {
      const r = ranksById[c];
      if (!Number.isInteger(r) || r < 1 || r > n) {
        errors.push(`${c}番の順位が不正です(1〜${n}の整数): ${r}`);
        continue;
      }
      if (used.has(r)) errors.push(`${r}位が重複しています(${used.get(r)}番と${c}番)`);
      else used.set(r, c);
    }
    if (errors.length === 0) {
      for (let r = 1; r <= n; r++) if (!used.has(r)) errors.push(`${r}位が抜けています`);
    }
    return { ok: errors.length === 0, errors };
  }

  // ------------------------------------------------------------------
  // 単科(規定5〜8, 置換え法)
  // ------------------------------------------------------------------

  /**
   * marks: { 背番号: [審査員ごとの順位...] }
   * 戻り値: { 背番号: { place, avg, ceil, tied } }
   *   place: 表示用の順位(同点は占有する最上位) / avg: 順位点(同点は平均) / ceil: 切り上げ整数順位
   */
  function rankSingleDance(marks) {
    const ids = Object.keys(marks);
    const infos = ids.map((id) => {
      const s = marks[id].slice().sort((a, b) => a - b);
      const m = Math.floor(s.length / 2); // 過半数位置(0始まり)
      const v = s[m];
      return {
        id,
        v, // 規定5: 過半数位置の値(小さいほど上位)
        cnt: s.filter((x) => x <= v).length, // 規定6: その値以内の個数(多いほど上位)
        left: sum(s.slice(0, m)), // 規定7a: 過半数位置より左の合計(小さいほど上位)
        right: s.slice(m + 1), // 規定7b: 右側を順に比較(小さい値が先に出た方が上位)
      };
    });
    const cmp = (a, b) => {
      if (a.v !== b.v) return a.v - b.v;
      if (a.cnt !== b.cnt) return b.cnt - a.cnt;
      if (a.left !== b.left) return a.left - b.left;
      for (let i = 0; i < Math.min(a.right.length, b.right.length); i++) {
        if (a.right[i] !== b.right[i]) return a.right[i] - b.right[i];
      }
      return 0;
    };
    infos.sort(cmp);
    const out = {};
    let i = 0;
    while (i < infos.length) {
      let j = i + 1;
      while (j < infos.length && cmp(infos[i], infos[j]) === 0) j++;
      const g = j - i;
      const start = i + 1;
      const avg = start + (g - 1) / 2;
      for (let k = i; k < j; k++) {
        out[infos[k].id] = { place: start, avg, ceil: Math.ceil(avg - EPS), tied: g > 1 };
      }
      i = j;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // 総合(規定9〜11)
  // ------------------------------------------------------------------

  /**
   * singles: { 背番号: [ {avg, ceil}, ... 種目ごとの単科結果 ] }
   * rawMarks: { 背番号: [ 全審査員×全種目の順位(順不同) ] }   ※規定11に進む場合のみ必要
   * numCouples: 決勝に残った組数
   * 戻り値: { places: { 背番号: { place, total, via } }, trace: [...] }
   *   via: 'r9' | 'r10a' | 'r10b' | 'r11' | 'rest'(残り1組) | 'tie'(同点) (どの規定で決まったか。監査用)
   */
  function rankOverall(singles, rawMarks, numCouples) {
    const ids = Object.keys(singles);
    const total = {};
    for (const id of ids) total[id] = sum(singles[id].map((d) => d.avg));

    const places = {};
    const trace = [];
    const assign = (id, place, via) => {
      places[id] = { place, total: total[id], via };
    };

    // 規定11: 全審査員×全種目の順位を1つの種目とみなして比較する。
    // 返り値: 決めるべき順位 p で最上位の組の配列(2組以上なら完全同点)
    function rule11Best(cands, p) {
      const entry = {};
      for (const id of cands) {
        if (!rawMarks || !rawMarks[id]) throw new Error(`規定11に進みましたが、${id}番の元データ(rawMarks)がありません`);
        const m = rawMarks[id];
        const need = majority(m.length);
        const cols = {};
        for (let k = p; k <= numCouples; k++) {
          const hit = m.filter((x) => x <= k);
          cols[k] = hit.length >= need ? { cnt: hit.length, sum: sum(hit) } : null;
        }
        entry[id] = cols;
      }
      const cmp11 = (a, b) => {
        for (let k = p; k <= numCouples; k++) {
          const ea = entry[a][k];
          const eb = entry[b][k];
          if (ea && !eb) return -1;
          if (!ea && eb) return 1;
          if (ea && eb) {
            if (ea.cnt !== eb.cnt) return eb.cnt - ea.cnt; // 多数決: 多い方が上位
            if (ea.sum !== eb.sum) return ea.sum - eb.sum; // 上位加算: 小さい方が上位
          }
        }
        return 0;
      };
      let best = [cands[0]];
      for (const c of cands.slice(1)) {
        const r = cmp11(c, best[0]);
        if (r < 0) best = [c];
        else if (r === 0) best.push(c);
      }
      return best;
    }

    // p位を決めるため、同点の組 ids に規定10a → 10b → 11 を順に適用する(規定10の再帰)
    function breakTies(group, p) {
      if (group.length === 0) return;
      if (group.length === 1) {
        assign(group[0], p, 'rest'); // 他の組が決まり、残った1組
        return;
      }
      // 規定10a: p位以内の種目数(多い方が上位)
      const cnt = {};
      for (const id of group) cnt[id] = singles[id].filter((d) => d.ceil <= p).length;
      const maxCnt = Math.max(...group.map((id) => cnt[id]));
      const top = group.filter((id) => cnt[id] === maxCnt);
      if (top.length === 1) {
        assign(top[0], p, 'r10a');
        trace.push({ place: p, rule: '10a', winner: top[0], candidates: group.slice() });
        return breakTies(group.filter((id) => id !== top[0]), p + 1);
      }
      // 規定10b: p位以内の順位点の合計(小さい方が上位)
      const sm = {};
      for (const id of top) sm[id] = sum(singles[id].filter((d) => d.ceil <= p).map((d) => d.avg));
      const minSum = Math.min(...top.map((id) => sm[id]));
      const top2 = top.filter((id) => Math.abs(sm[id] - minSum) < EPS);
      if (top2.length === 1) {
        assign(top2[0], p, 'r10b');
        trace.push({ place: p, rule: '10b', winner: top2[0], candidates: group.slice() });
        return breakTies(group.filter((id) => id !== top2[0]), p + 1);
      }
      // 規定11(再スケート)
      const best = rule11Best(top2, p);
      trace.push({ place: p, rule: '11', winners: best.slice(), candidates: top2.slice() });
      if (best.length === 1) assign(best[0], p, 'r11');
      else for (const id of best) assign(id, p, 'tie'); // 規定11でも差がない → 同点
      // グループ分け(解説書 p.44-46): 規定11に進んだ組は、規定10で脱落(保留)した組より上位。
      // 先に、規定11に進んだ組だけで、残りの順位を規定10aからやり直して最後まで決め(規定10の再帰)、
      // そのあとで、脱落した組を、続きの順位で規定10aから決める。
      breakTies(top2.filter((id) => !best.includes(id)), p + best.length);
      breakTies(group.filter((id) => !top2.includes(id)), p + top2.length);
    }

    // 規定9: 合計点(小さい順)。同点の塊ごとに規定10・11へ
    const byTotal = {};
    for (const id of ids) {
      const key = Math.round(total[id] * 1000);
      (byTotal[key] = byTotal[key] || []).push(id);
    }
    const keys = Object.keys(byTotal).map(Number).sort((a, b) => a - b);
    let start = 1;
    for (const k of keys) {
      const g = byTotal[k];
      if (g.length === 1) assign(g[0], start, 'r9');
      else breakTies(g, start);
      start += g.length;
    }
    return { places, trace };
  }

  /**
   * 決勝の一括集計。
   * dances: [ { name, marks: { 背番号: [審査員ごとの順位] } }, ... ]
   */
  function scoreFinal(dances) {
    const perDance = dances.map((d) => ({ name: d.name, result: rankSingleDance(d.marks) }));
    const ids = Object.keys(dances[0].marks);
    const singles = {};
    const rawMarks = {};
    for (const id of ids) {
      singles[id] = perDance.map((d) => ({ avg: d.result[id].avg, ceil: d.result[id].ceil }));
      rawMarks[id] = [].concat(...dances.map((d) => d.marks[id]));
    }
    const overall = rankOverall(singles, rawMarks, ids.length);
    return { perDance, overall };
  }

  // ------------------------------------------------------------------
  // 予選(チェック法)
  // ------------------------------------------------------------------

  /** sheets: [ [チェックした背番号...] (審査員ごと) ] → { 背番号: チェック数 } */
  function tallyChecks(sheets, couples) {
    const t = {};
    for (const c of couples) t[c] = 0;
    for (const s of sheets) for (const c of s) t[c] += 1;
    return t;
  }

  /**
   * 通過者の判定。指定数の境目で同点になった場合は hasTie=true を返す。
   * 運営が「全員通過」か「同点決勝」を選ぶ。
   *   戻り値: { advance: 確定通過, tied: 境目の同点組, slots: 同点組から通れる枠数, hasTie }
   */
  function selectCallbacks(tally, required) {
    const ids = Object.keys(tally);
    if (required >= ids.length) return { advance: ids, tied: [], slots: 0, hasTie: false };
    const sorted = ids.slice().sort((a, b) => tally[b] - tally[a]);
    const cutoff = tally[sorted[required - 1]];
    const above = sorted.filter((id) => tally[id] > cutoff);
    const at = sorted.filter((id) => tally[id] === cutoff);
    const slots = required - above.length;
    if (at.length === slots) return { advance: above.concat(at), tied: [], slots: 0, hasTie: false };
    return { advance: above, tied: at, slots, hasTie: true };
  }

  /**
   * 同点決勝(順位をつける方式)。tiedRanks: [ { 背番号: 順位 } (審査員ごと) ]
   * 単科と同じく規定5〜8で順位を決め、上位 slots 組を通過させる。
   * それでも枠をまたいで同点なら stillTied に残す。
   */
  function resolveTiebreakRound(tied, slots, tiedRanks) {
    const marks = {};
    for (const id of tied) marks[id] = tiedRanks.map((r) => r[id]);
    const res = rankSingleDance(marks);
    const order = tied.slice().sort((a, b) => res[a].avg - res[b].avg);
    const advance = [];
    let i = 0;
    while (i < order.length && advance.length < slots) {
      let j = i + 1;
      while (j < order.length && res[order[j]].place === res[order[i]].place) j++;
      const grp = order.slice(i, j);
      if (advance.length + grp.length <= slots) {
        advance.push(...grp);
        i = j;
      } else {
        return { advance, stillTied: grp, slots: slots - advance.length, result: res };
      }
    }
    return { advance, stillTied: [], slots: 0, result: res };
  }


  // ------------------------------------------------------------------
  // 総合成績(種目別に分岐した競技会の最終結果)
  //   親(予選)+ 子(種目ごとの競技会)の結果から、5種目の「成績点」を足して順位をつける。
  //   成績点: 決勝に出た組 = その種目の順位(同点は平均) / 落ちた組 = (進んだ組数 + 参加組数 + 1) / 2
  //           「進んだ組数」は指定数ではなく実際に進んだ組数(同点で全員通過した分を含む)。参加組数に欠場は含めない。
  //   親で落ちた組は、全種目に同じ値(親の落ちたラウンドで計算)。
  //   総合の同点は同順位で、次は人数分飛ばす(8・8・8の次は11)。同点の並びは背番号順。規定10・11は使わない。
  //   欠場の組は順位をつけず、表の最後に出す。
  // ------------------------------------------------------------------

  /** 落ちた組の成績点 */
  function dropScore(entered, advanced) {
    return (advanced + entered + 1) / 2;
  }

  /** 順位の帯: 1〜finalSize位は決勝(null)。その先は定員 12・24・48… ごとに labels を順に当てる(足りなければ最後のラベル) */
  function bandOf(place, labels, finalSize) {
    const fs = finalSize || 6;
    if (place <= fs) return null;
    let cap = 12, k = 0;
    while (place > cap) { cap *= 2; k++; }
    const L = labels || [];
    return L.length ? L[Math.min(k, L.length - 1)] : '';
  }

  /** ラウンド名の略称(個別PDFの最終結果の書き方): 第1次予選→1予選 / 最終予選→終予選 / 準々決勝→準々決 / 準決勝はそのまま */
  function abbrRound(name) {
    const n = String(name || '').normalize('NFKC').trim();
    let m = /^第?(\d+)次?予選$/.exec(n);
    if (m) return m[1] + '予選';
    if (n === '最終予選') return '終予選';
    if (n === '準々決勝') return '準々決';
    if (n === '準決勝') return '準決勝';
    return String(name || '');
  }

  /** 総合PDFのラウンド名(full): 第N次予選・第N予選→N予選(数字は半角)、最終予選→終予選。準々決勝・準決勝はそのまま(2026-11-10 ユーザー決定) */
  function fullRound(name) {
    const n = String(name || '').normalize('NFKC').trim();
    if (n === '最終予選') return '終予選';
    const m = /^第?(\d+)次?予選$/.exec(n); // 第1予選・第1次予選・1予選 のどれでも「1予選」
    return m ? m[1] + '予選' : String(name || '');
  }
  /** 順位の書き方: 数字はすべて半角(第1位 / 同点は第5.5位)。実物PDFは整数が全角だが、判定を単純にするため半角に統一(2026-11-09 ユーザー了承) */
  const placeFull = (n) => `第${n}位`;

  /**
   * inp = {
   *   couples: [ { no, absent } ... ]                    全登録組(親の出場者)
   *   dances:  [ { key, name,
   *                rounds:    [ { name, entered, advanced } ... ]   親の各ラウンド → 子の各ラウンド(決勝は含めない)の時系列
   *                finalists: { 背番号: { place, avg, tied } }      決勝に出た組(avg=その種目の順位点)
   *                out:       { 背番号: roundsの添字 }              決勝に出なかった組が、最後に出たラウンド
   *                fwd:       { 背番号: { score } }                 決勝進出後に棄権した組(決勝は踊らない)の、その種目の成績点(棄権の帯の平均)
   *              } ... ]
   *   bandLabels: [...]   総合で7位以降に出すラウンド名(12位まで→1番目、24位まで→2番目 …)
   *   finalSize:  6       (既定)
   * }
   * 戻り値: { dances: [{key,name}], rows: [ { no, absent, cells:[...], total, place, band } ] }
   *   cells[i]: { kind:'final', place, avg, tied, score, full, abbr } | { kind:'out', round, roundIndex, score, full, abbr } | { kind:'absent', score, full, abbr } | { kind:'fwd', score, full:'決勝(棄権)', abbr:'決(棄)' }
   *     full=総合PDFの書き方(第1位 / 第5.5位[同点] / 終予選・準々決勝・準決勝・第1次予選) abbr=個別PDFの書き方(第2位 2.0 / 同5位 5.5 / 1予選・終予選・準々決・準決勝・欠　場)
   *   row.label = 「総合成績」の欄(1〜6位=第1位、7位以降=順位の帯のラウンド名、欠場=欠　場)
   *   rows は 順位順(同点は背番号順) → 欠場(背番号順。順位は出場した全組の次=N+1位、複数組は同順位)
   */
  function overallFromSections(inp) {
    const dances = inp.dances || [];
    const fm = (v) => String(Math.round(v * 100) / 100);
    const act = [], abs = [], ABS = '欠　場', FWD = '決勝(棄権)', FWD_ABBR = '決(棄)';
    for (const c of inp.couples || []) {
      if (c.absent) { abs.push({ no: c.no, absent: true }); continue; }
      const cells = []; let total = 0;
      for (const d of dances) {
        const f = d.finalists && d.finalists[c.no];
        if (f) { cells.push({ kind: 'final', place: f.place, avg: f.avg, tied: !!f.tied, score: f.avg, full: f.tied ? `第${fm(f.avg)}位` : placeFull(f.place), abbr: f.tied ? `同${f.place}位 ${fm(f.avg)}` : `${placeFull(f.place)} ${f.avg.toFixed(1)}` }); total += f.avg; continue; }
        const fw = d.fwd && d.fwd[c.no]; // 決勝進出後の棄権(決勝は踊らない): 棄権の帯(実施組数+1〜F)の平均が成績点。表示は「決勝(棄権)」(略称は「決(棄)」)
        if (fw) { cells.push({ kind: 'fwd', score: fw.score, full: FWD, abbr: FWD_ABBR }); total += fw.score; continue; }
        const idx = d.out ? d.out[c.no] : undefined, r = idx == null ? null : d.rounds[idx];
        if (!r) throw new Error(`${c.no}番の${d.name || d.key}の結果(決勝の順位または落ちたラウンド)がありません`);
        const score = dropScore(r.entered, r.advanced);
        cells.push({ kind: 'out', round: r.name, roundIndex: idx, score, full: fullRound(r.name), abbr: abbrRound(r.name) }); total += score;
      }
      act.push({ no: c.no, absent: false, cells, total, place: 0, band: null });
    }
    act.sort((a, b) => a.total - b.total || a.no - b.no);
    let i = 0;
    while (i < act.length) {
      let j = i + 1;
      while (j < act.length && Math.abs(act[j].total - act[i].total) < EPS) j++;
      for (let k = i; k < j; k++) { act[k].place = i + 1; act[k].band = bandOf(i + 1, inp.bandLabels, inp.finalSize); act[k].label = act[k].band == null ? placeFull(i + 1) : fullRound(act[k].band); }
      // 全種目が「決勝(棄権)」の組は、総合成績の欄も「決勝(棄権)」(順位は成績点から通常どおり付ける)
      i = j;
    }
    for (const a of act) if (a.cells.length && a.cells.every((c) => c.kind === 'fwd')) a.label = FWD;
    // 欠場(Cancel): 出場していないので、第1次予選落ちよりも下。全種目で、出場した全組(N組)の次の順位から欠場の組数(k組)ぶんの帯(N+1〜N+k)の平均 = N+(k+1)/2 を成績点にする。
    // 複数組いれば同じ値・同順位(N+1位)。シードと欠場が両方付いた組は欠場(参加組数に数えない)。
    const N = act.length, k = abs.length, absScore = N + (k + 1) / 2;
    abs.sort((a, b) => a.no - b.no);
    for (const a of abs) Object.assign(a, { cells: dances.map(() => ({ kind: 'absent', score: absScore, full: ABS, abbr: ABS })), total: absScore * dances.length, place: N + 1, band: null, label: ABS });
    return { dances: dances.map((d) => ({ key: d.key, name: d.name })), rows: act.concat(abs) };
  }

  return {
    majority,
    validateCheckSheet,
    validateRankSheet,
    rankSingleDance,
    rankOverall,
    scoreFinal,
    tallyChecks,
    selectCallbacks,
    resolveTiebreakRound,
    dropScore,
    bandOf,
    abbrRound,
    overallFromSections,
  };
});
