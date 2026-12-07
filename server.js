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
'use strict';
/*
 * 中央PC用サーバー(依存パッケージなし)。  起動:  node server.js
 *  - 審査員端末: judge.html を配り、ラウンド設定を渡し、提出を検証して data/submissions.json に保存(受信確認 ok を返す)
 *  - 運営画面:   http://localhost:8080/admin.html  (出場者登録・ラウンド開始/終了・提出状況・差し戻し)
 *      運営画面と /api/admin/* は中央PC本体(localhost)からのみ。別端末から使う場合は ADMIN_PIN=xxxx を付けて起動
 *  - 状態は state.json(審査員の名簿 + セクションごとの出場者・割り当て・進行中ラウンド・終了済みラウンド)。運営画面から更新される。旧形式(1大会)もそのまま読める
 *  - 同じ審査員・ラウンド・種目の再提出は受け付けない。修正は運営画面の「差し戻し」で行う
 *  - 結果の印刷・掲示: http://localhost:8080/print.html (運営画面の各結果から開く)
 *  - NASへの自動バックアップ: 運営画面の「バックアップ」タブでフォルダを指定(または BACKUP_DIR=... で起動)
 *  - 起動すると運営画面をブラウザで自動的に開く(開かないようにするには: node server.js --no-open または NO_OPEN=1)。
 *    ターミナル(窓)から起動されていないとき(試験などで出力をつないで起動したとき)は自動では開かない
 *  - すでに同じサーバーが動いているときは、警告を出して2つ目の起動を取り消す
 */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { exec } = require('child_process');
const S = require('./skating.js');
const IMP = require('./import-entries.js');
const PORT = +process.env.PORT || 8080;
const ADMIN_PIN = process.env.ADMIN_PIN || '';
const DIR = __dirname, STATE = path.join(DIR, 'state.json');
const DATA = path.join(DIR, 'data'), FILE = path.join(DATA, 'submissions.json'), LOG = path.join(DATA, 'log.jsonl');
fs.mkdirSync(DATA, { recursive: true });
let subs = {};
try { subs = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { /* 初回 */ }
const lastSeen = {}; // 審査員 → 最後に端末から通信があった時刻(運営画面の表示用)

// ===== NASへの自動バックアップ =====
// 状態(state.json)・提出(submissions.json)・ログ(log.jsonl)を、変更があるたびに(最大3秒遅れで) <バックアップ先>/latest/ へ上書きコピー。
// ラウンド開始・終了・同点の決定など節目と、変更が続く間は10分ごとに <バックアップ先>/history/日時/ にも残す。
// NASに繋がらなくても採点は止まらない(画面に警告を出し、繋がり次第つづけて保存する)。
const fsp = fs.promises, CONFIG = path.join(DATA, 'config.json');
let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (e) { /* 初回 */ }
if (config.backupDir === undefined && process.env.BACKUP_DIR) config.backupDir = process.env.BACKUP_DIR;
const bk = { dirty: true, running: false, snapshotWanted: false, lastOkAt: null, lastFiles: 0, lastError: null, lastErrorAt: null, lastSnapshotAt: 0, snapshots: 0 };
const markDirty = (milestone) => { bk.dirty = true; if (milestone) bk.snapshotWanted = true; };
const pad2 = (n) => String(n).padStart(2, '0');
const stampLocal = (d) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
async function copyChecked(src, dst) { // 一時ファイルにコピー → 大きさを確認 → 置き換え(書きかけのファイルを残さない)
  const before = (await fsp.stat(src)).size, tmp = dst + '.tmp';
  await fsp.copyFile(src, tmp);
  if ((await fsp.stat(tmp)).size < before) throw new Error('コピーが途中で終わりました: ' + path.basename(src));
  try { await fsp.rename(tmp, dst); } catch (e) { await fsp.copyFile(tmp, dst); await fsp.unlink(tmp).catch(() => {}); }
}
async function testWritable(dir) {
  await fsp.mkdir(dir, { recursive: true });
  const f = path.join(dir, '.write-test-' + process.pid);
  await fsp.writeFile(f, 'ok'); await fsp.unlink(f);
}
const withTimeout = (p, ms, msg) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t)); };
const BK_TIMEOUT = 30e3;
async function doBackup() {
  const dir = config.backupDir;
  if (!dir || bk.running) return;
  bk.running = true; const milestone = bk.snapshotWanted; bk.dirty = false; bk.snapshotWanted = false;
  try { await withTimeout(doBackupBody(dir, milestone), BK_TIMEOUT, 'NASから応答がありません(' + BK_TIMEOUT / 1000 + '秒)'); bk.retryAfter = 0; }
  catch (e) {
    bk.lastError = String(e.message || e); bk.lastErrorAt = new Date().toISOString(); bk.dirty = true; if (milestone) bk.snapshotWanted = true;
    if (/応答がありません/.test(bk.lastError)) bk.retryAfter = Date.now() + 30e3; // 無応答のときは30秒あけて再試行(処理を積み重ねない)
  } finally { bk.running = false; }
}
async function doBackupBody(dir, milestone) {
  {
    const latest = path.join(dir, 'latest'); await fsp.mkdir(latest, { recursive: true });
    const names = [];
    for (const [src, name] of [[STATE, 'state.json'], [FILE, 'submissions.json'], [LOG, 'log.jsonl']]) {
      try { await fsp.access(src); } catch (e) { continue; }
      await copyChecked(src, path.join(latest, name)); names.push(name);
    }
    if (milestone || Date.now() - bk.lastSnapshotAt > 10 * 60e3) {
      const snap = path.join(dir, 'history', stampLocal(new Date())); await fsp.mkdir(snap, { recursive: true });
      for (const n of names) await fsp.copyFile(path.join(latest, n), path.join(snap, n));
      bk.lastSnapshotAt = Date.now(); bk.snapshots++;
    }
    bk.lastOkAt = new Date().toISOString(); bk.lastFiles = names.length; bk.lastError = null;
  }
}
const bkTimer = setInterval(() => { if (bk.dirty && config.backupDir && Date.now() >= (bk.retryAfter || 0)) doBackup(); }, 3000);
const backupInfo = () => ({ dir: config.backupDir || '', dirty: bk.dirty, running: bk.running, lastOkAt: bk.lastOkAt, lastFiles: bk.lastFiles, lastError: bk.lastError, lastErrorAt: bk.lastErrorAt, snapshots: bk.snapshots });

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra || {}; } }
const logLine = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(Object.assign({ at: new Date().toISOString() }, o)) + '\n'); } catch (e) { /* ログ失敗では止めない */ } markDirty(o.kind === 'admin'); };

// ===== 状態ファイル =====
// 形式: { judges: [審査員の名簿(全体で共通)], sections: [ { id, name, event, entries, panel: [このセクションに出る審査員], round, rounds } ] }
// 旧形式(judges / event / entries / round / rounds が直下にある1大会形式)も、そのまま読めるようにする(1セクションに読み替える)
const DEFAULT_JUDGES = ['A', 'B', 'C', 'D', 'E'];
const secNameOf = (e) => (e ? [e.category, e.section].filter(Boolean).join(' ') || e.competition || '' : '');
function normSec(sec, roster) {
  const s = { id: sec.id, name: sec.name || '', event: sec.event || null, entries: sec.entries || [], panel: Array.isArray(sec.panel) ? sec.panel : roster.slice(), round: sec.round || null, rounds: sec.rounds || [], heatLimit: Number.isInteger(sec.heatLimit) && sec.heatLimit >= 1 ? sec.heatLimit : 12, heatTables: sec.heatTables && typeof sec.heatTables === 'object' ? sec.heatTables : {}, withdrawals: Array.isArray(sec.withdrawals) ? sec.withdrawals : [], wdConfirm: Array.isArray(sec.wdConfirm) ? sec.wdConfirm.map(Number) : [] };
  if (sec.branchFrom) s.branchFrom = sec.branchFrom; // 種目別分岐: 子 → 親のリンク
  if (sec.branchOut) s.branchOut = sec.branchOut;    // 種目別分岐: 親 → 子の一覧
  if (s.round && !s.round.judges) s.round.judges = s.panel.slice(); // 旧形式の進行中ラウンド: 開始時の審査員として固定
  return s;
}
function readState() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const roster = Array.isArray(s.judges) && s.judges.length ? s.judges : DEFAULT_JUDGES.slice();
  if (Array.isArray(s.sections)) return { judges: roster, sections: s.sections.map((x) => normSec(x, roster)) };
  const has = s.event || s.round || (s.rounds || []).length || (s.entries || []).length;
  return { judges: roster, sections: has ? [normSec({ id: 's1', name: secNameOf(s.event), event: s.event, entries: s.entries, round: s.round, rounds: s.rounds }, roster)] : [] };
}
// セクションの「ビュー」: 1セクションを、旧来の st.event / st.entries / st.round / st.rounds / st.judges(=そのセクションの審査員)として読み書きできるようにする
function view(st, sec) {
  const v = { st, sec };
  for (const k of ['event', 'entries', 'round', 'rounds']) Object.defineProperty(v, k, { get: () => sec[k], set: (x) => { sec[k] = x; }, enumerable: true });
  Object.defineProperty(v, 'judges', { get: () => sec.panel, enumerable: true });
  return v;
}
function newSection(st) {
  const n = st.sections.reduce((m, s) => Math.max(m, parseInt(String(s.id).replace(/\D/g, ''), 10) || 0), 0) + 1;
  const sec = { id: 's' + n, name: '', event: null, entries: [], panel: st.judges.slice(), round: null, rounds: [], heatLimit: 12, heatTables: {}, withdrawals: [] };
  st.sections.push(sec); return sec;
}
// 運営APIの対象セクション。sectionId があればそれ、無ければセクションが1つのときだけそれ
function ctx(b, opts) {
  const st = readState(); let sec = null;
  if (b && b.sectionId) { sec = st.sections.find((x) => x.id === b.sectionId); if (!sec) throw new HttpError(404, 'セクションが見つかりません。画面を更新してください'); }
  else if (st.sections.length === 1) sec = st.sections[0];
  else if (st.sections.length > 1) throw new HttpError(400, 'セクションを指定してください');
  if (!sec && !(opts && opts.create)) throw new HttpError(400, 'セクションがありません。「＋追加」からセクションを作ってください');
  return { st, sec, v: sec && view(st, sec) };
}
const roundJudges = (sec, r) => r.judges || sec.panel;
const subIdsOf = (sec) => new Set(sec.rounds.map((r) => r.id).concat(sec.round ? [sec.round.id] : []));
// 一時ファイルに書いてから置き換える。Windowsではウイルス対策ソフト等が一瞬ファイルを掴んで rename が失敗することがあるので、数回やり直す
const napSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* 待てなくても続行 */ } };
function atomicWrite(file, text) {
  let err;
  for (let i = 0; i < 5; i++) {
    try { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); return; }
    catch (e) { err = e; if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) break; napSync(40 * (i + 1)); }
  }
  throw err;
}
function writeState(x) {
  const root = x.st || x;
  try { fs.copyFileSync(STATE, path.join(DATA, 'state.prev.json')); } catch (e) { /* 初回 */ }
  atomicWrite(STATE, JSON.stringify({ judges: root.judges, sections: root.sections }, null, 1)); markDirty(true);
}
function save() { atomicWrite(FILE, JSON.stringify(subs, null, 1)); markDirty(false); }

