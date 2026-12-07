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
 * import-entries.js — 出場者一覧(Excel .xlsx / CSV)の読み取り。外部パッケージ不要(Node.js標準のzlibのみ)。
 *   parseFile(ファイル名, Buffer) → { source, sheet, meta, entries, errors, warnings }
 *   normalizeEntries(一覧)        → { entries, errors, warnings }   (サーバー側の再検証にも使う)
 * 想定レイアウト(見本: Entty_Test20261031.xlsx)
 *   上部: <Competition>/<Category>/<Section> の行(キー行、右隣に値)
 *   見出し行: Entry No. | Registration No. | Class(級・任意) | Name Male | Name Female  (日本語見出し・Heat列は任意)
 *   数式セルは「保存された計算結果」を読む(Excelで保存済みなら問題なし)
 */
const zlib = require('zlib');

// ---------- zip / xlsx ----------
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Excelファイル(.xlsx)として読み取れません');
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Excelファイルが壊れています');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    files[buf.toString('utf8', p + 46, p + 46 + nl)] = { method, csize, lho };
    p += 46 + nl + el + cl;
  }
  return {
    has: (name) => !!files[name],
    read(name) {
      const f = files[name]; if (!f) return null;
      const nl = buf.readUInt16LE(f.lho + 26), el = buf.readUInt16LE(f.lho + 28), s = f.lho + 30 + nl + el;
      const data = buf.subarray(s, s + f.csize);
      if (f.method === 0) return data;
      if (f.method === 8) return zlib.inflateRawSync(data);
      throw new Error('未対応のExcel形式です');
    },
  };
}
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
const attrs = (s) => { const o = {}; s.replace(/([\w:]+)="([^"]*)"/g, (m, k, v) => { o[k] = unesc(v); return m; }); return o; };
function textOf(xml) { // <t>を連結(ふりがな<rPh>は除く)
  let out = ''; xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<t\b[^>]*>([\s\S]*?)<\/t>/g, (m, t) => { out += unesc(t); return m; });
  return out;
}
function colRow(ref) { const m = /^([A-Z]+)(\d+)$/.exec(ref); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return [c - 1, +m[2] - 1]; }

function readSheet(xml, sst, warnings) {
  const rows = [];
  xml.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (m, a, inner) => {
    const at = attrs(a); if (!at.r || !/^[A-Z]+\d+$/.test(at.r)) return m;
    const [c, r] = colRow(at.r);
    let v = null;
    if (inner) {
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      if (at.t === 's' && vm) v = sst[+vm[1]];
      else if (at.t === 'inlineStr') v = textOf(inner);
      else if (at.t === 'str' && vm) v = unesc(vm[1]);
      else if (at.t === 'b' && vm) v = vm[1] === '1';
      else if (at.t !== 'e' && vm && vm[1] !== '') { const x = Number(vm[1]); v = Number.isNaN(x) ? unesc(vm[1]) : x; }
      if (v === null && /<f\b/.test(inner) && at.t !== 'e') warnings.push(`${at.r} 番のセルは数式で、計算結果が保存されていません(Excelで開いて上書き保存してください)`);
    }
    (rows[r] = rows[r] || [])[c] = v;
    return m;
  });
  return Array.from(rows, (r) => (r ? Array.from(r, (x) => (x === undefined ? null : x)) : []));
}
function readWorkbook(buf) {
  const z = unzip(buf);
  if (!z.has('xl/workbook.xml')) throw new Error('Excelファイル(.xlsx)として読み取れません');
  const sst = z.has('xl/sharedStrings.xml')
    ? (z.read('xl/sharedStrings.xml').toString('utf8').match(/<si\b[^>]*?(?:\/>|>[\s\S]*?<\/si>)/g) || []).map(textOf) : [];
  const rels = {};
  if (z.has('xl/_rels/workbook.xml.rels')) z.read('xl/_rels/workbook.xml.rels').toString('utf8').replace(/<Relationship\b[^>]*>/g, (m) => { const a = attrs(m); rels[a.Id] = a.Target; return m; });
  const out = []; let idx = 0;
  z.read('xl/workbook.xml').toString('utf8').replace(/<sheet\b[^>]*>/g, (m) => {
    idx++; const a = attrs(m); let t = rels[a['r:id']] || `worksheets/sheet${idx}.xml`;
    t = t[0] === '/' ? t.slice(1) : 'xl/' + t;
    if (z.has(t)) { const w = []; out.push({ name: a.name, rows: readSheet(z.read(t).toString('utf8'), sst, w), warnings: w }); }
    return m;
  });
  return out;
}

