'use strict';
// シード選手(Excel/CSVの「2nd R Seeded」列 → 途中のラウンドから参加)の試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const IMP = require('./import-entries.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-')), PORT = 19300 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], D2 = ['ワルツ', 'タンゴ'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const tab = async (k) => (await call('/api/admin/status')).heatPlan.tables.find((t) => t.key === k);
const sendAll = async (rid, marks) => { for (const j of J) for (const d of D2) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks }); };
(async () => {
  // ===== 読み取り(CSV。xlsx も同じ rowsToResult を通る) =====
  // スキップするラウンドに S を付ける: 9番=1回目をスキップ(2回目から参加)、10番=1・2回目をスキップ(3回目から参加)
  const hdr = '<Competition>,試験大会\n<Category>,テスト\n<Section>,Standard\n\nEntry No.,Registration No.,Name Male,Name Female,Seed1,Seed2,Seed3\n';
  const row = (i, a, b, c) => `${i},R${i},男${i},女${i},${a || ''},${b || ''},${c || ''}`;
  const body = rng(1, 10).map((i) => (i === 9 ? row(i, 'S') : i === 10 ? row(i, 'S', 'S') : row(i))).join('\n');
  const pr = IMP.parseFile('t.csv', Buffer.from(hdr + body));
  ok(pr.errors.length === 0 && pr.entries.find((e) => e.no === 9).seed === 2 && pr.entries.find((e) => e.no === 10).seed === 3, 'Sの読み取り: 1回目スキップ→2回目から(seed=2)、1・2回目スキップ→3回目から(seed=3)');
  ok(!pr.entries.find((e) => e.no === 1).seed, '印なしは通常参加');
  ok(pr.warnings.some((w) => /シード 2組: 1回目をスキップ 9番 \/ 1〜2回目をスキップ 10番/.test(w)), '取り込み時にスキップ別の要約が出る: ' + pr.warnings);
  const one = (...c) => IMP.parseFile('t.csv', Buffer.from(hdr + row(1, ...c) + '\n'));
  ok(['S', 's', 'Ｓ', 'ｓ', ' S '].every((m) => one(m).errors.length === 0 && one(m).entries[0].seed === 2), 'S・s・Ｓ・ｓ(前後の空白は無視)の4通りを読める');
  ok(['1', '○', 'x', '0', '-', 'SS', 'yes'].every((m) => one(m).errors.some((e) => /読み取れません/.test(e))), 'S以外の文字(1・○・x・0・-・SS・yes)はエラー(旧案の印も廃止)');
  ok(one('', 'S').errors.some((e) => /Seed 2 に S がありますが Seed 1 が空/.test(e)), '2回目だけSはエラー(直し方つき)');
  ok(one('S', '', 'S').errors.some((e) => /Seed 1・3 に S がありますが Seed 2 が空/.test(e)), '1回目と3回目だけSはエラー');
  ok(one('S', 'S', 'S').entries[0].seed === 4 && one('S', 'S').entries[0].seed === 3, '連続なら有効(1〜3回目をスキップ → 4回目から)');
  const old = IMP.parseFile('t.csv', Buffer.from('Entry No.,Registration No.,Name Male,Name Female\n1,R1,m,f\n2,R2,m2,f2\n'));
  ok(old.errors.length === 0 && old.entries.every((e) => !e.seed), '旧形式(シード列なし)は従来どおり');
  ok(IMP.normalizeEntries([{ no: 1, seed: 'abc' }]).errors.length === 1, 'サーバー側の再検証: 不正なシード値は拒否');
  for (const f of ['Entty_Test20261106_seed02.csv']) { const fp = path.join(__dirname, f); if (fs.existsSync(fp)) { const r = IMP.parseFile(f, fs.readFileSync(fp)); ok(r.errors.length === 2 && /背番号 1:/.test(r.errors[0]) && /背番号 4:/.test(r.errors[1]) && [6, 12, 22].every((n) => r.entries.find((e) => e.no === n).seed === 2) && r.entries.find((e) => e.no === 17).seed === 3 && r.entries.find((e) => e.no === 25).seed === 4, '見本CSV: 背番号1と4だけエラー、6・12・22=1回目、17=1〜2回目、25=1〜3回目をスキップ'); } }

  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    await call('/api/admin/event', { parsed: { entries: pr.entries, meta: pr.meta, source: 't' } });
    let t = await tab('first');
    ok(t.couples.join() === rng(1, 8).join(), '最初のラウンドの組にシード(9,10)は入らない: ' + t.couples);
    ok(t.seedLater.join() === '9,10', '後から参加するシードが記録される');
    let w = await page('/admin.html'); ok(/9、10 番/.test(w.document.getElementById('heatPanel').textContent) && /途中のラウンドから/.test(w.document.getElementById('heatPanel').textContent), '運営画面のヒート表にシードの案内');
    ok(/シード/.test(w.document.getElementById('entTbl').textContent) && /1回目をスキップ/.test(w.document.getElementById('entTbl').textContent), '出場者表にシード列');
    ok(w.document.getElementById('fCouples').value.replace(/\s/g, '') === '1-8', '開始フォームの初期値は最初のラウンドの組(1-8): ' + w.document.getElementById('fCouples').value); w.close();
    // 最初のラウンドにシードを入れると拒否
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: rng(1, 9), required: 4, heats: [rng(1, 5), rng(6, 9)] });
    ok(r.status === 400 && /シード/.test(r.j.error), '最初のラウンドにシードを入れると拒否: ' + r.status);
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: rng(1, 8), required: 4, heats: [rng(1, 4), rng(5, 8)] });
    ok(r.status === 200, '最初のラウンド開始(1〜8)');
    const rid1 = r.j.round.id; await sendAll(rid1, [1, 2, 3, 4]); await call('/api/admin/round/close', {});
    t = await tab(rid1);
    ok(t.couples.join() === '1,2,3,4,9' && t.seeds.join() === '9' && t.passed === 4 && t.seedRound === 2, '次のラウンドの組 = 通過4組 + シード9: ' + t.couples);
    ok(t.heats.flat().length === 5, 'ヒート表にシードも入る');
    w = await page('/print.html'); let txt = w.document.getElementById('page').textContent;
    if (!/シード 1組[(（]9番/.test(txt)) console.log(txt.slice(0, 400));
    ok(/通過 4 組/.test(txt) && /シード 1組[(（]9番/.test(txt) && w.document.querySelectorAll('#page .hnums span').length === 5, '印刷: 通過4組のまま、次のヒート分けにシード9を加えて注記'); w.close();
    w = await page('/admin.html'); w.HTMLElement.prototype.scrollIntoView = () => {}; w.document.querySelector('nav button[data-t=hist]').click(); await sleep(300);
    const nx = w.document.querySelector('[data-act=next]'); ok(!!nx, '履歴に「次のラウンドへ」'); nx.click(); await sleep(600);
    ok(w.document.getElementById('fCouples').value.replace(/\s/g, '') === '1-4,9', '「次のラウンドへ」の参加組にシードが入る: ' + w.document.getElementById('fCouples').value);
    w.document.getElementById('fCouples').value = '1-4,9,10'; w.document.getElementById('fCouples').dispatchEvent(new w.Event('input')); await sleep(200);
    ok(/シードの組は指定のラウンドから/.test(w.document.getElementById('fMsg').textContent) && w.document.getElementById('bStart').disabled, '開始フォーム: 早すぎるシード(10)はエラーで開始不可');
    w.document.getElementById('fCouples').value = '1-4'; w.document.getElementById('fCouples').dispatchEvent(new w.Event('input')); await sleep(200);
    ok(/参加組に入っていません/.test(w.document.getElementById('fMsg').textContent), '開始フォーム: 抜けているシードは注意'); w.close();
    r = await raw('/api/admin/round/start', { name: '準決勝', type: 'check', dances: D2, couples: [1, 2, 3, 4, 9, 10], required: 3, heats: [[1, 2, 3, 4, 9, 10]] });
    ok(r.status === 400, 'サーバーも早すぎるシード(10)を拒否');
    r = await raw('/api/admin/round/start', { name: '準決勝', type: 'check', dances: D2, couples: [1, 2, 3, 4, 9], required: 3, heats: [[1, 2, 3, 4, 9]] });
    ok(r.status === 200, '準決勝: 通過4組+シード9の5組で開始できる: ' + r.status + ' ' + (r.j.error || ''));
    const rid2 = r.j.round.id; await sendAll(rid2, [1, 2, 9]); await call('/api/admin/round/close', {});
    t = await tab(rid2);
    ok(t.couples.join() === '1,2,9,10' && t.seeds.join() === '10' && t.passed === 3, '準決勝の次: 通過3組(1,2,9)+シード10: ' + t.couples);
    // 再開して通過者を変えても、シード(10)は次のラウンドに残る
    await call('/api/admin/heats/set', { key: rid2, confirmed: true });
    r = await raw('/api/admin/round/reopen', { roundId: rid2 }); ok(r.status === 200, '準決勝を再開');
    for (const j of ['C', 'D', 'E']) for (const d of D2) await raw('/api/admin/submission/edit', { judge: j, dance: d, marks: [1, 2, 3] });
    r = await raw('/api/admin/round/close', {}); ok(r.status === 200, '修正して終了');
    t = await tab(rid2);
    ok(t.couples.join() === '1,2,3,10' && t.seeds.join() === '10' && t.stale && !t.confirmed, '通過者が変わっても、シード10は残り、ヒート表は案に戻る: ' + t.couples + ' stale=' + t.stale);
    await call('/api/admin/heats/set', { key: rid2, confirmed: true });
    r = await raw('/api/admin/round/start', { name: '決勝', type: 'rank', dances: D2, couples: [1, 2, 3, 10] });
    ok(r.status === 200, '決勝: 3番目のラウンドからのシード10が加わって開始できる');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