function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'too-large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const key = (b) => `${b.judge}|${b.roundId}|${b.dance}`;
const FILES = { '/': 'judge.html', '/judge.html': 'judge.html', '/skating.js': 'skating.js', '/admin.html': 'admin.html', '/print.html': 'print.html' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

// ===== 運営画面の利用制限 =====
function adminOk(req) {
  const a = req.socket.remoteAddress, mine = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  Object.values(os.networkInterfaces()).flat().forEach((i) => { mine.add(i.address); mine.add('::ffff:' + i.address); });
  return mine.has(a) || (!!ADMIN_PIN && req.headers['x-admin-pin'] === ADMIN_PIN);
}
function lanUrls() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${PORT}/`);
}

// ===== 審査員端末向け =====
// 審査員が割り当てられていて、ラウンドが開いているセクションの一覧(open)を返す。端末側で、1つなら選択を飛ばし、2つ以上なら選ばせる
function apiState(u) {
  const st = readState(), judge = u.searchParams.get('judge'), known = !!judge && st.judges.includes(judge), open = [];
  if (known) {
    lastSeen[judge] = Date.now();
    for (const sec of st.sections) {
      const r = sec.round; if (!r || !roundJudges(sec, r).includes(judge)) continue;
      open.push({ sectionId: sec.id, sectionName: sec.name || '', round: r, done: r.dances.filter((d) => subs[key({ judge, roundId: r.id, dance: d })]) });
    }
  }
  return { judges: st.judges, open };
}
async function apiSubmit(req, res) {
  let b;
  try { b = JSON.parse(await readBody(req, 1e5)); } catch (e) { if (e instanceof HttpError) throw e; return send(res, 400, { error: 'bad-json' }); }
  if (!b || typeof b !== 'object') return send(res, 400, { error: 'bad-json' });
  const st = readState(), sec = st.sections.find((s) => s.round && s.round.id === b.roundId), r = sec && sec.round;
  if (!r) return send(res, 409, { error: 'round-closed' });
  if (!st.judges.includes(b.judge) || !roundJudges(sec, r).includes(b.judge) || !r.dances.includes(b.dance)) return send(res, 400, { error: 'bad-target' });
  lastSeen[b.judge] = Date.now();
  let v;
  if (r.type === 'check' && b.type === 'check' && Array.isArray(b.marks)) v = S.validateCheckSheet(b.marks, [].concat(...r.heats), r.required);
  else if (r.type === 'rank' && b.type === 'rank' && b.ranks && typeof b.ranks === 'object') v = S.validateRankSheet(b.ranks, r.couples);
  else return send(res, 400, { error: 'bad-type' });
  if (!v.ok) return send(res, 400, { error: v.errors });
  if (subs[key(b)]) return send(res, 200, { ok: true, duplicate: true });
  subs[key(b)] = Object.assign({}, b, { receivedAt: new Date().toISOString() });
  try { save(); } catch (e) { delete subs[key(b)]; return send(res, 500, { error: 'save-failed' }); } // 保存できなかったら受け付けない(端末は再送信できる)
  logLine(Object.assign({ kind: 'submit', sectionId: sec.id }, subs[key(b)]));
  send(res, 200, { ok: true });
}

// ===== 運営画面向けAPI =====
const str = (x) => (x == null ? '' : String(x).trim());
const uniq = (a) => [...new Set(a)];
// ラウンド名の表記ゆれ: 「第1予選」「1予選」「第１次予選」(全角)は「第1次予選」に揃えて保存する。それ以外の名前(準々決勝・最終予選・自由な名前)はそのまま
const normRoundName = (s) => { const m = /^第?(\d+)次?予選$/.exec(String(s == null ? '' : s).normalize('NFKC').trim()); return m ? `第${m[1]}次予選` : str(s); };
const roundSubCount = (roundId) => Object.keys(subs).filter((k) => k.split('|')[1] === roundId).length;
function progress(sec) {
  const r = sec.round; if (!r) return { done: 0, all: 0 };
  const rj = roundJudges(sec, r); let done = 0;
  for (const j of rj) for (const d of r.dances) if (subs[key({ judge: j, roundId: r.id, dance: d })]) done++;
  return { done, all: rj.length * r.dances.length };
}
function summary(sec, st) {
  const p = progress(sec), last = sec.rounds.filter((r) => !r.tiebreak).slice(-1)[0], e = sec.event;
  return { id: sec.id, name: sec.name || '', event: e ? { competition: e.competition, category: e.category, section: e.section } : null, entries: sec.entries.length, panel: sec.panel.slice(),
    state: sec.round ? 'active' : sec.rounds.length ? 'done' : e ? 'ready' : 'empty', roundName: sec.round ? sec.round.name : last ? last.name : '', roundJudges: sec.round ? roundJudges(sec, sec.round).slice() : [], done: p.done, all: p.all,
    canRemove: !sec.branchFrom && !sec.branchOut && !sec.round && !sec.rounds.length && !Object.keys(subs).some((k) => subIdsOf(sec).has(k.split('|')[1])),
    branch: sec.branchFrom ? Object.assign({}, sec.branchFrom) : null,
    kids: sec.branchOut && st ? sec.branchOut.children.map((id) => st.sections.find((x) => x.id === id)).filter(Boolean).map((k) => { const m = summary(k); return { id: k.id, name: m.name, abbr: k.branchFrom.abbr, dance: k.branchFrom.dance, state: m.state, roundName: m.roundName }; }) : null };
}

// ===== 総合成績(種目別に分岐した競技会の最終結果)=====
// 親(予選)と、種目ごとの子(準々決勝/最終予選 → 準決勝 → 決勝)の結果から、skating.js の overallFromSections で計算する。保存はせず毎回計算する。
//   欠場(entry.absent)は参加組数に数えず、全種目で第1次予選落ちより下(出場した全組の次の順位から、欠場の組数ぶんの帯の平均)として表の最後に「欠場」と出す。
const DANCE_ORDER = IMP.STANDARD.concat(IMP.LATIN);
function overallOf(st, par) {
  if (!par || !par.branchOut) return null;
  const bo = par.branchOut, pv = view(st, par), firstRound = bo.firstRound || '準々決勝';
  const kids = bo.children.map((id) => st.sections.find((x) => x.id === id)).filter(Boolean);
  const res = { status: 'waiting', provisional: false, dances: [], rows: [], waiting: [], finalSize: 6, bandLabels: [], sectionName: par.name || '' };
  const notDone = (x) => !x || x.error || x.status !== 'done';
  const mark = (x) => { if (x.missing && x.missing.length && !x.confirmedAt) res.provisional = true; };
  // 親のラウンド(分岐したラウンドまで)。落ちた組は、そのラウンドで落ちたことにする
  const info = [], out = {}, pnames = []; let prevMain = null;
  for (const r of pv.rounds) {
    if (r.tiebreak) continue;
    const x = resultOf(pv, r);
    if (notDone(x)) { res.waiting.push(`親の「${r.name}」の結果が確定していません`); } else {
      mark(x); const adv = new Set(x.advance.map(Number)), i = info.length, wdp = prevMain ? wdAfter(par, prevMain.id) : []; // 前のラウンドを通過して棄権した組は、このラウンドに進出して落ちた扱い(参加組数に数える)
      info.push({ name: r.name, entered: r.couples.length + wdp.length, advanced: adv.size }); pnames.push(r.name);
      r.couples.forEach((c) => { if (!adv.has(c)) out[c] = i; }); wdp.forEach((c) => { out[c] = i; });
    }
    prevMain = r;
    if (r.id === bo.roundId) break;
  }
  const dances = [];
  for (const k of kids) {
    const kv = view(st, k), mains = kv.rounds.filter((q) => !q.tiebreak), abbr = k.branchFrom.abbr, dn = k.branchFrom.dance, fin = mains[mains.length - 1];
    if (!fin || fin.type !== 'rank') { res.waiting.push(`${abbr}(${dn})は決勝が終わっていません`); continue; }
    const fx = resultOf(kv, fin);
    if (notDone(fx) || !fx.rows) { res.waiting.push(`${abbr}(${dn})の決勝の結果が確定していません`); continue; }
    mark(fx);
    const rounds = info.slice(), kout = Object.assign({}, out), finalists = {}, fwd = {}; let good = true;
    const pre = mains.slice(0, -1);
    for (let pi = 0; pi < pre.length; pi++) {
      const r = pre[pi];
      if (r.type !== 'check') continue;
      const x = resultOf(kv, r);
      if (notDone(x)) { res.waiting.push(`${abbr}(${dn})の「${r.name}」の結果が確定していません`); good = false; break; }
      // 前のラウンド(最初のラウンドなら親の分岐ラウンドの後の棄権+この種目の最初のラウンド前の棄権)を通過して棄権した組は、このラウンドに進出して落ちた扱い
      mark(x); const adv = new Set(x.advance.map(Number)), idx = rounds.length, wdp = (pi === 0 ? firstWdOf(kv) : wdAfter(k, pre[pi - 1].id)).filter((n) => !r.couples.includes(n));
      rounds.push({ name: r.name, entered: r.couples.length + wdp.length, advanced: adv.size });
      r.couples.forEach((c) => { if (!adv.has(c)) kout[c] = idx; }); wdp.forEach((c) => { kout[c] = idx; });
    }
    if (!good) continue;
    fx.rows.forEach((w) => { finalists[w.no] = { place: w.place, avg: w.dances[0].avg, tied: w.dances[0].tied }; });
    // 決勝進出後の棄権(決勝は踊らない): 棄権の帯(実施組数+1〜F)の平均が、その種目の成績点
    if (fx.fin && fx.fin.withdrawn && fx.fin.withdrawn.length) fx.fin.withdrawn.forEach((n) => { fwd[n] = { score: (fx.fin.held + 1 + fx.fin.total) / 2 }; });
    dances.push({ key: abbr, name: dn, rounds, finalists, out: kout, fwd });
  }
  if (res.waiting.length || !dances.length) { res.status = 'waiting'; res.progress = { done: dances.length, all: kids.length }; return res; }
  dances.sort((a, b) => DANCE_ORDER.indexOf(a.name) - DANCE_ORDER.indexOf(b.name));
  let labels;
  if (!bo.roundId) { // 親のラウンドが0個(第1予選の前から分岐): 子のラウンド名を、最後のラウンドから逆順に並べる(12位まで=準決勝、24位まで=その前…)。長い子を先に
    labels = [];
    dances.map((d) => d.rounds.map((q) => q.name)).sort((a, b) => b.length - a.length).forEach((names) => names.slice().reverse().forEach((n) => { if (!labels.includes(n)) labels.push(n); }));
  } else {
    labels = ['準決勝']; if (firstRound !== '準決勝') labels.push(firstRound);
    pnames.slice().reverse().forEach((n) => { if (labels[labels.length - 1] !== n) labels.push(n); });
  }
  res.bandLabels = labels;
  try {
    const o = S.overallFromSections({ couples: par.entries.map((e) => ({ no: e.no, absent: !!e.absent })), dances, bandLabels: labels, finalSize: res.finalSize });
    const by = new Map(par.entries.map((e) => [e.no, e]));
    res.status = 'done'; res.progress = { done: dances.length, all: kids.length };
    res.dances = o.dances.map((d) => ({ key: d.key, name: d.name }));
    res.rows = o.rows.map((r) => { const e = by.get(r.no) || {}; return Object.assign({}, r, { male: e.male || '', female: e.female || '', reg: e.reg || '', cls: e.cls || '', cells: r.cells.map((c) => (c.kind === 'out' ? Object.assign({}, c, { roundAbbr: S.abbrRound(c.round) }) : c)) }); });
  } catch (e) { res.status = 'error'; res.error = String(e.message || e); }
  return res;
}
function status(secId) {
  const st = readState(), now = Date.now(), out = {}, seenAgo = {}, sec = st.sections.find((x) => x.id === secId) || st.sections[0] || null, v = sec && view(st, sec);
  if (sec && sec.round) for (const j of roundJudges(sec, sec.round)) for (const d of sec.round.dances) {
    const r = subs[key({ judge: j, roundId: sec.round.id, dance: d })];
    if (r) (out[j] = out[j] || {})[d] = r;
  }
  for (const j of st.judges) seenAgo[j] = lastSeen[j] ? now - lastSeen[j] : null;
  const results = {};
  if (v) for (const r of v.rounds) if (!r.tiebreak) { results[r.id] = resultOf(v, r); if (r.type === 'check') results[r.id].wd = wdInfoOf(v, r); }
  return { judges: st.judges, panel: sec ? sec.panel : [], cur: sec ? sec.id : null, sections: st.sections.map((x) => summary(x, st)), branchFrom: sec && sec.branchFrom || null, branchOut: sec && sec.branchOut ? Object.assign({}, sec.branchOut) : null, branchPlan: v ? branchPlanOf(v) : null, overall: sec && sec.branchOut ? overallOf(st, sec) : null, event: sec ? sec.event : null, entries: sec ? sec.entries : [], round: sec ? sec.round : null, rounds: sec ? sec.rounds : [], withdrawals: sec ? sec.withdrawals || [] : [], wdConfirm: sec ? sec.wdConfirm || [] : [], wdAsk: v ? wdAskOf(v) : [], firstWd: v ? firstWdOf(v) : [], heatPlan: v ? heatPlanOf(v) : null,
    submissions: out, seenAgo, results, backup: backupInfo(), urls: lanUrls(), now: new Date().toISOString() };
}

// 大会(セクション)を入れ替える前に、保存データ全体を data/archive-日時/ へ退避し、そのセクションの提出だけを消す(他のセクションには触れない)
function archiveSection(sec) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14), dir = path.join(DATA, 'archive-' + stamp + '-' + sec.id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [src, name] of [[FILE, 'submissions.json'], [STATE, 'state.json'], [LOG, 'log.jsonl']]) { try { fs.copyFileSync(src, path.join(dir, name)); } catch (e) { /* なければ無視 */ } }
  const ids = subIdsOf(sec); for (const k of Object.keys(subs)) if (ids.has(k.split('|')[1])) delete subs[k];
  save();
  return dir;
}


// ===== 集計(skating.js を使って、終了したラウンドの結果を計算する) =====
const sheetOf = (j, r, d) => subs[key({ judge: j, roundId: r.id, dance: d })];
const nums = (a) => a.map(Number).sort((x, y) => x - y);

// 1つのラウンド単体の集計。予選・準決勝=チェック数の合計 / 同点決勝=順位法で上位 slots 組
function baseOf(st, r) {
  const judges = r.judges || st.judges, missing = [];
  if (r.type === 'check') {
    const sheets = [], byDance = {}, grid = {};
    for (const d of r.dances) {
      byDance[d] = []; grid[d] = {};
      for (const j of judges) {
        const s = sheetOf(j, r, d);
        if (s && s.type === 'check') { sheets.push(s.marks); byDance[d].push(s.marks); grid[d][j] = nums(s.marks); } else missing.push({ judge: j, dance: d });
      }
    }
    if (!sheets.length) return { noData: true, missing };
    const tally = S.tallyChecks(sheets, r.couples), sel = S.selectCallbacks(tally, r.required), per = {};
    for (const d of r.dances) per[d] = S.tallyChecks(byDance[d], r.couples);
    return { kind: 'check', tally, per, grid, gridJudges: judges.slice(), missing, advance: nums(sel.advance), tied: nums(sel.tied), slots: sel.slots, hasTie: sel.hasTie };
  }
  // 同点決勝: 前のラウンドと同じ全種目で順位をつけ、全審査員×全種目の順位を1つにまとめて規定5〜8で順位を決める
  // (旧データ: 種目が1つだけ('同点決勝')でもそのまま動く)
  const ranks = [];
  for (const d of r.dances) for (const j of judges) { const s = sheetOf(j, r, d); if (s && s.type === 'rank') ranks.push({ judge: j, dance: d, ranks: s.ranks }); else missing.push({ judge: j, dance: d }); }
  if (!ranks.length) return { noData: true, missing };
  const res = S.resolveTiebreakRound(r.couples.map(String), r.tiebreak.slots, ranks.map((x) => x.ranks));
  const places = {}; for (const id of Object.keys(res.result)) places[id] = res.result[id].place;
  return { kind: 'tiebreak', dances: r.dances.slice(), cols: ranks.map((x) => ({ judge: x.judge, dance: x.dance })), judges: ranks.map((x) => x.judge), marks: ranks.map((x) => x.ranks), places, missing, advance: nums(res.advance), tied: nums(res.stillTied), slots: res.slots, hasTie: res.stillTied.length > 0 };
}

// 通過者の確定までの流れ。境目に同点があれば「全員通過」か「同点決勝」(→さらに同点なら繰り返し)
function resolveChain(st, r, acc) {
  acc = acc || { advance: [], steps: [], missing: [], allNodes: [] };
  const b = baseOf(st, r);
  if (b.noData) { acc.status = 'noData'; acc.missing = acc.missing.concat(b.missing); return acc; }
  if (!acc.steps.length) { acc.tally = b.tally; acc.per = b.per; acc.grid = b.grid; acc.gridJudges = b.gridJudges; }
  acc.missing = acc.missing.concat(b.missing);
  acc.advance.push(...b.advance);
  acc.steps.push({ id: r.id, name: r.name, kind: b.kind, dances: b.dances, cols: b.cols, advance: b.advance, tied: b.tied, slots: b.slots, judges: b.judges, marks: b.marks, places: b.places });
  if (!b.hasTie) { acc.status = 'done'; return acc; }
  if (r.decision && r.decision.mode === 'all') { acc.advance.push(...b.tied); acc.allNodes.push(r.id); acc.status = 'done'; return acc; }
  const child = [st.round].concat(st.rounds).find((x) => x && x.tiebreak && x.tiebreak.parent === r.id);
  if (child) {
    if (child === st.round) { acc.status = 'waiting'; acc.nodeId = r.id; acc.tied = b.tied; acc.slots = b.slots; acc.child = child.name; return acc; }
    return resolveChain(st, child, acc);
  }
  acc.status = 'needDecision'; acc.nodeId = r.id; acc.nodeName = r.name; acc.tied = b.tied; acc.slots = b.slots;
  return acc;
}

// 決勝(順位法)の1つ前のラウンドを通過して棄権した組 / 決勝進出者数F(棄権を含む)・実施組数・棄権の組をまとめる
function finalWdOf(v, r) {
  if (!r || r.tiebreak || r.type !== 'rank' || !v.sec) return [];
  const mains = v.rounds.filter((q) => !q.tiebreak), i = mains.findIndex((q) => q.id === r.id);
  if (i < 1) return firstWdOf(v).filter((n) => !r.couples.includes(n)); // 種目別の子で、最初のラウンドがいきなり決勝のとき
  return wdAfter(v.sec, mains[i - 1].id).filter((n) => !r.couples.includes(n));
}
const finInfo = (v, r) => { const wd = finalWdOf(v, r); return { total: r.couples.length + wd.length, held: r.couples.length, withdrawn: wd, below: r.couples.length + wd.length + 1 }; };

// 決勝(順位法・総合戦)の集計
function finalResult(st, r) {
  const judges = r.judges || st.judges, missing = [], dances = [], marksOut = {}, counts = {};
  for (const d of r.dances) {
    const marks = {}; r.couples.forEach((c) => (marks[c] = []));
    let n = 0;
    for (const j of judges) {
      const s = sheetOf(j, r, d);
      if (!s || s.type !== 'rank') { missing.push({ judge: j, dance: d }); continue; }
      n++; r.couples.forEach((c) => marks[c].push(s.ranks[c]));
    }
    if (!n) return { type: 'final', status: 'noData', missing };
    counts[d] = n; dances.push({ name: d, marks }); marksOut[d] = marks;
  }
  const evenD = () => Object.keys(counts).filter((d) => counts[d] % 2 === 0 && counts[d] < judges.length);
  if (st.sec && st.sec.branchFrom && dances.length === 1) { // 種目別の子: 1種目の決勝は単科(規定5〜8)で直接順位を決める(同点を規定10・11に流さない)
    const one = S.rankSingleDance(dances[0].marks);
    const rows1 = r.couples.map((c) => ({ no: c, dances: [{ place: one[c].place, avg: one[c].avg, tied: one[c].tied }], total: one[c].avg, place: one[c].place, via: 'single' })).sort((a, b) => a.place - b.place || a.no - b.no);
    return { type: 'final', status: 'done', rows: rows1, dances: r.dances, trace: [], judges, marks: marksOut, missing, counts, evenDances: evenD(), fin: finInfo(st, r) };
  }
  const sc = S.scoreFinal(dances), rows = r.couples.map((c) => {
    const o = sc.overall.places[c];
    return { no: c, dances: sc.perDance.map((d) => ({ place: d.result[c].place, avg: d.result[c].avg, tied: d.result[c].tied })), total: o.total, place: o.place, via: o.via };
  }).sort((a, b) => a.place - b.place || a.no - b.no);
  // 未提出で審査員数が減った種目(偶数になると過半数の考え方が変わるので、運営画面・印刷で警告する)
  const evenDances = Object.keys(counts).filter((d) => counts[d] % 2 === 0 && counts[d] < judges.length);
  return { type: 'final', status: 'done', rows, dances: r.dances, trace: sc.overall.trace, judges, marks: marksOut, missing, counts, evenDances, fin: finInfo(st, r) };
}

const missSig = (m) => (m || []).map((x) => x.judge + ':' + x.dance).sort().join(',');
function resultOf(st, r) {
  try {
    let x;
    if (r.type === 'check') {
      x = resolveChain(st, r); x.type = 'check'; x.required = r.required; x.dances = r.dances;
      // このラウンドに進出して棄権した組(前のラウンドを通過したが棄権)。チェック表には全部0点の行で載せ、備考「棄権」(通過枠・順位の計算には入れない)
      if (st.sec) { const mains = st.rounds.filter((q) => !q.tiebreak), i = mains.findIndex((q) => q.id === r.id); x.wdIn = (i < 0 ? [] : i < 1 ? firstWdOf(st) : wdAfter(st.sec, mains[i - 1].id)).filter((n) => !r.couples.includes(n)); }
    }
    else x = finalResult(st, r);
    // 未提出のまま終了した結果は暫定。運営が「確認済み」にすると暫定表示が外れる(未提出の内容が変われば無効になる)
    if (x.missing && x.missing.length && r.confirmed && r.confirmed.sig === missSig(x.missing)) x.confirmedAt = r.confirmed.at;
    return x;
  } catch (e) { return { error: String(e.message || e) }; }
}


// ===== ヒート表(掲示用)=====
// 次のラウンドの組をヒートに分けた表を、ラウンドを始める前に「案 → 確定」の2段階で作って掲示できるようにする。
//   キー 'first' = 最初のラウンドの前 / キー <ラウンドID> = そのラウンドの通過者による次のラウンドの前
//   保存: sec.heatTables[key] = { kind: 'heat'|'final', heats: [[背番号...]...], confirmed, sig(対象の背番号の署名), at }
//   前のラウンドの結果が変わって対象の背番号が変わると、署名が合わなくなり、確定済みでも「案」(stale)に戻る
const sigOf = (a) => a.join(',');
// 棄権(競技開始後): 保存は sec.withdrawals = [{ no, afterRoundId, at }](「afterRoundId のラウンドを通過したが、次のラウンドで棄権する組」)。
//   出場者(entries)やラウンドの記録(rounds)は書き換えない。次のラウンドの組(ヒート表の対象)から外し、総合成績では「次のラウンドで落ちた組」に数える。
const wdAfter = (sec, rid) => nums((sec.withdrawals || []).filter((w) => w.afterRoundId === rid).map((w) => w.no));
const parentOf = (v) => (v.sec.branchFrom && v.st ? v.st.sections.find((x) => x.id === v.sec.branchFrom.sectionId) || null : null);
const kidsOf = (st, par) => ((par && par.branchOut && par.branchOut.children) || []).map((id) => st.sections.find((x) => x.id === id)).filter(Boolean);
// 種目別の子の「最初のラウンド」で棄権する組 = 親の分岐ラウンドの後に入力された棄権(全種目共通。親から読む)+この種目だけの「最初のラウンド前の棄権」(afterRoundId=null)
const firstWdOf = (v) => { const sec = v.sec; if (!sec.branchFrom) return []; const par = parentOf(v); return nums(uniq((par && sec.branchFrom.roundId ? wdAfter(par, sec.branchFrom.roundId) : []).concat(wdAfter(sec, null)))); };
const splitHeats = (a, k) => { const n = a.length, base = Math.floor(n / k), ex = n % k, out = []; let p = 0; for (let i = 0; i < k; i++) { const sz = base + (i < ex ? 1 : 0); out.push(a.slice(p, p + sz)); p += sz; } return out; };
const heatKeyNow = (v) => { const m = v.rounds.filter((q) => !q.tiebreak); return m.length ? m[m.length - 1].id : 'first'; };
function heatCtx(v, key) {
  // シード: entry.seed = N(2以上)は、N番目のラウンド(同点決勝を除く)から参加する。それ以前のラウンドには出ない。
  const seedsAt = (n) => nums(v.entries.filter((e) => e.seed === n && !e.absent).map((e) => e.no));
  if (key === 'first') { const fw = firstWdOf(v), cp0 = nums(v.entries.filter((e) => !(e.seed >= 2) && !e.absent && !fw.includes(e.no)).map((e) => e.no)); return { key, label: '最初のラウンド', after: null, couples: cp0, withdrawn: nums(v.entries.filter((e) => fw.includes(e.no) && !e.absent).map((e) => e.no)), finalists: cp0.length + fw.length, prevHeats: null, status: 'ok', seeds: [], seedRound: null, seedLater: nums(v.entries.filter((e) => e.seed >= 2 && !e.absent).map((e) => e.no)) }; }
  const r = v.rounds.find((q) => q.id === key && !q.tiebreak);
  if (!r || r.type !== 'check') return null;
  const nextNo = v.rounds.filter((q) => !q.tiebreak).findIndex((q) => q.id === key) + 2, sd = seedsAt(nextNo);
  const x = resultOf(v, r), base = { key, label: `${r.name}の次のラウンド`, after: r.name, prevHeats: r.heats ? r.heats.length : null, seeds: sd, seedRound: nextNo };
  if (x.error || x.status !== 'done') return Object.assign(base, { status: x.status || 'noData', couples: [] });
  const advN = nums(x.advance), wd = wdAfter(v.sec, key).filter((n) => advN.includes(n));
  const cp = nums(uniq(advN.concat(sd))).filter((n) => !wd.includes(n));
  return Object.assign(base, { status: 'ok', passed: advN.length, withdrawn: wd, couples: cp, finalists: cp.length + wd.length });
}
function heatDefault(v, c) { // 初期のヒート割り: 最初のラウンドは上限組数(Excelに Heat 列があればそれ)、以降は前ラウンドのヒート数の半分(奇数は切り上げ)。背番号順
  const n = c.couples.length; let k;
  if (c.key === 'first') {
    const fe = v.entries.filter((e) => c.couples.includes(e.no));
    if (fe.length && fe.every((e) => e.heat)) {
      const g = {}; fe.forEach((e) => (g[e.heat] = g[e.heat] || []).push(e.no));
      return { heats: Object.keys(g).map(Number).sort((a, b) => a - b).map((h) => nums(g[h])), count: Object.keys(g).length };
    }
    k = Math.ceil(n / (v.sec.heatLimit || 12));
  } else k = Math.ceil((c.prevHeats || 2) / 2);
  k = Math.max(1, Math.min(k, Math.max(n, 1)));
  return { heats: splitHeats(c.couples, k), count: k };
}
function heatTableOf(v, key) {
  const sec = v.sec, c = heatCtx(v, key); if (!c) return null;
  const limit = sec.heatLimit || 12, mains = v.rounds.filter((q) => !q.tiebreak);
  const used = key === 'first' ? (v.rounds.length > 0 || !!v.round) : (mains.findIndex((q) => q.id === key) < mains.length - 1 || (!!v.round && !v.round.tiebreak));
  const stored = sec.heatTables && sec.heatTables[key];
  if (c.status !== 'ok') return Object.assign(c, { waiting: true, kind: 'heat', heats: [], confirmed: false, stale: false, used, limit, over: [], need: 0, defaultCount: 0 });
  const def = heatDefault(v, c), valid = !!stored && stored.sig === sigOf(c.couples), kind = stored ? stored.kind : 'heat';
  const heats = valid ? stored.heats : kind === 'final' ? [c.couples.slice()] : def.heats;
  const over = kind === 'heat' ? heats.map((h, i) => (h.length > limit ? { heat: i + 1, n: h.length } : null)).filter(Boolean) : [];
  return Object.assign(c, { waiting: false, kind, heats, confirmed: valid && !!stored.confirmed, stale: !!stored && !valid, used, limit, over, need: Math.ceil(c.couples.length / limit), defaultCount: def.count });
}
// 棄権の入力・取り消しができるか(結果表の「棄権」ボタンの出し分け用)
//   toFinal: 次のラウンドが決勝か(始まっていれば実際の方式、始まる前はヒート表パネルの「決勝(ヒートなし)」の選択で判定。自動判定はしない)
//   決勝のとき: finalists=決勝進出者数F(棄権を含む)、held=実施組数(F−棄権数)。②(次の予選)のときは held=残りの組数
function wdInfoOf(v, r) {
  const sec = v.sec, withdrawn = wdAfter(sec, r.id), mains = v.rounds.filter((q) => !q.tiebreak), i = mains.findIndex((q) => q.id === r.id);
  const nxt = mains[i + 1] || (v.round && !v.round.tiebreak ? v.round : null), stored = sec.heatTables && sec.heatTables[r.id];
  const toFinal = nxt ? nxt.type === 'rank' : !!(stored && stored.kind === 'final');
  const c = heatCtx(v, r.id), held = c && c.status === 'ok' ? c.couples.length : null, finalists = held == null ? null : held + (c.withdrawn || []).length;
  const base = { withdrawn, toFinal, held, finalists };
  if (sec.branchOut) { // 親: 分岐ラウンドの後の棄権(全種目共通)だけ。どの種目も始まっておらず、種目別のヒート表(最初のラウンド)が確定していない間
    const kids = kidsOf(v.st, sec);
    if (r.id !== sec.branchOut.roundId || i !== mains.length - 1) return Object.assign(base, { can: false, code: 'branch', why: '分岐より前のラウンドの棄権は、分岐した後は変更できません(親を再開して直してください)' });
    if (kids.some(kidStarted)) return Object.assign(base, { can: false, code: 'started', why: 'いずれかの種目がすでに始まっています。これ以降の棄権は、各種目のタブで種目ごとに入力してください' });
    if (kids.some((k) => k.heatTables && k.heatTables.first && k.heatTables.first.confirmed)) return Object.assign(base, { can: false, code: 'confirmed', why: '種目別のヒート表(最初のラウンド)が確定しています。各種目のヒート表で確定を解除してから、棄権を入力してください' });
    const tp = heatTableOf(v, r.id);
    if (!tp || tp.waiting) return Object.assign(base, { can: false, code: 'waiting', why: '結果(同点の扱いを含む)が確定していません' });
    return Object.assign(base, { can: true, code: '', why: '' });
  }
  const t = heatTableOf(v, r.id);
  if (!t || t.waiting) return Object.assign(base, { can: false, code: 'waiting', why: '結果(同点の扱いを含む)が確定していません' });
  if (t.used) return Object.assign(base, { can: false, code: 'used', why: '次のラウンドがすでに始まっています' });
  if (t.confirmed) return Object.assign(base, { can: false, code: 'confirmed', why: '次のラウンドのヒート表が確定しています。ヒート表の「案に戻して直す」で確定を解除してから、棄権を入力してください' });
  return Object.assign(base, { can: true, code: '', why: '' });
}
function heatPlanOf(v) {
  const sec = v.sec, tables = [];
  if (v.entries.length) { const t = heatTableOf(v, 'first'); if (t) tables.push(t); }
  for (const r of v.rounds) if (!r.tiebreak && r.type === 'check') { const t = heatTableOf(v, r.id); if (t) tables.push(t); }
  return { limit: sec.heatLimit || 12, curKey: heatKeyNow(v), tables };
}
const parseHeats = (raw, couples) => {
  const heats = (Array.isArray(raw) ? raw : []).map((h) => uniq((Array.isArray(h) ? h : []).map(Number)).sort((x, y) => x - y)), flat = [].concat(...heats);
  if (!heats.length || heats.length > 20 || heats.some((h) => !h.length) || flat.length !== couples.length || flat.some((x) => !couples.includes(x)) || uniq(flat).length !== flat.length)
    throw new HttpError(400, '全ての組を、ちょうど1つのヒートに割り当ててください(ヒートは1〜20)');
  return heats;
};

// ===== 種目別分岐 =====
// 親(総合戦のセクション)の最後のチェック法ラウンドの通過者を、種目ごとの子セクション(1種目だけの競技会)にコピーする。
//   親: sec.branchOut = { roundId, roundName, at, firstRound, heats, children: [子のID...] }
//   子: sec.branchFrom = { sectionId, roundId, roundName, dance, abbr, firstRound, at }
const DANCE_ABBR = { 'ワルツ': 'W', 'タンゴ': 'T', 'ヴィニーズワルツ': 'V', 'スローフォックストロット': 'F', 'クイックステップ': 'Q', 'チャチャチャ': 'C', 'サンバ': 'S', 'ルンバ': 'R', 'パソドブレ': 'P', 'ジャイブ': 'J' };
const abbrOf = (d) => DANCE_ABBR[d] || String(d).slice(0, 1);
const lastMainRound = (v) => [...v.rounds].reverse().find((q) => !q.tiebreak) || null;
function branchBase(v, forExport) {
  const sec = v.sec;
  if (sec.branchFrom) return { ok: false, reason: '分岐で作られた競技会は、さらに分岐できません' };
  if (sec.branchOut && !forExport) return { ok: false, reason: 'このセクションはすでに種目別に分岐しています' };
  if (v.round && !forExport) return { ok: false, reason: '進行中のラウンドがあります。先に終了してください' };
  const r = lastMainRound(v);
  if (!r) { // 親のラウンドが0個: 第1予選の前から種目別に分ける(moore型)。欠場でない全エントリーを子にコピーし、シード設定も引き継ぐ
    if (v.round) return { ok: false, reason: '進行中のラウンドがあります。先に終了してください' };
    const live = v.entries.filter((e) => !e.absent), couples = nums(live.filter((e) => !(e.seed >= 2)).map((e) => e.no));
    if (!v.event || !live.length) return { ok: false, reason: '先に出場者を登録してください' };
    if (couples.length < 2) return { ok: false, reason: '最初のラウンドに出る組が2組未満です' };
    return { ok: true, zero: true, r: null, x: null, couples, copy: nums(live.map((e) => e.no)), nextNo: 1 };
  }
  if (r.type !== 'check') return { ok: false, reason: '分岐できるのは、予選・準決勝(チェック法)のラウンドの次からです' };
  const x = resultOf(v, r);
  if (x.error || x.status !== 'done') return { ok: false, reason: '通過者が確定していません(境目の同点の扱いを決めてください)' };
  if (x.missing && x.missing.length && !x.confirmedAt) return { ok: false, reason: '未提出のまま終了した結果は暫定です。運営が「確認済み」にしてから分岐してください' };
  const nextNo = v.rounds.filter((q) => !q.tiebreak).length + 1, late = v.entries.filter((e) => e.seed > nextNo);
  if (late.length) return { ok: false, reason: `シード(${late.map((e) => e.no + '番').join('、')})は、分岐の後のラウンドから参加する設定です。種目別に分けられません` };
  const couples = nums(uniq(x.advance.map(Number).concat(v.entries.filter((e) => e.seed === nextNo).map((e) => e.no))));
  if (couples.length < 2) return { ok: false, reason: '通過者が2組未満です' };
  return { ok: true, r, x, couples, copy: couples, nextNo };
}
function branchPlanOf(v) {
  if (v.sec.branchFrom) return null;
  const p = branchBase(v);
  if (!p.ok) return { ready: false, reason: p.reason };
  const base = IMP.defaultDances(v.event && v.event.section);
  if (p.zero) return { ready: true, zero: true, roundId: null, roundName: null, flag: true, couples: p.couples.length, entries: p.copy.length, panel: v.sec.panel.length, firstRound: '第1次予選', firstRoundChoices: ['第1次予選', '準々決勝', '最終予選', '準決勝'],
    choices: base.map((d) => ({ name: d, abbr: abbrOf(d), inRound: true })) };
  return { ready: true, roundId: p.r.id, roundName: p.r.name, flag: !!p.r.branchNext, couples: p.couples.length, panel: v.sec.panel.length, firstRound: '準々決勝', firstRoundChoices: ['準々決勝', '最終予選', '準決勝'],
    choices: uniq(base.concat(p.r.dances)).map((d) => ({ name: d, abbr: abbrOf(d), inRound: p.r.dances.includes(d) })) };
}
// 種目をまたぐ棄権の確認: 他の種目で棄権した組が、この種目でまだ生き残っていて未処理のとき(次のラウンドを始める前)。
//   「出場する」(sec.wdConfirm に記録)か「この種目も棄権にする」(sec.withdrawals に記録)を選ぶまで、その組を含むラウンドは開始できない
function wdAskOf(v) {
  const sec = v.sec; if (!sec.branchFrom || v.round) return [];
  const par = parentOf(v); if (!par || !par.branchOut) return [];
  const mains = v.rounds.filter((q) => !q.tiebreak), last = mains[mains.length - 1] || null;
  let live;
  if (!last) live = heatCtx(v, 'first').couples;
  else { if (last.type !== 'check') return []; const c = heatCtx(v, last.id); if (!c || c.status !== 'ok') return []; live = c.couples; }
  const mine = (sec.withdrawals || []).map((w) => w.no).concat(sec.wdConfirm || []), others = kidsOf(v.st, par).filter((k) => k.id !== sec.id), out = [];
  for (const no of live) {
    if (mine.includes(no)) continue;
    const from = [];
    for (const k of others) for (const w of k.withdrawals || []) if (w.no === no) { const kr = w.afterRoundId ? k.rounds.find((q) => q.id === w.afterRoundId) : null; from.push({ dance: k.branchFrom.dance, abbr: k.branchFrom.abbr, after: kr ? kr.name : null }); }
    if (from.length) out.push({ no, from });
  }
  return out;
}
// 最初のラウンドの前のヒート案を、いまの組で作り直す(確定中は呼ぶ側で拒否済み)
function resetFirstHeats(st, k) {
  const kv = view(st, k), c = heatCtx(kv, 'first'), old = k.heatTables && k.heatTables.first, par = st.sections.find((x) => x.id === (k.branchFrom && k.branchFrom.sectionId));
  const n = old && old.heats && old.heats.length ? old.heats.length : par && par.branchOut ? par.branchOut.heats : 2;
  k.heatTables = k.heatTables || {};
  k.heatTables.first = { kind: 'heat', heats: splitHeats(c.couples, Math.max(1, Math.min(n || 2, c.couples.length))), confirmed: false, sig: sigOf(c.couples), at: new Date().toISOString() };
}
const kidStarted = (k) => !!k.round || k.rounds.length > 0 || Object.keys(subs).some((x) => subIdsOf(k).has(x.split('|')[1]));
const lockedParent = (sec, what) => { if (sec.branchOut) throw new HttpError(409, `種目別に分岐済みのため、${what}はできません(親を再開して直してください)`); };
// --- 残存者のExcel出力(取り込みひな形と同じ列)。外部パッケージなしで最小のxlsxを作る ---
const CRC_T = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const x of buf) c = CRC_T[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zipStore(files) {
  const parts = [], cen = []; let off = 0;
  for (const f of files) {
    const nm = Buffer.from(f.name), crc = crc32(f.data), sz = f.data.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(sz, 18); lh.writeUInt32LE(sz, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, f.data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(sz, 20); ch.writeUInt32LE(sz, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    cen.push(ch, nm); off += 30 + nm.length + sz;
  }
  const cb = Buffer.concat(cen), eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(files.length, 8); eo.writeUInt16LE(files.length, 10); eo.writeUInt32LE(cb.length, 12); eo.writeUInt32LE(off, 16);
  return Buffer.concat(parts.concat([cb, eo]));
}
const xe = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function entriesXlsx(meta, entries) {
  const col = (i) => 'ABCDE'[i], rows = [['Competition', meta.competition], ['Category', meta.category], ['Section', meta.section], [], ['Entry No.', 'Registration No.', 'Class', 'Name Male', 'Name Female']].concat(entries.map((e) => [e.no, e.reg, e.cls, e.male, e.female]));
  const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    rows.map((r, i) => `<row r="${i + 1}">` + r.map((v, c) => (v === '' || v == null ? '' : typeof v === 'number' ? `<c r="${col(c)}${i + 1}"><v>${v}</v></c>` : `<c r="${col(c)}${i + 1}" t="inlineStr"><is><t>${xe(v)}</t></is></c>`)).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const f = (name, text) => ({ name, data: Buffer.from(text, 'utf8') }), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zipStore([
    f('[Content_Types].xml', H + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    f('_rels/.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    f('xl/workbook.xml', H + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="残存者" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    f('xl/_rels/workbook.xml.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    f('xl/worksheets/sheet1.xml', sheet)]);
}

// --- 最終結果(総合成績)のExcel出力。書式つきの1シート。cell = 値 または { v, s(スタイル名) } ---
// スタイル: title / head / c(中央) / l(左) / n(数値・中央)。同点の行は t を付けた版(cT / lT / nT)で薄い黄色。
const XL_STYLE = { title: 1, head: 2, c: 3, l: 4, n: 5, cT: 6, lT: 7, nT: 8, note: 9 };
const xlCol = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
function sheetXlsx(sheetName, rows, o) {
  o = o || {}; const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', f = (name, text) => ({ name, data: Buffer.from(text, 'utf8') });
  const ncol = Math.max.apply(null, rows.map((r) => r.length).concat([1]));
  const cells = (r, i) => r.map((c, k) => {
    const v = c && typeof c === 'object' ? c.v : c, st = c && typeof c === 'object' && c.s ? XL_STYLE[c.s] : 0, ref = xlCol(k) + (i + 1), sa = st ? ` s="${st}"` : '';
    if (v === '' || v == null) return st ? `<c r="${ref}"${sa}/>` : '';
    return typeof v === 'number' ? `<c r="${ref}"${sa}><v>${v}</v></c>` : `<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`;
  }).join('');
  const frz = o.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane${o.freeze.col ? ` xSplit="${o.freeze.col}"` : ''} ySplit="${o.freeze.row}" topLeftCell="${xlCol(o.freeze.col || 0)}${o.freeze.row + 1}" activePane="${o.freeze.col ? 'bottomRight' : 'bottomLeft'}" state="frozen"/></sheetView></sheetViews>` : '';
  const cols = o.widths ? '<cols>' + o.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>' : '';
  const sheet = H + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' + `<dimension ref="A1:${xlCol(ncol - 1)}${rows.length}"/>` + frz + cols + '<sheetData>' +
    rows.map((r, i) => `<row r="${i + 1}">${cells(r, i)}</row>`).join('') + '</sheetData><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
  const bd = '<border><left style="thin"><color rgb="FF999999"/></left><right style="thin"><color rgb="FF999999"/></right><top style="thin"><color rgb="FF999999"/></top><bottom style="thin"><color rgb="FF999999"/></bottom><diagonal/></border>';
  const al = (h, wrap) => `<alignment horizontal="${h}" vertical="center"${wrap ? ' wrapText="1"' : ''}/>`;
  const xf = (font, fill, border, align) => `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;
  const styles = H + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="4"><font><sz val="11"/><name val="游ゴシック"/></font><font><b/><sz val="14"/><name val="游ゴシック"/></font><font><b/><sz val="11"/><name val="游ゴシック"/></font><font><sz val="9"/><color rgb="FF555555"/><name val="游ゴシック"/></font></fonts>' +
    '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${bd}</borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="10"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    xf(1, 0, 0, al('left')) + xf(2, 2, 1, al('center', true)) + xf(0, 0, 1, al('center')) + xf(0, 0, 1, al('left')) + xf(0, 0, 1, al('center')) +
    xf(0, 3, 1, al('center')) + xf(0, 3, 1, al('left')) + xf(0, 3, 1, al('center')) + xf(3, 0, 0, al('left')) + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  return zipStore([
    f('[Content_Types].xml', H + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    f('_rels/.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    f('xl/workbook.xml', H + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xe(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    f('xl/_rels/workbook.xml.rels', H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    f('xl/styles.xml', styles), f('xl/worksheets/sheet1.xml', sheet)]);
}
// 総合成績 o(overallOf の結果)→ 行の配列。opt: range('all'|'12') / abbr('full'|'abbr') / scores('yes'|'no': 成績点の列を付ける=運営控え)。印刷ページの overallSheet と同じ並び・同じ文字列
function overallRows(o, ev, opt) {
  const ab = opt.abbr === 'abbr', sc = opt.scores === 'yes', D = o.dances, P = o.provisional;
  const rows = [[{ v: ev.competition || '', s: 'title' }], [{ v: [ev.category, ev.section].filter(Boolean).join(' '), s: 'note' }], [{ v: '最終結果' + (sc ? '(運営控え)' : ''), s: 'title' }]];
  if (P) rows.push([{ v: '⚠ 未提出のまま終了したラウンドがあり、運営の確認が済んでいません。この結果は暫定です(確認するまで掲示しないでください)。', s: 'note' }]);
  rows.push([]);
  rows.push(['順位', '背番号', '登録番号', '級', '氏名', 'パートナー'].concat(D.map((d) => d.key), ['合計', '総合成績'], sc ? D.map((d) => d.key + ' 成績点') : []).map((v) => ({ v, s: 'head' })));
  const list = opt.range === '12' ? o.rows.filter((q) => q.place <= 12) : o.rows;
  for (const q of list) {
    const tie = o.rows.filter((x) => x.place === q.place).length > 1, T = tie ? 'T' : '';
    rows.push([{ v: q.place, s: 'n' + T }, { v: q.no, s: 'n' + T }, { v: q.reg || '', s: 'c' + T }, { v: q.cls || '', s: 'c' + T }, { v: q.male || '', s: 'l' + T }, { v: q.female || '', s: 'l' + T }]
      .concat(q.cells.map((c) => ({ v: ab ? c.abbr : c.full, s: 'c' + T })), [{ v: q.total, s: 'n' + T }, { v: q.label, s: 'c' + T }],
        sc ? q.cells.map((c) => ({ v: c.score != null ? c.score : '', s: 'n' + T })) : []));
  }
  rows.push([]);
  rows.push([{ v: '種目: ' + D.map((d) => d.key + '=' + d.name).join(' ／ '), s: 'note' }]);
  rows.push([{ v: `各種目は、決勝に進んだ組はその順位(同点は占有順位の平均)、落ちた組は「(進んだ組数+参加組数+1)÷2」の成績点。合計の小さい順に順位をつけ、同点は同順位(次は人数分飛ばす・背番号順)。親で落ちた組は全種目に同じ値。総合成績の欄は、1〜${o.finalSize}位=第N位、それ以降は順位の帯のラウンド名。欠場の組は出場していないので参加組数に数えず、全種目で第1次予選落ちより下の順位(欠場の組が占める順位の平均)にしています。黄色の行は同点。`, s: 'note' }]);
  return rows;
}
const CAT_ABBR = [[/プロフェッショナル|プロ/g, 'Pro'], [/アマチュア|アマ/g, 'Ama'], [/シニア|senior|sinior/gi, 'Sr'], [/ジュニア|junior/gi, 'Jr']];
function overallXlsxName(ev, opt) { // 印刷ページと同じ: 日付_部門_区分_最終結果[_運営控え]
  const d8 = /(?<!\d)(20\d{6})(?!\d)/.exec(ev.competition || ''), t = new Date(), today = '' + t.getFullYear() + String(t.getMonth() + 1).padStart(2, '0') + String(t.getDate()).padStart(2, '0');
  let cat = ev.category || ''; for (const [re, a] of CAT_ABBR) cat = cat.replace(re, a);
  return [d8 ? d8[1] : today, cat, ev.section, '最終結果', opt.scores === 'yes' ? '運営控え' : ''].filter(Boolean).join('_').replace(/[\\\/:*?"<>|\s]+/g, '') + '.xlsx';
}

const ADMIN = {
  'GET /api/admin/status': (b, u) => status(u && u.searchParams.get('sec')),

  'POST /api/admin/parse': (b) => { // ファイルを読み取ってプレビューを返す(保存はしない)
    if (!b.name || !b.data) throw new HttpError(400, 'ファイルが指定されていません');
    try { return IMP.parseFile(b.name, Buffer.from(b.data, 'base64')); }
    catch (e) { throw new HttpError(400, /[ぁ-ん]/.test(e.message) ? e.message : '読み取りに失敗しました: ' + e.message); }
  },

  'POST /api/admin/section/add': () => { // セクションを追加(空。出場者のExcelを取り込むと、見本のCategory/Sectionから名前が付く)
    const st = readState(), sec = newSection(st); writeState(st); logLine({ kind: 'admin', action: 'section-add', sectionId: sec.id });
    return status(sec.id);
  },

  'POST /api/admin/section/remove': (b) => { // まだ何も始まっていないセクションだけ削除できる
    const { st, sec } = ctx(b);
    if (!summary(sec).canRemove) throw new HttpError(409, 'ラウンドの記録があるセクションは削除できません');
    st.sections = st.sections.filter((x) => x !== sec); writeState(st); logLine({ kind: 'admin', action: 'section-remove', sectionId: sec.id, name: sec.name });
    return status(st.sections[0] && st.sections[0].id);
  },

  'POST /api/admin/event': (b) => { // 大会(出場者一覧)の登録。対象セクションが無ければ作る
    const p = b.parsed || {}, n = IMP.normalizeEntries(p.entries || []);
    if (n.errors.length) throw new HttpError(400, n.errors.join(' / '));
    const c = ctx(b, { create: true }), st = c.st; let sec = c.sec;
    if (sec && (sec.branchFrom || sec.branchOut)) throw new HttpError(409, '種目別に分岐した競技会(親・子)には、出場者を取り込めません');
    if (sec) {
      const active = !!sec.round || sec.rounds.length > 0 || Object.keys(subs).some((k) => subIdsOf(sec).has(k.split('|')[1]));
      if (active && !b.force) throw new HttpError(409, 'event-exists', { rounds: sec.rounds.length, hasRound: !!sec.round, submissions: Object.keys(subs).filter((k) => subIdsOf(sec).has(k.split('|')[1])).length });
      var dir = active ? archiveSection(sec) : null;
    } else sec = newSection(st);
    const m = p.meta || {};
    sec.event = { id: 'e' + Date.now().toString(36) + sec.id, competition: str(m.competition), category: str(m.category), section: str(m.section), dances: IMP.defaultDances(m.section), source: str(p.source), importedAt: new Date().toISOString() };
    sec.name = secNameOf(sec.event) || sec.name; sec.entries = n.entries; sec.round = null; sec.rounds = []; sec.heatTables = {}; sec.withdrawals = [];
    writeState(st); logLine({ kind: 'admin', action: 'event', sectionId: sec.id, count: n.entries.length, archived: dir || null });
    return status(sec.id);
  },

  'POST /api/admin/entry/absent': (b) => { // 欠場(Cancel)の印を付ける/外す。第1次予選のヒート表を確定する前だけ(確定後は確定を解除してから)
    const { st, sec, v } = ctx(b), no = Number(b.no), e = v.entries.find((x) => x.no === no);
    if (!e) throw new HttpError(404, 'その背番号の出場者がいません');
    if (sec.branchOut || sec.branchFrom) throw new HttpError(409, '種目別に分岐した競技会では、欠場を変更できません');
    if (v.round || v.rounds.length) throw new HttpError(409, 'ラウンドを始めたあとは、欠場を変更できません(組数が変わってしまうため)');
    const ft = heatTableOf(v, 'first');
    if (ft && ft.confirmed) throw new HttpError(409, '第1次予選のヒート表が確定しています。ヒート表の「案に戻して直す」で確定を解除してから、欠場を変更してください');
    if (b.absent === false) delete e.absent; else e.absent = true;
    writeState(st); logLine({ kind: 'admin', action: 'entry-absent', sectionId: sec.id, no, absent: !!e.absent });
    return status(sec.id);
  },

  'POST /api/admin/judges': (b) => { // 審査員の名簿(全体で共通)
    const st = readState();
    if (st.sections.some((s) => s.round)) throw new HttpError(409, '進行中のラウンドがある間は審査員の名簿を変更できません');
    const js = (Array.isArray(b.judges) ? b.judges : []).map(str).filter(Boolean);
    if (!js.length) throw new HttpError(400, '審査員を1人以上入力してください');
    if (js.length > 15) throw new HttpError(400, '審査員は15人までです');
    if (uniq(js).length !== js.length) throw new HttpError(400, '同じ名前の審査員がいます');
    if (js.some((j) => j.length > 10 || j.includes('|'))) throw new HttpError(400, '審査員名は10文字以内で、「|」は使えません');
    const old = st.judges;
    st.sections.forEach((s) => { s.panel = js.filter((j) => s.panel.includes(j) || !old.includes(j)); }); // 新しい名前はどのセクションにも割り当てる。消えた名前は外れる
    st.judges = js; writeState(st); logLine({ kind: 'admin', action: 'judges', judges: js });
    return status(b.sectionId);
  },

  'POST /api/admin/panel': (b) => { // セクションに出る審査員の割り当て。進行中のラウンドには影響しない(開始時の審査員で固定)
    const { st, sec } = ctx(b);
    const js = uniq((Array.isArray(b.judges) ? b.judges : []).map(str)), bad = js.filter((j) => !st.judges.includes(j));
    if (bad.length) throw new HttpError(400, '名簿にない審査員です: ' + bad.join(', '));
    sec.panel = st.judges.filter((j) => js.includes(j)); writeState(st);
    logLine({ kind: 'admin', action: 'panel', sectionId: sec.id, judges: sec.panel });
    return status(sec.id);
  },

  'POST /api/admin/round/start': (b) => {
    const { st, sec, v } = ctx(b);
    if (!v.event || !v.entries.length) throw new HttpError(400, '先に出場者を登録してください');
    if (sec.branchOut) throw new HttpError(409, 'このセクションは種目別に分岐済みです。各種目のタブでラウンドを開始してください');
    if (v.round) throw new HttpError(409, '進行中のラウンドがあります。先に終了してください');
    const name = normRoundName(b.name); if (!name) throw new HttpError(400, 'ラウンド名を入力してください');
    if (b.type !== 'check' && b.type !== 'rank') throw new HttpError(400, '方式が不正です');
    const dances = uniq((Array.isArray(b.dances) ? b.dances : []).map(str).filter(Boolean));
    if (!dances.length) throw new HttpError(400, '種目を1つ以上入力してください');
    if (dances.some((d) => d.includes('|'))) throw new HttpError(400, '種目名に「|」は使えません');
    if (sec.branchFrom && (dances.length !== 1 || dances[0] !== sec.branchFrom.dance)) throw new HttpError(400, `この競技会は ${sec.branchFrom.dance} だけです(種目を変えられません)`);
    const known = new Set(v.entries.map((e) => e.no));
    const couples = uniq((Array.isArray(b.couples) ? b.couples : []).map(Number)).sort((x, y) => x - y);
    const unk = couples.filter((n) => !known.has(n));
    if (unk.length) throw new HttpError(400, `登録されていない背番号があります: ${unk.join(', ')}`);
    const gone = v.entries.filter((e) => e.absent && couples.includes(e.no)).map((e) => e.no);
    if (gone.length) throw new HttpError(400, `欠場の組は参加組に入れられません: ${gone.join('、')}番`);
    const pm = lastMainRound(v), wdg = (pm ? wdAfter(sec, pm.id) : firstWdOf(v)).filter((n) => couples.includes(n));
    if (wdg.length) throw new HttpError(400, `棄権した組は参加組に入れられません: ${wdg.join('、')}番(棄権を取り消すか、参加組から外してください)`);
    const ask = wdAskOf(v).filter((a) => couples.includes(a.no));
    if (ask.length) throw new HttpError(409, `他の種目で棄権した組があります: ${ask.map((a) => a.no).join('、')}番。画面の確認(「出場する」か「この種目も棄権にする」)を済ませてから開始してください`);
    if (couples.length < 2) throw new HttpError(400, '参加組は2組以上必要です');
    const roundNo = v.rounds.filter((q) => !q.tiebreak).length + 1; // 何番目のラウンドか(同点決勝は数えない)
    const early = v.entries.filter((e) => e.seed > roundNo && couples.includes(e.no)).map((e) => e.no);
    if (early.length) throw new HttpError(400, `シードの組は、指定のラウンドから参加します。このラウンド(${roundNo}番目)には入れられません: ${early.map((n) => n + '番(' + v.entries.find((e) => e.no === n).seed + '番目から)').join('、')}`);
    const judges = v.judges.slice();
    if (!judges.length) throw new HttpError(400, 'このセクションに審査員が割り当てられていません(「審査員」タブで割り当ててください)');
    const round = { id: `${v.event.id}-r${v.rounds.length + 1}`, name, type: b.type, dances, couples, judges, startedAt: new Date().toISOString() };
    if (b.type === 'check') {
      const req = Number(b.required);
      if (!Number.isInteger(req) || req < 1) throw new HttpError(400, '通過予定組数は1以上の整数にしてください');
      // 通過予定組数が参加組数以上(全員通過): 実際にあり得る(初めから、または欠場の影響)。確認(allPassOk)が済んだら、参加組数=通過予定組数として進める
      if (req >= couples.length && !b.allPassOk) throw new HttpError(409, 'allpass', { couples: couples.length, required: req });
      let rawHeats = b.heats; // 指定が無ければ、確定済みのヒート表(対象の組が同じとき)を使う
      if (!Array.isArray(rawHeats) || !rawHeats.length) { const t = heatTableOf(v, heatKeyNow(v)); if (t && !t.waiting && t.kind === 'heat' && t.confirmed && sigOf(t.couples) === sigOf(couples)) rawHeats = t.heats; }
      const heats = (Array.isArray(rawHeats) ? rawHeats : []).map((h) => (Array.isArray(h) ? h : []).map(Number).sort((x, y) => x - y));
      const flat = [].concat(...heats);
      if (!heats.length || heats.some((h) => !h.length) || flat.length !== couples.length || uniq(flat).length !== flat.length || flat.some((x) => !couples.includes(x)))
        throw new HttpError(400, '全ての参加組を、ちょうど1つのヒートに割り当ててください');
      round.required = Math.min(req, couples.length); round.heats = heats;
    }
    // 別のセクションで進行中のラウンドに同じ審査員がいれば、確認を求める(止めはしない)
    const overlaps = st.sections.filter((o) => o !== sec && o.round).map((o) => ({ sectionId: o.id, sectionName: o.name, roundName: o.round.name, judges: roundJudges(o, o.round).filter((j) => judges.includes(j)) })).filter((x) => x.judges.length);
    if (overlaps.length && !b.force) throw new HttpError(409, 'overlap', { overlaps });
    if (round.type === 'check') { // 実際に使ったヒートを、そのラウンドのヒート表として残す(掲示した内容と開始したヒートの記録を一致させる)
      const key = heatKeyNow(v), t = heatTableOf(v, key);
      if (t && !t.waiting && sigOf(t.couples) === sigOf(round.couples)) { sec.heatTables = sec.heatTables || {}; sec.heatTables[key] = { kind: 'heat', heats: round.heats, confirmed: true, sig: sigOf(round.couples), at: new Date().toISOString() }; }
    }
    v.round = round; writeState(st); logLine({ kind: 'admin', action: 'round-start', sectionId: sec.id, round, overlaps: overlaps.length ? overlaps : undefined });
    return status(sec.id);
  },

  'POST /api/admin/round/close': (b) => {
    const { st, sec, v } = ctx(b), r = v.round;
    if (!r) throw new HttpError(400, '進行中のラウンドがありません');
    const rj = roundJudges(sec, r), missing = [];
    for (const j of rj) for (const d of r.dances) if (!subs[key({ judge: j, roundId: r.id, dance: d })]) missing.push({ judge: j, dance: d });
    if (missing.length && !b.force) throw new HttpError(409, 'incomplete', { missing });
    const expected = rj.length * r.dances.length;
    v.rounds.push(Object.assign({}, r, { judges: rj.slice(), closedAt: new Date().toISOString(), submitted: expected - missing.length, expected, forced: missing.length ? true : undefined, missing: missing.length ? missing : undefined }));
    v.round = null; writeState(st); logLine({ kind: 'admin', action: 'round-close', sectionId: sec.id, roundId: r.id, missing });
    return status(sec.id);
  },

  'POST /api/admin/round/confirm': (b) => { // 未提出のまま終了した結果を「確認済み」にする(confirmed:false で取り消し)
    const { st, sec, v } = ctx(b), r = v.rounds.find((q) => q.id === b.roundId && !q.tiebreak);
    if (!r) throw new HttpError(400, '対象のラウンドが見つかりません');
    lockedParent(sec, '「確認済み」の変更');
    const x = resultOf(v, r);
    if (!x || !x.missing || !x.missing.length) throw new HttpError(400, 'このラウンドは未提出がないため、確認は不要です');
    if (b.confirmed === false) { delete r.confirmed; logLine({ kind: 'admin', action: 'round-unconfirm', sectionId: sec.id, roundId: r.id }); }
    else { r.confirmed = { at: new Date().toISOString(), sig: missSig(x.missing) }; logLine({ kind: 'admin', action: 'round-confirm', sectionId: sec.id, roundId: r.id, missing: x.missing, evenDances: x.evenDances || [] }); }
    writeState(st);
    return status(sec.id);
  },

  'POST /api/admin/round/reopen': (b) => { // 直前に終了したラウンドを進行中に戻す(後続のラウンドがまだ無いときだけ)。提出は残る。修正・代理入力のあと、もう一度終了する
    const { st, sec, v } = ctx(b);
    if (v.round) throw new HttpError(409, '進行中のラウンドがあります。先に終了してください');
    const r = v.rounds[v.rounds.length - 1];
    if (!r) throw new HttpError(400, '終了したラウンドがありません');
    if (b.roundId !== r.id) throw new HttpError(409, '再開できるのは直前に終了したラウンドだけです(後のラウンドへの影響を避けるため)');
    if (sec.branchOut) { // 種目別に分岐済みの親: 子が全て未開始なら、子を削除して再開できる。1つでも開始済みなら再開できない
      const kids = sec.branchOut.children.map((id) => st.sections.find((x) => x.id === id)).filter(Boolean), started = kids.filter(kidStarted);
      if (started.length) { const k = started[0], m = summary(k); throw new HttpError(409, `${k.name}(${m.roundName}・${m.state === 'active' ? '進行中' : '終了'})がすでに始まっているため、親は再開できません`, { branch: 'started', child: k.id }); }
      if (!b.deleteChildren) throw new HttpError(409, 'branch-children', { branch: 'children', children: kids.map((k) => k.name) });
      st.sections = st.sections.filter((x) => !kids.includes(x)); delete sec.branchOut;
      logLine({ kind: 'admin', action: 'branch-undo', sectionId: sec.id, removed: kids.map((k) => k.id) });
    }
    const prev = { forced: !!r.forced, missing: r.missing || [], confirmed: r.confirmed || null, decision: r.decision || null };
    v.rounds.pop();
    sec.withdrawals = (sec.withdrawals || []).filter((w) => w.afterRoundId !== r.id); // 再開すると結果が変わりうるので、このラウンドの後の棄権は取り消す
    const back = Object.assign({}, r);
    for (const k of ['closedAt', 'submitted', 'expected', 'forced', 'missing', 'confirmed', 'decision']) delete back[k]; // judges(開始時の審査員)は残す
    v.round = back; writeState(st);
    logLine({ kind: 'admin', action: 'round-reopen', sectionId: sec.id, roundId: r.id, previous: prev });
    return status(sec.id);
  },

  'POST /api/admin/branch/flag': (b) => { // 「このラウンドの次から種目別に分ける」の設定
    const { st, sec, v } = ctx(b), p = branchBase(v);
    if (!p.ok) throw new HttpError(409, p.reason);
    if (p.zero) throw new HttpError(409, 'ラウンドがまだ無いため、この設定は不要です(そのまま分岐できます)');
    if (b.roundId !== p.r.id) throw new HttpError(409, '設定できるのは、最後のラウンドだけです');
    if (b.on === false) delete p.r.branchNext; else p.r.branchNext = true;
    writeState(st); logLine({ kind: 'admin', action: 'branch-flag', sectionId: sec.id, roundId: p.r.id, on: b.on !== false });
    return status(sec.id);
  },

  'POST /api/admin/branch': (b) => { // 種目別に分岐: 通過者と審査員の割り当てをコピーした子セクションを、種目ごとに作る
    const { st, sec, v } = ctx(b), p = branchBase(v);
    if (!p.ok) throw new HttpError(409, p.reason);
    if (!p.zero && !p.r.branchNext) throw new HttpError(409, '先に「このラウンドの次から種目別に分ける」を設定してください');
    const dances = uniq((Array.isArray(b.dances) ? b.dances : []).map(str).filter(Boolean));
    if (!dances.length) throw new HttpError(400, '分ける種目を1つ以上選んでください');
    if (dances.some((d) => d.includes('|'))) throw new HttpError(400, '種目名に「|」は使えません');
    const abs = dances.map(abbrOf); if (uniq(abs).length !== abs.length) throw new HttpError(400, '頭文字が同じ種目があります: ' + dances.join('、'));
    const k = Number(b.heats == null ? 2 : b.heats);
    if (!Number.isInteger(k) || k < 1 || k > 20 || k > p.couples.length) throw new HttpError(400, `ヒート数は1〜${Math.min(20, p.couples.length)}の整数にしてください`);
    const firstRound = normRoundName(b.roundName) || (p.zero ? '第1次予選' : '準々決勝');
    if (firstRound.length > 20 || firstRound.includes('|')) throw new HttpError(400, '最初のラウンド名は20文字以内で、「|」は使えません');
    const at = new Date().toISOString(), ents = v.entries.filter((e) => p.copy.includes(e.no)).map((e) => Object.assign({ no: e.no, reg: e.reg, cls: e.cls, male: e.male, female: e.female }, p.zero && e.seed >= 2 ? { seed: e.seed } : {}));
    const ids = [];
    dances.forEach((d, i) => {
      const kid = newSection(st), ab = abs[i];
      kid.name = `${sec.name} ${ab}`; kid.panel = sec.panel.slice(); kid.heatLimit = sec.heatLimit || 12;
      kid.event = { id: 'e' + Date.now().toString(36) + kid.id, competition: v.event.competition, category: v.event.category, section: v.event.section, dances: [d], source: p.zero ? `${sec.name}より分岐(最初のラウンドの前から)` : `${sec.name} ${p.r.name}より分岐`, importedAt: at };
      kid.entries = ents.map((e) => Object.assign({}, e));
      const c0 = p.r ? p.couples.filter((n) => !wdAfter(sec, p.r.id).includes(n)) : p.couples; // 分岐ラウンドの後に棄権した組は、最初のラウンドの組から外す
      kid.heatTables = { first: { kind: 'heat', heats: splitHeats(c0, Math.min(k, c0.length)), confirmed: false, sig: sigOf(c0), at } };
      kid.branchFrom = { sectionId: sec.id, roundId: p.r ? p.r.id : null, roundName: p.r ? p.r.name : null, dance: d, abbr: ab, firstRound, at };
      ids.push(kid.id);
    });
    sec.branchOut = { roundId: p.r ? p.r.id : null, roundName: p.r ? p.r.name : null, at, firstRound, heats: k, children: ids };
    writeState(st); logLine({ kind: 'admin', action: 'branch', sectionId: sec.id, roundId: p.r ? p.r.id : null, zero: !!p.zero, dances, children: ids, couples: p.couples.length, heats: k });
    return status(sec.id);
  },

  'POST /api/admin/branch/undo': (b) => { // 親のラウンドが0個で分岐した場合の取り消し(子がすべて未開始のときだけ)。子を削除して分岐前に戻す
    const { st, sec } = ctx(b);
    if (!sec.branchOut) throw new HttpError(409, 'このセクションは分岐していません');
    if (sec.branchOut.roundId) throw new HttpError(409, '親にラウンドがある分岐は、「親を再開」から子を削除して戻してください');
    const kids = sec.branchOut.children.map((id) => st.sections.find((x) => x.id === id)).filter(Boolean), started = kids.filter(kidStarted);
    if (started.length) { const k = started[0], m = summary(k); throw new HttpError(409, `${k.name}(${m.roundName}・${m.state === 'active' ? '進行中' : '終了'})がすでに始まっているため、分岐を取り消せません`, { branch: 'started', child: k.id }); }
    st.sections = st.sections.filter((x) => !kids.includes(x)); delete sec.branchOut;
    writeState(st); logLine({ kind: 'admin', action: 'branch-undo', sectionId: sec.id, zero: true, removed: kids.map((k) => k.id) });
    return status(sec.id);
  },

  'POST /api/admin/branch/export': (b) => { // 残存者(最後のラウンドの通過者)を、出場者取り込みと同じ列のExcelにする
    const { sec, v } = ctx(b), p = branchBase(v, true);
    if (!p.ok) throw new HttpError(409, p.reason);
    const e = v.event, ents = v.entries.filter((x) => p.copy.includes(x.no) && !(p.r && wdAfter(sec, p.r.id).includes(x.no))); // 棄権した組は残存者に入れない
    const name = `残存者_${sec.name}_${p.r ? p.r.name : '全組'}`.replace(/[\\\/:*?"<>|\s]+/g, '') + '.xlsx';
    return { name, count: ents.length, data: entriesXlsx({ competition: e.competition, category: e.category, section: e.section }, ents).toString('base64') };
  },

  'POST /api/admin/overall/export': (b) => { // 最終結果(総合成績)をExcelにする。範囲・種目の欄の書き方は画面と同じ選択
    const { st, sec } = ctx(b);
    if (!sec.branchOut) throw new HttpError(409, '種目別に分岐した競技会の親でだけ出力できます');
    const o = overallOf(st, sec);
    if (o.status === 'error') throw new HttpError(409, '集計できませんでした: ' + o.error);
    if (o.status !== 'done') throw new HttpError(409, 'まだ集計できません(' + o.waiting.join(' / ') + ')');
    const opt = { range: b.range === '12' ? '12' : 'all', abbr: b.abbr === 'abbr' ? 'abbr' : 'full', scores: b.scores === 'yes' ? 'yes' : 'no' };
    const ev = sec.event || {}, rows = overallRows(o, ev, opt), hr = rows.findIndex((r) => r[0] && r[0].v === '順位') + 1, sc = opt.scores === 'yes';
    const widths = [7, 8, 12, 5, 18, 18].concat(o.dances.map(() => 12), [8, 12], sc ? o.dances.map(() => 10) : []);
    const buf = sheetXlsx('最終結果', rows, { widths, freeze: { row: hr, col: 5 } });
    logLine({ kind: 'admin', action: 'overall-export', sectionId: sec.id, range: opt.range, abbr: opt.abbr, scores: opt.scores, provisional: !!o.provisional });
    return { name: overallXlsxName(ev, opt), count: o.rows.filter((q) => !q.absent).length, provisional: !!o.provisional, data: buf.toString('base64') };
  },

  'POST /api/admin/round/cancel': (b) => { // 開始を取り消す(提出が1件もないときだけ)
    const { st, sec, v } = ctx(b), r = v.round;
    if (!r) throw new HttpError(400, '進行中のラウンドがありません');
    if (roundSubCount(r.id)) throw new HttpError(409, '提出済みのデータがあるため取り消せません。「ラウンドを終了」を使ってください');
    v.round = null; writeState(st); logLine({ kind: 'admin', action: 'round-cancel', sectionId: sec.id, roundId: r.id });
    return status(sec.id);
  },

  'POST /api/admin/decision': (b) => { // 境目の同点の扱いを決める: 全員通過 / 同点決勝 / 全員通過の取り消し
    const { st, sec, v } = ctx(b);
    const node = v.rounds.find((r) => r.id === b.nodeId);
    if (!node) throw new HttpError(404, '対象のラウンドが見つかりません');
    lockedParent(sec, '同点の扱いの変更');
    if (b.mode === 'clear') {
      if (v.round) throw new HttpError(409, '進行中のラウンドがあるため取り消せません');
      if (!node.decision) throw new HttpError(409, '取り消す内容がありません');
      delete node.decision; writeState(st); logLine({ kind: 'admin', action: 'decision-clear', sectionId: sec.id, nodeId: node.id });
      return status(sec.id);
    }
    const root = v.rounds.find((r) => r.id === b.roundId) || node, res = resolveChain(v, root);
    if (res.status !== 'needDecision' || res.nodeId !== node.id) throw new HttpError(409, '状態が変わりました。画面を更新してやり直してください');
    if (b.mode === 'all') {
      node.decision = { mode: 'all', at: new Date().toISOString() };
    } else if (b.mode === 'tiebreak') {
      if (v.round) throw new HttpError(409, '進行中のラウンドがあります。先に終了してください');
      node.decision = { mode: 'tiebreak', at: new Date().toISOString() };
      v.round = { id: `${v.event.id}-r${v.rounds.length + 1}`, name: `同点決勝(${node.name})`, type: 'rank', dances: node.dances.slice(), couples: res.tied.slice(), judges: roundJudges(sec, node).slice(), startedAt: new Date().toISOString(), tiebreak: { parent: node.id, slots: res.slots } };
    } else throw new HttpError(400, '選択が不正です');
    writeState(st); logLine({ kind: 'admin', action: 'decision', sectionId: sec.id, nodeId: node.id, mode: b.mode, tied: res.tied, slots: res.slots });
    return status(sec.id);
  },

  'POST /api/admin/backup/config': async (b) => { // バックアップ先の設定(空欄で無効)。書き込めるか確認してから保存し、すぐ1回バックアップする
    const dir = str(b.dir).replace(/^["'“”]+|["'“”]+$/g, '').trim();
    if (dir) { try { await withTimeout(testWritable(dir), 15e3, '15秒たっても応答がありません'); } catch (e) { throw new HttpError(400, 'このフォルダには書き込めません: ' + (e.code || e.message) + '\n(NASの電源・無線LAN・フォルダの場所、書き込み権限を確認してください)'); } }
    config.backupDir = dir; fs.writeFileSync(CONFIG, JSON.stringify(config, null, 1));
    logLine({ kind: 'admin', action: 'backup-config', dir });
    if (dir) await doBackup();
    return status(b && b.sectionId);
  },

  'POST /api/admin/backup/now': async (b) => { // 今すぐバックアップ(履歴にも1つ残す)
    if (!config.backupDir) throw new HttpError(400, 'バックアップ先が設定されていません');
    markDirty(true); await doBackup(); return status(b && b.sectionId);
  },

  'POST /api/admin/heats/limit': (b) => { // 1ヒートの上限組数(超えると確定時に確認を出す)
    const { st, sec } = ctx(b), n = Number(b.limit);
    if (!Number.isInteger(n) || n < 1 || n > 40) throw new HttpError(400, '上限は1〜40の整数にしてください');
    sec.heatLimit = n; writeState(st); logLine({ kind: 'admin', action: 'heat-limit', sectionId: sec.id, limit: n });
    return status(sec.id);
  },

  'POST /api/admin/heats/set': (b) => { // ヒート表の保存(案) / 確定。confirmed:true で確定。上限を超えるヒートがあると、force なしでは 409 'overlimit'
    const { st, sec, v } = ctx(b);
    if (!v.event || !v.entries.length) throw new HttpError(400, '先に出場者を登録してください');
    lockedParent(sec, 'ヒート表の変更');
    const key = str(b.key) || 'first', t = heatTableOf(v, key);
    if (!t) throw new HttpError(400, '対象のヒート表がありません');
    if (t.waiting) throw new HttpError(409, '前のラウンドの結果(同点の扱いを含む)が確定するまで、ヒート表は作れません');
    if (t.used) throw new HttpError(409, 'このヒート表のラウンドはすでに開始されているため、変更できません');
    const kind = b.kind === 'final' ? 'final' : 'heat'; let heats;
    if (kind === 'final') heats = [t.couples.slice()];
    else if (Array.isArray(b.heats)) heats = parseHeats(b.heats, t.couples);
    else {
      const k = b.count == null ? t.defaultCount : Number(b.count);
      if (!Number.isInteger(k) || k < 1 || k > 20) throw new HttpError(400, 'ヒート数は1〜20の整数にしてください');
      heats = splitHeats(t.couples, Math.min(k, t.couples.length));
    }
    const confirmed = b.confirmed === true, limit = sec.heatLimit || 12;
    if (confirmed && kind === 'heat' && !b.force) {
      const over = heats.map((h, i) => (h.length > limit ? { heat: i + 1, n: h.length } : null)).filter(Boolean);
      if (over.length) throw new HttpError(409, 'overlimit', { over, limit, need: Math.ceil(t.couples.length / limit) });
    }
    sec.heatTables = sec.heatTables || {};
    sec.heatTables[key] = { kind, heats, confirmed, sig: sigOf(t.couples), at: new Date().toISOString() };
    writeState(st); logLine({ kind: 'admin', action: confirmed ? 'heat-confirm' : 'heat-draft', sectionId: sec.id, key, heatKind: kind, heats: heats.map((h) => h.length), forced: !!b.force });
    return status(sec.id);
  },

  'POST /api/admin/withdraw': (b) => { // 棄権(次のラウンドで棄権する組)の入力 / 取り消し。結果が出た予選(チェック法)で、次のラウンドが始まる前だけ
    const { st, sec, v } = ctx(b), no = Number(b.no);
    const r = v.rounds.find((q) => q.id === b.roundId && !q.tiebreak);
    if (!r) throw new HttpError(400, '対象のラウンドが見つかりません');
    if (r.type !== 'check') throw new HttpError(409, '決勝の棄権は、まだ入力できません');
    const info = wdInfoOf(v, r); if (!info.can) throw new HttpError(409, info.why);
    const adv = nums(resultOf(v, r).advance || []);
    sec.withdrawals = sec.withdrawals || [];
    const i = sec.withdrawals.findIndex((w) => w.afterRoundId === r.id && w.no === no);
    if (b.withdrawn === false) {
      if (i < 0) throw new HttpError(404, `${no}番の棄権は入力されていません`);
      sec.withdrawals.splice(i, 1);
    } else {
      if (!adv.includes(no)) throw new HttpError(400, `${no}番は${r.name}を通過していないため、棄権は入力できません(落選の扱いです)`);
      if (i < 0) sec.withdrawals.push({ no, afterRoundId: r.id, at: new Date().toISOString() });
    }
    if (sec.branchOut) kidsOf(st, sec).forEach((k) => resetFirstHeats(st, k)); // 親の分岐ラウンドの後の棄権: 各種目の最初のラウンドの組が変わるので、ヒート案を作り直す
    const oldT = !sec.branchOut && sec.heatTables && sec.heatTables[r.id]; // 組が変わるので、保存済みのヒート案は作り直す(確定中は上で拒否済み。「決勝」の指定だけ引き継ぐ)
    if (oldT) { if (oldT.kind === 'final') { const c = heatCtx(v, r.id); sec.heatTables[r.id] = { kind: 'final', heats: [c.couples.slice()], confirmed: false, sig: sigOf(c.couples), at: new Date().toISOString() }; } else delete sec.heatTables[r.id]; }
    writeState(st); logLine({ kind: 'admin', action: b.withdrawn === false ? 'withdraw-cancel' : 'withdraw', sectionId: sec.id, roundId: r.id, no });
    return status(sec.id);
  },

  'POST /api/admin/withdraw/ask': (b) => { // 種目をまたぐ棄権の確認。action: enter(この種目は出場する) / withdraw(この種目も棄権にする) / reset(「出場する」を取り消す) / cancel(最初のラウンド前の棄権を取り消す)
    const { st, sec, v } = ctx(b), no = Number(b.no), act = String(b.action || '');
    if (!sec.branchFrom) throw new HttpError(409, '種目別の競技会(各種目のタブ)で操作してください');
    sec.withdrawals = sec.withdrawals || []; sec.wdConfirm = sec.wdConfirm || [];
    const askNos = wdAskOf(v).map((a) => a.no), at = new Date().toISOString();
    const firstConfirmed = !!(sec.heatTables && sec.heatTables.first && sec.heatTables.first.confirmed && heatTableOf(v, 'first') && heatTableOf(v, 'first').confirmed);
    if (act === 'enter') {
      if (!askNos.includes(no)) throw new HttpError(400, `${no}番は、いま確認が必要な組ではありません`);
      sec.wdConfirm.push(no);
    } else if (act === 'reset') {
      const i = sec.wdConfirm.indexOf(no); if (i < 0) throw new HttpError(404, `${no}番の「出場する」は記録されていません`);
      if (v.round) throw new HttpError(409, 'ラウンドが進行中のため変更できません');
      sec.wdConfirm.splice(i, 1);
    } else if (act === 'withdraw') {
      if (!askNos.includes(no)) throw new HttpError(400, `${no}番は、いま確認が必要な組ではありません`);
      const last = lastMainRound(v);
      if (!last) {
        if (firstConfirmed) throw new HttpError(409, 'この種目のヒート表(最初のラウンド)が確定しています。確定を解除してから、棄権を入力してください');
        sec.withdrawals.push({ no, afterRoundId: null, at }); resetFirstHeats(st, sec);
      } else {
        const info = wdInfoOf(v, last); if (!info.can) throw new HttpError(409, info.why);
        if (!nums(resultOf(v, last).advance || []).includes(no)) throw new HttpError(400, `${no}番は${last.name}を通過していないため、棄権は入力できません(運営の判断で「出場する」にするか、出場者から外してください)`);
        sec.withdrawals.push({ no, afterRoundId: last.id, at });
        const oldT = sec.heatTables && sec.heatTables[last.id];
        if (oldT) { if (oldT.kind === 'final') { const c = heatCtx(v, last.id); sec.heatTables[last.id] = { kind: 'final', heats: [c.couples.slice()], confirmed: false, sig: sigOf(c.couples), at }; } else delete sec.heatTables[last.id]; }
      }
    } else if (act === 'cancel') {
      if (kidStarted(sec)) throw new HttpError(409, 'この種目はすでに始まっているため変更できません');
      const i = sec.withdrawals.findIndex((w) => w.afterRoundId === null && w.no === no); if (i < 0) throw new HttpError(404, `${no}番の棄権は入力されていません`);
      if (firstConfirmed) throw new HttpError(409, 'この種目のヒート表(最初のラウンド)が確定しています。確定を解除してから、取り消してください');
      sec.withdrawals.splice(i, 1); resetFirstHeats(st, sec);
    } else throw new HttpError(400, '操作が不正です');
    writeState(st); logLine({ kind: 'admin', action: 'withdraw-ask-' + act, sectionId: sec.id, no });
    return status(sec.id);
  },

  'POST /api/admin/revert': (b) => { // 差し戻し: 提出を無効にして、審査員が入力し直せるようにする(元データはログに残す)
    const { sec, v } = ctx(b), r = v.round;
    if (!r) throw new HttpError(400, '進行中のラウンドがありません');
    const k = key({ judge: b.judge, roundId: r.id, dance: b.dance });
    if (!subs[k]) throw new HttpError(404, 'その提出はありません');
    const old = subs[k]; delete subs[k]; save();
    logLine({ kind: 'revert', sectionId: sec.id, judge: b.judge, roundId: r.id, dance: b.dance, original: old });
    return status(sec.id);
  },

  'POST /api/admin/submission/edit': (b) => { // 提出内容の直接修正(未提出の欄なら運営による代理入力)。審査員の提出と同じ検証を通す。元データはログに残す
    const { sec, v: vw } = ctx(b), r = vw.round;
    if (!r) throw new HttpError(400, '進行中のラウンドがありません(終了したラウンドの提出は修正できません)');
    if (!roundJudges(sec, r).includes(b.judge) || !r.dances.includes(b.dance)) throw new HttpError(400, '審査員または種目が正しくありません');
    let v, rec;
    if (r.type === 'check') {
      const marks = Array.isArray(b.marks) ? b.marks.map(Number) : null;
      if (!marks) throw new HttpError(400, 'チェックした背番号が指定されていません');
      v = S.validateCheckSheet(marks, [].concat(...r.heats), r.required);
      rec = { type: 'check', marks: marks.slice().sort((x, y) => x - y) };
    } else {
      if (!b.ranks || typeof b.ranks !== 'object') throw new HttpError(400, '順位が指定されていません');
      const ranks = {}; for (const c of r.couples) ranks[c] = Number(b.ranks[c]);
      v = S.validateRankSheet(ranks, r.couples);
      rec = { type: 'rank', ranks };
    }
    if (!v.ok) throw new HttpError(400, v.errors.join(' / '));
    const k = key({ judge: b.judge, roundId: r.id, dance: b.dance }), old = subs[k] || null, now = new Date().toISOString();
    subs[k] = Object.assign({ roundId: r.id, judge: b.judge, dance: b.dance, ts: now }, rec, { receivedAt: old ? old.receivedAt : now, editedByAdmin: true, editedAt: now });
    try { save(); } catch (e) { if (old) subs[k] = old; else delete subs[k]; throw new HttpError(500, '保存できませんでした。もう一度お試しください'); }
    logLine({ kind: 'admin', action: 'submission-edit', sectionId: sec.id, judge: b.judge, roundId: r.id, dance: b.dance, original: old, edited: subs[k] });
    return status(sec.id);
  },
};

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/api/state') return send(res, 200, apiState(u));
  if (req.method === 'POST' && u.pathname === '/api/submit') return apiSubmit(req, res);
  if (u.pathname.startsWith('/api/admin/')) {
    if (!adminOk(req)) return send(res, 403, { error: ADMIN_PIN ? '運営PINが必要です' : '運営画面は中央PC本体のブラウザ(http://localhost:' + PORT + '/admin.html)から開いてください' });
    const fn = ADMIN[req.method + ' ' + u.pathname];
    if (!fn) return send(res, 404, { error: 'not found' });
    const body = req.method === 'POST' ? JSON.parse((await readBody(req, 8e6)) || '{}') : {};
    return send(res, 200, await fn(body, u));
  }
  const f = req.method === 'GET' && FILES[u.pathname];
  if (f) {
    if ((f === 'admin.html' || f === 'print.html') && !adminOk(req) && !ADMIN_PIN) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('運営画面は中央PC本体のブラウザ(http://localhost:' + PORT + '/admin.html)から開いてください'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)], 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(path.join(DIR, f)));
  }
  res.writeHead(404); res.end('not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return send(res, e.status, Object.assign({ error: e.message }, e.extra));
    if (e instanceof SyntaxError) return send(res, 400, { error: 'bad-json' });
    send(res, 500, { error: String(e.message || e) });
  });
});

// ===== 起動まわり: 二重起動の防止・運営画面の自動オープン =====
const ADMIN_URL = `http://localhost:${PORT}/admin.html`;
const NO_OPEN = process.argv.includes('--no-open') || /^(1|true|yes)$/i.test(process.env.NO_OPEN || '');
const shouldOpen = !NO_OPEN && !!process.stdout.isTTY; // 窓から起動されたときだけ自動で開く(試験など出力をつないだ起動では開かない)
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, (e) => { if (e) console.log(`  ※ ブラウザを自動で開けませんでした。次のアドレスを手で開いてください: ${url}`); });
}
let gaveUp = false;
function giveUp(lines) { // 画面に理由を出して、この(2つ目の)プロセスだけを終了する。先に動いているサーバーには触れない
  if (gaveUp) return; gaveUp = true; clearInterval(bkTimer);
  console.log('');
  console.log('==================================================');
  lines.forEach((x) => console.log('  ' + x));
  console.log('==================================================');
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 150); // 出力が出きってから終了
}
server.on('error', (e) => {
  if (!e || e.code !== 'EADDRINUSE') {
    return giveUp(['サーバーを起動できませんでした。', `原因: ${e && (e.code || e.message)}`, 'この窓を閉じて、もう一度起動してください。']);
  }
  clearInterval(bkTimer); // ポート使用中が分かった時点で、バックアップ処理が動き出さないようにする
  // すでに同じ採点システムが動いているか確かめる(別のソフトがポートを使っている場合と、案内を分ける)
  const rq = http.get({ host: '127.0.0.1', port: PORT, path: '/api/state', timeout: 1500 }, (r) => {
    let body = ''; r.setEncoding('utf8');
    r.on('data', (c) => { if (body.length < 1e6) body += c; });
    r.on('end', () => {
      let ours = false;
      try { const j = JSON.parse(body); ours = r.statusCode === 200 && Array.isArray(j.judges) && Array.isArray(j.open); } catch (x) { /* 採点システムではない */ }
      ours ? dupWarn() : otherWarn();
    });
  });
  rq.on('timeout', () => { rq.destroy(); otherWarn(); });
  rq.on('error', otherWarn);
});
const dupWarn = () => giveUp(['【二重起動】採点システムはすでに起動しています。', '2つ目の起動は取り消しました。この窓は閉じてかまいません。', `運営画面: ${ADMIN_URL}`, '※ 先に開いている窓(サーバー本体)は、閉じずにそのまま使ってください。']);
const otherWarn = () => giveUp([`ポート ${PORT} は、ほかのソフトがすでに使っています。`, '採点システムが起動しているかどうかは確認できませんでした。', `運営画面が開けるか確認してください: ${ADMIN_URL}`, '開けない場合は、ほかのソフトを終了してから、もう一度起動してください。']);

server.listen(PORT, '0.0.0.0', () => {
  console.log('サーバー起動。');
  console.log(`  運営画面(中央PCで開く): http://localhost:${PORT}/admin.html`);
  console.log('  審査員端末のブラウザで次のどれかを開いてください:');
  lanUrls().forEach((x) => console.log('  ' + x));
  console.log(config.backupDir ? `  バックアップ先: ${config.backupDir}` : '  バックアップ先: 未設定(運営画面の「バックアップ」タブで指定してください)');
  if (shouldOpen) { console.log('  運営画面をブラウザで開きます…(この窓を閉じるとサーバーが止まります)'); openBrowser(ADMIN_URL); }
});