// ---------- CSV ----------
function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const head = text.split(/\r?\n/).slice(0, 5).join('\n');
  const delim = [',', '\t', ';'].map((d) => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((x) => { x = x.trim(); return x === '' ? null : x; }));
}
function decodeCsv(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('shift_jis').decode(buf); }
}

// ---------- 見出し・メタ情報の判別 ----------
const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[\s_.\-:：<>＜＞()（）]/g, '');
const FIELDS = [
  ['absent', /cancel|absent|欠場|欠席/],
  ['cls', /^(class|grade|級|クラス|級位)$/],
  ['reg', /regist|登録/],
  ['entry', /entry|背番号|ゼッケン|bib|^no$|^number$|^番号$/],
  ['female', /female|woman|women|女|フォロ|follow|lady/],
  ['male', /male|man|男|リーダー|lead|gent/],
  ['heat', /heat|ヒート/],
];
// シード列の見出し: 「Seed 1」「Seed2」「シード3」など → N回目のラウンドをスキップする列(Nは数字)
function seedRound(t) {
  if (!/seed|シード/.test(t)) return null;
  const m = /(\d+)/.exec(t);
  return m ? Number(m[1]) : null;
}
// Cancel(欠場)の列: C・c・Ｃ・ｃ(全角半角・大小は区別しない)だけが印。空欄は印なし。それ以外は null(エラー)
function absentMark(v) {
  if (v == null || String(v).trim() === '') return false;
  return String(v).normalize('NFKC').trim().toLowerCase() === 'c' ? true : null;
}
const colName = (c) => { let n = c + 1, s = ''; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return s; }; // 0始まりの列番号 → A, B, ... (警告に位置を示す用)
function findHeader(rows) {
  for (let r = 0; r < rows.length; r++) {
    const cols = {}, seeds = {};
    (rows[r] || []).forEach((v, c) => {
      if (v == null) return; const t = norm(v);
      const sr = seedRound(t); if (sr != null) { if (!(sr in seeds)) seeds[sr] = c; return; }
      for (const [f, re] of FIELDS) if (!(f in cols) && re.test(t)) { cols[f] = c; break; }
    });
    if ('entry' in cols && ('male' in cols || 'female' in cols)) return { row: r, cols, seeds };
  }
  return null;
}
// セルの値 → シード印か。S・s・Ｓ・ｓ(全角半角・大小は区別しない)だけが印。空欄は印なし。それ以外は null(エラー)
function seedMark(v) {
  if (v == null || String(v).trim() === '') return false;
  return String(v).normalize('NFKC').trim().toLowerCase() === 's' ? true : null;
}
function readMeta(rows, until) {
  const meta = {};
  for (let r = 0; r < until; r++) {
    const cells = rows[r] || []; const k = cells.findIndex((x) => x != null && String(x).trim() !== '');
    if (k < 0) continue;
    const key = norm(cells[k]); const val = cells.slice(k + 1).find((x) => x != null && String(x).trim() !== '');
    if (val == null) continue;
    if (/^com|大会|competition/.test(key)) meta.competition = String(val).trim();
    else if (/categ|部門|カテゴリ|クラス/.test(key)) meta.category = String(val).trim();
    else if (/section|区分|種別/.test(key)) meta.section = String(val).trim();
  }
  return meta;
}

