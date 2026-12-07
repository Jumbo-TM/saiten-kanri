'use strict';
// 級(Class列)の試験: 取り込み(見出しの読み取り・全角半角・空欄・列なし) → 残存者Excelへの引き継ぎ → 分岐した子の出場者
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const IMP = require('./import-entries.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-')), PORT = 20300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), W = 'ワルツ';
const csv = (head, rows) => Buffer.from(['<Competition>,大会', '<Category>,プロ', '<Section>,ボールルーム', '', head].concat(rows).join('\n'), 'utf8');
(async () => {
  // ===== 取り込み =====
  let pr = IMP.parseFile('a.csv', csv('Entry No.,Registration No.,Class,Name Male,Name Female,Cancel', ['1,01001,Ａ,男1,女1,', '2,01002,b,男2,女2,', '3,,,男3,女3,C', '4,01004, N ,男4,女4,', '5,01005,Ｃ,男5,女5,']));
  ok(pr.errors.length === 0 && pr.entries.length === 5, 'Class列つきCSVが読める: ' + pr.errors);
  const cl = (n) => pr.entries.find((e) => e.no === n).cls;
  ok(cl(1) === 'A' && cl(2) === 'B' && cl(3) === undefined && cl(4) === 'N' && cl(5) === 'C', '級は全角半角・大小・前後の空白をそろえて読む(Ａ→A, b→B, 空欄は無し): ' + JSON.stringify(pr.entries.map((e) => e.cls)));
  ok(pr.entries.find((e) => e.no === 3).absent === true && pr.entries.find((e) => e.no === 3).male === '男3', 'Cancel列と同居(級が空欄でも欠場は読める。列がずれない)');
  pr = IMP.parseFile('b.csv', csv('Entry No.,Registration No.,級,Name Male,Name Female', ['1,01001,A,男1,女1']));
  ok(pr.errors.length === 0 && pr.entries[0].cls === 'A', '見出しが「級」でも読める');
  pr = IMP.parseFile('c.csv', csv('Entry No.,Registration No.,Name Male,Name Female', ['1,01001,男1,女1']));
  ok(pr.errors.length === 0 && pr.entries.length === 1 && pr.entries[0].cls === undefined && pr.entries[0].male === '男1', 'Class列が無くても取り込める(従来どおり)');
  pr = IMP.parseFile('d.csv', csv('Entry No.,Registration No.,Name Male,Name Female,Cancel,Seed1', ['1,01001,男1,女1,,S']));
  ok(pr.errors.length === 0 && pr.entries[0].seed === 2, '従来の見出し(Cancel・Seed1)の読み取りに影響なし');
  // ひな形
  const tpl = path.join(__dirname, 'Entry_Template_Seed.xlsx');
  if (fs.existsSync(tpl)) { const t = IMP.parseFile('Entry_Template_Seed.xlsx', fs.readFileSync(tpl)); ok(t.errors.length === 0 && t.entries.length > 0 && t.entries[0].male && !t.entries.some((e) => e.cls), 'ひな形が取り込める(Class列は空欄のまま・エラーなし): ' + t.errors); } else console.log('(ひな形が無いので省略)');
  // ===== 残存者Excel・分岐 =====
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const cls = { 1: 'A', 2: 'B', 3: 'C', 4: 'N' };
    const entries = rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i, cls: cls[i] }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC20261109', category: 'プロフェッショナル', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W], couples: rng(1, 12), required: 6, heats: [rng(1, 12)] });
    const rid = r.j.round.id;
    for (const j of J) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: W, marks: rng(1, 6) });
    await call('/api/admin/round/close', {});
    r = await raw('/api/admin/branch/export', {}); const xl = IMP.parseFile(r.j.name, Buffer.from(r.j.data, 'base64'));
    ok(r.status === 200 && xl.errors.length === 0 && xl.entries.length === 6, '残存者Excelが読み戻せる(6組): ' + xl.errors);
    ok(xl.entries.find((e) => e.no === 1).cls === 'A' && xl.entries.find((e) => e.no === 2).cls === 'B' && xl.entries.find((e) => e.no === 3).cls === 'C' && xl.entries.find((e) => e.no === 4).cls === 'N' && xl.entries.find((e) => e.no === 5).cls === undefined, '残存者Excelに級が引き継がれる(空欄は空欄のまま)');
    await call('/api/admin/branch/flag', { roundId: rid, on: true });
    r = await raw('/api/admin/branch', { dances: [W], heats: 1, roundName: '最終予選' });
    const kid = r.j.sections.find((x) => x.branch);
    const ks = await call('/api/admin/status?sec=' + kid.id); const kents = ks.entries || (ks.event && ks.event.entries) || [];
    ok(r.status === 200 && kents.length === 6 && kents.find((e) => e.no === 1).cls === 'A' && kents.find((e) => e.no === 3).cls === 'C', '分岐した子の出場者にも級が引き継がれる: ' + JSON.stringify(kents.slice(0, 3)));
  } finally { srv.kill(); }
  console.log(`class: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
