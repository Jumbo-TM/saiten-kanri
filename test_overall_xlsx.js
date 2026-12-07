'use strict';
// 最終結果のExcel出力(/api/admin/overall/export)の試験(jsdom は画面の章だけで使う。なければ画面の章は飛ばす)
// 内容: 集計待ちは拒否 / 全員・12位まで / フルネーム・略称 / 成績点の列 / 同点の行 / 欠場 / ファイル名 / xlsxとして読める / 画面のボタン
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), { spawn } = require('child_process');
let JSDOM = null; try { ({ JSDOM } = require('jsdom')); } catch (e) {}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-')), PORT = 19600 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const J = ['A', 'B', 'C', 'D', 'E', 'F'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), W = 'ワルツ', T = 'タンゴ';
// --- xlsx(zip)の読み取り: 中央ディレクトリをたどり、無圧縮(stored)/deflate の両方に対応 ---
function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('zipではありません');
  const n = buf.readUInt16LE(e + 10), out = {}; let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    const meth = buf.readUInt16LE(p + 10), csz = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42), name = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    const lnl = buf.readUInt16LE(lo + 26), lxl = buf.readUInt16LE(lo + 28), d = buf.slice(lo + 30 + lnl + lxl, lo + 30 + lnl + lxl + csz);
    out[name] = meth === 0 ? d : zlib.inflateRawSync(d); p += 46 + nl + xl + cl;
  }
  return out;
}
const un = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function readSheet(b64) { // → 行ごとの { 列文字: 値 }(数値は Number、文字は string) と、各セルのスタイル番号
  const z = unzip(Buffer.from(b64, 'base64')), x = z['xl/worksheets/sheet1.xml'].toString('utf8'), rows = [], styles = [];
  for (const rm of x.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)) {
    const r = {}, s = {};
    for (const cm of rm[2].matchAll(/<c r="([A-Z]+)\d+"(?: s="(\d+)")?(?: t="inlineStr")?(?:\/>|>(.*?)<\/c>)/g)) {
      const body = cm[3]; if (body == null) { s[cm[1]] = +(cm[2] || 0); continue; }
      const t = /<t[^>]*>(.*?)<\/t>/.exec(body), v = /<v>(.*?)<\/v>/.exec(body);
      r[cm[1]] = t ? un(t[1]) : Number(v[1]); s[cm[1]] = +(cm[2] || 0);
    }
    rows[+rm[1] - 1] = r; styles[+rm[1] - 1] = s;
  }
  return { z, rows, styles, xml: x };
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 14).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })); entries[13].absent = true; entries[0].cls = 'A'; entries[1].cls = 'B'; entries[13].cls = 'C'; // 級: 1=A・2=B・14=C(欠場の組も)・3以降は空欄(外国籍など)
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC20261109', category: 'プロフェッショナル', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/overall/export', {}); ok(r.status === 409 && /分岐/.test(r.j.error), '分岐前は出力できない: ' + r.status + ' ' + r.j.error);
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 13), required: 8, heats: [rng(1, 13)] }); const rid = r.j.round.id;
    for (const j of J) for (const d of [W, T]) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: rng(1, 8) });
    await call('/api/admin/round/close', {}); await call('/api/admin/branch/flag', { roundId: rid, on: true });
    r = await raw('/api/admin/branch', { dances: [W, T], heats: 1, roundName: '最終予選' });
    const kW = r.j.sections.find((x) => x.branch && x.branch.abbr === 'W'), kT = r.j.sections.find((x) => x.branch && x.branch.abbr === 'T');
    r = await raw('/api/admin/overall/export', { sectionId: 's1' }); ok(r.status === 409 && /まだ集計できません/.test(r.j.error), '決勝が終わるまでは出力できない(集計待ち): ' + r.status + ' ' + r.j.error);
    const play = async (kid, dance, order) => {
      await call('/api/admin/heats/set', { sectionId: kid.id, key: 'first', confirmed: true });
      let rr = await raw('/api/admin/round/start', { sectionId: kid.id, name: '最終予選', type: 'check', dances: [dance], couples: rng(1, 8), required: 4 });
      const q = rr.j.round.id; for (const j of J) await call('/api/submit', { type: 'check', roundId: q, judge: j, dance, marks: rng(1, 4) });
      await call('/api/admin/round/close', { sectionId: kid.id });
      rr = await raw('/api/admin/round/start', { sectionId: kid.id, name: '決勝', type: 'rank', dances: [dance], couples: rng(1, 4) });
      const ranks = {}; order.forEach((no, i) => (ranks[no] = i + 1));
      for (const j of J) await call('/api/submit', { type: 'rank', roundId: rr.j.round.id, judge: j, dance, ranks });
      await call('/api/admin/round/close', { sectionId: kid.id });
    };
    await play(kW, W, [1, 2, 3, 4]); await play(kT, T, [2, 1, 3, 4]);
    const ov = (await call('/api/admin/status?sec=s1')).overall; ok(ov.status === 'done', '総合成績が done');

    // ---- 全員・フルネーム・成績点なし(掲示用) ----
    r = await raw('/api/admin/overall/export', { sectionId: 's1', range: 'all', abbr: 'full', scores: 'no' });
    ok(r.status === 200 && r.j.name === '20261109_Pro_ボールルーム_最終結果.xlsx' && r.j.count === 13 && r.j.provisional === false, 'ファイル名=日付_部門_区分_最終結果 / 13組(欠場除く): ' + r.j.name + ' ' + r.j.count);
    let x = readSheet(r.j.data), hr = x.rows.findIndex((q) => q && q.A === '順位');
    ok(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'].every((k) => x.z[k]) && /sheet name="最終結果"/.test(x.z['xl/workbook.xml'].toString()), 'xlsxの部品がそろい、シート名は「最終結果」');
    ok(x.rows[0].A === 'SJC20261109' && x.rows[1].A === 'プロフェッショナル ボールルーム' && x.rows[2].A === '最終結果', '見出し(大会名・部門・最終結果)');
    const head = x.rows[hr]; ok(head.A === '順位' && head.B === '背番号' && head.C === '登録番号' && head.D === '級' && head.E === '氏名' && head.F === 'パートナー' && head.G === 'W' && head.H === 'T' && head.I === '合計' && head.J === '総合成績' && !head.K, '見出し行: 順位|背番号|登録番号|級|氏名|パートナー|W|T|合計|総合成績: ' + JSON.stringify(head));
    ok(/pane xSplit="5" ySplit="5"/.test(x.xml) && /state="frozen"/.test(x.xml), '見出し行と左5列(順位〜氏名)を固定: ' + (/<pane[^>]*>/.exec(x.xml) || [''])[0]);
    const body = x.rows.slice(hr + 1, hr + 1 + 14).filter((q) => q && typeof q.B === 'number');
    ok(body.length === 14, '表は14行(欠場を含む): ' + body.length);
    const by = new Map(body.map((q) => [q.B, q])), api = new Map(ov.rows.map((q) => [q.no, q]));
    let diff = 0; for (const [no, q] of api) { const e = by.get(no); const exp = [q.place, no, q.reg, q.cls || null, q.male, q.female, q.cells[0].full, q.cells[1].full, q.total, q.label]; const got = [e.A, e.B, e.C, e.D === '' ? null : e.D, e.E, e.F, e.G, e.H, e.I, e.J]; if (JSON.stringify(exp.map((v) => v === undefined ? null : v)) !== JSON.stringify(got.map((v) => v === undefined ? null : v)) && !(q.label === '' && e.J === undefined)) { diff++; console.log('  差', no, JSON.stringify(exp), JSON.stringify(got)); } }
    ok(diff === 0, '全行が画面用の結果(status.overall)と一致(順位・背番号・登録番号・氏名・パートナー・各種目・合計・総合成績): 不一致 ' + diff);
    ok(by.get(1).C === 'R1' && by.get(1).E === '男1' && by.get(1).F === '女1' && by.get(14).C === 'R14' && by.get(1).D === 'A' && by.get(2).D === 'B' && by.get(14).D === 'C' && by.get(3).D === undefined, '登録番号・級・氏名(男性)・パートナー(女性)が別の列に入る(欠場の組も)');
    ok(typeof by.get(1).A === 'number' && typeof by.get(1).I === 'number' && by.get(1).A === 1 && by.get(2).A === 1 && by.get(3).A === 3, '順位・合計は数値セル(同順位1・1・3)');
    ok(by.get(5).G === '終予選' && by.get(9).G === '1予選' && by.get(1).G === '第1位' && by.get(14).G === '欠　場' && by.get(14).A === 14 && by.get(14).I === 28 && by.get(14).J === '欠　場', '表記: 終予選・1予選・第1位・欠場(出場13組の次の14位・合計28)');
    const st1 = x.styles[hr + 1 + body.findIndex((q) => q.B === 1)], st3 = x.styles[hr + 1 + body.findIndex((q) => q.B === 3)];
    ok(st1.A === 8 && st1.E === 7 && st3.A === 5 && st3.E === 4, '同点の行(1・2番)は黄色のスタイル、3番は通常');
    ok(/種目: W=ワルツ ／ T=タンゴ/.test(JSON.stringify(x.rows)) && !/成績点/.test(JSON.stringify(head)), '凡例あり・成績点の列なし');

    // ---- 12位まで・略称・成績点つき(運営控え) ----
    r = await raw('/api/admin/overall/export', { sectionId: 's1', range: '12', abbr: 'abbr', scores: 'yes' });
    ok(r.status === 200 && r.j.name === '20261109_Pro_ボールルーム_最終結果_運営控え.xlsx' && r.j.count === 13, '運営控えはファイル名に「運営控え」: ' + r.j.name);
    x = readSheet(r.j.data); hr = x.rows.findIndex((q) => q && q.A === '順位'); const h2 = x.rows[hr];
    ok(x.rows[2].A === '最終結果(運営控え)' && h2.K === 'W 成績点' && h2.L === 'T 成績点', '成績点の列が付く: ' + JSON.stringify(h2));
    const b2 = x.rows.slice(hr + 1).filter((q) => q && typeof q.B === 'number');
    ok(b2.length === 13 && !b2.some((q) => q.B === 14), '上位12位まで: 12位以内は全員(9位が5組同点で13組)・欠場は出ない: ' + b2.length);
    const e5 = b2.find((q) => q.B === 5), e9 = b2.find((q) => q.B === 9), e1 = b2.find((q) => q.B === 1);
    ok(e5.G === '終予選' && e9.G === '1予選' && e9.H === '1予選' && e5.K === 6.5 && e9.K === 11 && e1.K === 1 && typeof e9.K === 'number', '略称(終予選・1予選)と成績点(6.5・11・1)が数値で入る: ' + JSON.stringify([e5, e9]));

    // ---- 不正値は既定に丸める / ログ ----
    r = await raw('/api/admin/overall/export', { sectionId: 's1', range: 'x', abbr: 'y', scores: 'z' }); ok(r.status === 200 && r.j.name === '20261109_Pro_ボールルーム_最終結果.xlsx' && readSheet(r.j.data).rows.filter((q) => q && typeof q.B === 'number').length === 14, '不正な指定は既定(全員・フルネーム・成績点なし)');
    r = await raw('/api/admin/overall/export', { sectionId: kW.id }); ok(r.status === 409, '子のセクションからは出力できない');
    const lg = fs.readFileSync(path.join(tmp, 'data', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.action === 'overall-export');
    ok(lg.length >= 3 && lg.some((l) => l.scores === 'yes' && l.range === '12'), '出力の記録がログに残る: ' + lg.length);

    // ---- 画面: 「Excelで保存」ボタン ----
    if (JSDOM) {
      const dom = await JSDOM.fromURL(base + '/admin.html', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; w.URL.createObjectURL = (b) => { w._blob = b; return 'blob:x'; }; w.HTMLAnchorElement.prototype.click = function () { w._dl = this.download; }; } });
      const w = dom.window; await sleep(900);
      w.document.querySelector('#subTabs [data-sec="s1"]').click(); await sleep(700); w.document.querySelector('#subTabs [data-ov]').click(); await sleep(500);
      const oc = w.document.getElementById('overallCard'), btn = oc.querySelector('[data-ovxlsx]');
      ok(!!btn && /Excel/.test(btn.textContent) && !!oc.querySelector('select[data-ovo=scores]'), '最終結果タブに「Excelで保存」と「成績点の列」の選択');
      oc.querySelector('select[data-ovo=abbr]').value = 'abbr'; oc.querySelector('select[data-ovo=abbr]').dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(200);
      oc.querySelector('select[data-ovo=range]').value = '12'; oc.querySelector('select[data-ovo=range]').dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(200);
      w.document.querySelector('#overallCard [data-ovxlsx]').click(); await sleep(900);
      ok(w._dl === '20261109_Pro_ボールルーム_最終結果.xlsx' && w._blob && w._blob.size > 1000, '押すとxlsxのダウンロードが始まる: ' + w._dl + ' ' + (w._blob && w._blob.size));
      const buf = Buffer.from(await w._blob.arrayBuffer ? await w._blob.arrayBuffer() : []); const sx = readSheet(buf.toString('base64'));
      ok(sx.rows.filter((q) => q && typeof q.B === 'number').length === 13 && sx.rows.some((q) => q && q.G === '終予選'), '画面で選んだ「12位まで・略称」がExcelに反映される');
      w.close();
    } else console.log('(jsdom がないため画面の章は省略)');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