// ---------- 検証 ----------
function normalizeEntries(list) {
  const errors = [], warnings = [], out = [], seen = new Map(), regs = new Map();
  for (const e of list || []) {
    const where = e.row ? `${e.row}行目: ` : '';
    const no = typeof e.no === 'number' ? e.no : Number(String(e.no == null ? '' : e.no).trim());
    if (!Number.isInteger(no) || no < 1 || no > 999) { errors.push(`${where}背番号が正しくありません(1〜999の整数): ${e.no == null ? '(空)' : e.no}`); continue; }
    if (seen.has(no)) { errors.push(`${where}背番号 ${no} が重複しています`); continue; }
    seen.set(no, true);
    const s = (x) => (x == null ? '' : String(x).trim());
    const rec = { no, reg: s(e.reg), male: s(e.male), female: s(e.female) };
    const cl = s(e.cls).normalize('NFKC').toUpperCase(); // 級(A・B・C・Nなど。全角半角はそろえる。空欄可)
    if (cl) rec.cls = cl;
    const h = e.heat == null || e.heat === '' ? null : Number(e.heat);
    if (h != null && Number.isInteger(h) && h >= 1) rec.heat = h;
    if (e.seedErr) errors.push(`${where}背番号 ${no}: ${e.seedErr}`);
    else if (e.seed != null && e.seed !== '') {
      const sd = Number(e.seed);
      if (!Number.isInteger(sd) || sd < 1 || sd > 20) errors.push(`${where}背番号 ${no} のシード(参加するラウンド)が正しくありません: ${e.seed}`);
      else if (sd >= 2) rec.seed = sd; // 1(第1ラウンドから)は通常と同じなので記録しない
    }
    if (e.absentErr) errors.push(`${where}背番号 ${no}: ${e.absentErr}`);
    else if (e.absent === true) rec.absent = true;
    if (!rec.male && !rec.female) warnings.push(`${where}背番号 ${no} は氏名が空です`);
    else if (!rec.male || !rec.female) warnings.push(`${where}背番号 ${no} は男女どちらかの氏名が空です`);
    if (rec.reg) { if (regs.has(rec.reg)) errors.push(`${where}登録番号 ${rec.reg} が背番号 ${regs.get(rec.reg)} と ${no} で重複しています(同じカップルの二重登録の可能性)`); else regs.set(rec.reg, no); }
    out.push(rec);
  }
  // 同姓同名の確認(警告のみ。登録番号はカップル単位なので、別パートナーとの二重エントリーは名前でしか分からない)
  const nk = (x) => String(x).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  for (const [field, label] of [['male', '男性'], ['female', '女性']]) {
    const g = new Map();
    for (const e of out) if (e[field]) { const k = nk(e[field]); (g.get(k) || g.set(k, []).get(k)).push(e); }
    for (const list of g.values()) if (list.length > 1)
      warnings.push(`${label}名「${list[0][field]}」が背番号 ${list.map((e) => e.no).join('・')} の${list.length}組に出ています(同姓同名でなければ二重エントリーです。登録番号: ${list.map((e) => e.reg || '空').join(' / ')})`);
  }
  if (!out.length && !errors.length) errors.push('出場者が1組も見つかりません');
  out.sort((a, b) => a.no - b.no);
  return { entries: out, errors, warnings };
}

const skipLabel = (seed) => (seed <= 2 ? '1回目' : `1〜${seed - 1}回目`); // seed = 参加する最初のラウンド
function rowsToResult(rows) {
  const h = findHeader(rows);
  if (!h) return null;
  const raw = [];
  for (let r = h.row + 1; r < rows.length; r++) {
    const cells = rows[r] || [], g = (f) => (f in h.cols ? cells[h.cols[f]] : null);
    const rec = { row: r + 1, no: g('entry'), reg: g('reg'), cls: g('cls'), male: g('male'), female: g('female'), heat: g('heat') };
    if ('absent' in h.cols) { const am = absentMark(g('absent')); if (am === null) rec.absentErr = `${colName(h.cols.absent)}列(Cancel)の「${String(g('absent')).trim()}」は読み取れません。欠場は C(c・Ｃ・ｃ)だけ入力できます`; else if (am) rec.absent = true; }
    const marked = [], bad = [];
    for (const k of Object.keys(h.seeds || {}).map(Number).sort((x, y) => x - y)) {
      const mk = seedMark(cells[h.seeds[k]]);
      if (mk === null) bad.push(`Seed ${k} 列の「${String(cells[h.seeds[k]]).trim()}」`); else if (mk) marked.push(k);
    }
    if (bad.length) rec.seedErr = `${bad.join('、')}は読み取れません。シードは S(s・Ｓ・ｓ)だけ入力できます`;
    else if (marked.length) { // 1回目から連続したSだけが有効(例: Seed1・Seed2 にS → 1・2回目をスキップして3回目から参加)
      const miss = []; for (let k = 1; k < marked[marked.length - 1]; k++) if (!marked.includes(k)) miss.push(k);
      if (miss.length) rec.seedErr = `Seed ${marked.join('・')} に S がありますが Seed ${miss.join('・')} が空です。シードは1回目から続けて付けてください(Seed ${miss.join('・')} にも S を付けるか、Seed ${marked.filter((k) => k > miss[0]).join('・')} の S を消してください)`;
      else rec.seed = marked.length + 1; // 参加する最初のラウンド
    }
    if ([rec.no, rec.reg, rec.male, rec.female].every((x) => x == null || String(x).trim() === '')) continue;
    raw.push(rec);
  }
  const n = normalizeEntries(raw);
  const ab = n.entries.filter((e) => e.absent);
  if (ab.length) n.warnings.unshift(`欠場 ${ab.length}組: ${ab.map((e) => e.no).join('・')}番(第1次予選に出ず、最終結果では第1次予選落ちより下に「欠場」と出ます)`);
  const both = n.entries.filter((e) => e.absent && e.seed);
  if (both.length) n.warnings.push(`シードと欠場の両方が付いた組: ${both.map((e) => e.no).join('・')}番(欠場を優先します)`);
  const sd = n.entries.filter((e) => e.seed);
  if (sd.length) n.warnings.unshift(`シード ${sd.length}組: ` + [...new Set(sd.map((e) => e.seed))].sort((x, y) => x - y).map((k) => `${skipLabel(k)}をスキップ ${sd.filter((e) => e.seed === k).map((e) => e.no).join('・')}番`).join(' / '));
  return { meta: readMeta(rows, h.row), entries: n.entries, errors: n.errors, warnings: n.warnings };
}

function parseFile(name, buf) {
  const ext = (/\.[^.]+$/.exec(String(name).toLowerCase()) || [''])[0];
  if (ext === '.xls') throw new Error('古い形式(.xls)は読み込めません。Excelで「.xlsx」として保存し直してください');
  if (ext === '.csv' || ext === '.txt' || ext === '.tsv') {
    const r = rowsToResult(parseCsv(decodeCsv(buf)));
    if (!r) throw new Error('見出し行が見つかりません(Entry No. と Name Male / Name Female などの列が必要です)');
    return Object.assign({ source: name, sheet: null }, r);
  }
  if (ext !== '.xlsx' && ext !== '.xlsm') throw new Error('Excel(.xlsx)またはCSVファイルを選んでください');
  const sheets = readWorkbook(buf);
  for (const s of sheets) {
    const r = rowsToResult(s.rows);
    if (r) { r.warnings = s.warnings.concat(r.warnings); return Object.assign({ source: name, sheet: s.name }, r); }
  }
  throw new Error('見出し行が見つかりません(Entry No. と Name Male / Name Female などの列が必要です)');
}

const STANDARD = ['ワルツ', 'タンゴ', 'ヴィニーズワルツ', 'スローフォックストロット', 'クイックステップ'];
const LATIN = ['チャチャチャ', 'サンバ', 'ルンバ', 'パソドブレ', 'ジャイブ'];
const defaultDances = (section) => (/latin|ラテン/i.test(String(section || '')) ? LATIN : STANDARD).slice();

module.exports = { skipLabel, parseFile, parseCsv, readWorkbook, normalizeEntries, defaultDances, STANDARD, LATIN };
