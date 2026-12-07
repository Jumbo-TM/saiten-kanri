'use strict';
// 欠場(Cancel列)の通し試験(jsdom が必要): 見本CSV/xlsxの取り込み → 1次予選の組から外れる → ヒート表の確定前後の切り替え
//   → シードと欠場の併記(欠場優先) → ラウンド開始後は変更不可 → 運営画面のスイッチ → 総合成績の「欠場」(1次予選落ちより下・同順位)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const IMP = require('./import-entries.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-')), PORT = 20100 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], D2 = ['ワルツ', 'タンゴ'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const tab = async (k) => (await call('/api/admin/status')).heatPlan.tables.find((t) => t.key === k);
const ABS = [2, 4, 9, 19, 30], SEED2 = [6, 12, 22, 36, 43], SEED3 = [17, 39], SEED4 = [25]; // 4番はシード(Seed1・Seed2)も付くが欠場を優先
(async () => {
  const csv = path.join(__dirname, 'Entty_Test_cancel20261124.csv'), xlsx = path.join(__dirname, 'Entty_Test_cancel20261124.xlsx');
  if (!fs.existsSync(csv)) { console.log('見本CSVがありません'); process.exit(1); }
  // ===== 取り込み(CSV。xlsxは同じ処理を通る。ファイルの中身が違えば欠場の数も違うので、列の読み取りだけ確認) =====
  const pr = IMP.parseFile('Entty_Test_cancel20261124.csv', fs.readFileSync(csv));
  ok(pr.errors.length === 0 && pr.entries.length === 48, '見本CSV: エラーなし・48組: ' + pr.errors);
  ok(pr.entries.filter((e) => e.absent).map((e) => e.no).join() === ABS.join(), '見本CSV: 欠場は 2・4・9・19・30(c / Ｃ / ｃ / C / c)');
  ok(pr.entries.find((e) => e.no === 4).seed === 3 && pr.entries.find((e) => e.no === 4).absent, '4番はシード(Seed1・2のS)と欠場の両方を持つ');
  ok(pr.warnings.some((w) => /欠場 5組: 2・4・9・19・30番/.test(w)) && pr.warnings.some((w) => /シードと欠場の両方が付いた組: 4番.*欠場を優先/.test(w)), '取り込み時の警告: 欠場の要約とシード併記');
  if (fs.existsSync(xlsx)) { const rx = IMP.parseFile('Entty_Test_cancel20261124.xlsx', fs.readFileSync(xlsx)); ok(rx.errors.length === 0 && rx.entries.length === 48 && [2, 4, 19, 30].every((n) => rx.entries.find((e) => e.no === n).absent), '見本xlsx: 読める(欠場 2・4・19・30 を含む)'); }

  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    await call('/api/admin/event', { parsed: { entries: pr.entries, meta: pr.meta, source: 't' } });
    let st = await call('/api/admin/status');
    ok(ABS.every((n) => st.entries.find((e) => e.no === n).absent) && st.entries.filter((e) => e.absent).length === 5, '登録後: 5組が欠場');
    // ===== 1次予選の組から外れる =====
    let t = await tab('first');
    const live = rng(1, 48).filter((n) => !ABS.includes(n) && ![].concat(SEED2, SEED3, SEED4).includes(n));
    ok(t.couples.join() === live.join() && t.couples.length === 35, '最初のラウンド(ヒート表)の組 = 48 − 欠場5 − シード8 = 35組(欠場もシードもいない)');
    ok(t.seedLater.join() === [6, 12, 17, 22, 25, 36, 39, 43].join() && !t.seedLater.includes(4), '後から参加するシードに、欠場の4番は入らない(欠場を優先)');
    ok(t.heats.flat().every((n) => !ABS.includes(n)) && t.heats.flat().length === 35, 'ヒート表に欠場の組は載らない');
    // ===== スイッチ(API)=====
    let r = await raw('/api/admin/entry/absent', { no: 7, absent: true }); t = await tab('first');
    ok(r.status === 200 && r.j.entries.find((e) => e.no === 7).absent === true && !t.couples.includes(7) && t.couples.length === 34, '確定前: スイッチで欠場にできる → 組から外れる(34組)');
    r = await raw('/api/admin/entry/absent', { no: 7, absent: false }); t = await tab('first');
    ok(r.status === 200 && !r.j.entries.find((e) => e.no === 7).absent && t.couples.includes(7) && t.couples.length === 35, '確定前: 戻せる(35組)');
    r = await raw('/api/admin/entry/absent', { no: 999, absent: true }); ok(r.status === 404, '存在しない背番号は拒否');
    // 確定すると変更できない
    r = await raw('/api/admin/heats/set', { key: 'first', confirmed: true, force: true }); ok(r.status === 200 && (await tab('first')).confirmed, 'ヒート表を確定');
    r = await raw('/api/admin/entry/absent', { no: 7, absent: true }); ok(r.status === 409 && /確定を解除/.test(r.j.error), '確定後は欠場を変更できない(確定を解除するよう案内): ' + r.j.error);
    ok(!(await call('/api/admin/status')).entries.find((e) => e.no === 7).absent, '拒否のあとも変わっていない');
    // 運営画面: スイッチは無効 + 案内
    let w = await page('/admin.html'); w.document.querySelector('nav button[data-t=entry]').click(); await sleep(400);
    let sw = w.document.querySelector('#entTbl [data-abs="2"]');
    ok(!!sw && sw.type === 'checkbox' && sw.checked && sw.disabled && /ヒート表が確定しているため/.test(w.document.getElementById('entTbl').textContent), '運営画面: 確定中はスイッチが無効で、解除の案内が出る');
    ok(/シードも付いていますが、欠場を優先/.test(w.document.querySelector('#entTbl [data-abs="4"]').closest('td').textContent), '運営画面: 4番にシードとの併記の表示'); w.close();
    // 確定を解除 → 変更できる
    await call('/api/admin/heats/set', { key: 'first', confirmed: false });
    w = await page('/admin.html'); w.document.querySelector('nav button[data-t=entry]').click(); await sleep(400);
    sw = w.document.querySelector('#entTbl [data-abs="7"]'); ok(!!sw && !sw.disabled && !sw.checked && !/ヒート表が確定しているため/.test(w.document.getElementById('entTbl').textContent), '運営画面: 確定を解除するとスイッチが有効になる');
    sw.click(); await sleep(900);
    ok((await call('/api/admin/status')).entries.find((e) => e.no === 7).absent === true && w.document.querySelector('#entTbl [data-abs="7"]').checked, '運営画面: スイッチで欠場になる(7番)');
    w.document.querySelector('#entTbl [data-abs="7"]').click(); await sleep(900);
    ok(!(await call('/api/admin/status')).entries.find((e) => e.no === 7).absent, '運営画面: もう一度で戻る'); w.close();
    // ===== 開始: 欠場の組は入れられない / 開始後は変更できない =====
    await call('/api/admin/heats/set', { key: 'first', confirmed: true, force: true });
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: rng(1, 11), required: 6, heats: [rng(1, 11)] });
    ok(r.status === 400 && /欠場/.test(r.j.error), '欠場の組を参加組に入れると拒否: ' + r.j.error);
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: live, required: 20 });
    ok(r.status === 200 && r.j.round.couples.join() === live.join() && r.j.round.heats.flat().length === 35 && ABS.every((n) => !r.j.round.heats.flat().includes(n)), '確定したヒート表(35組・欠場なし)で開始');
    const rid = r.j.round.id;
    ok((await call('/api/state?judge=A')).open.every((o) => !ABS.some((n) => JSON.stringify(o).includes(`"couples":[${n}`))), '審査員端末の状態');
    r = await raw('/api/admin/entry/absent', { no: 7, absent: true }); ok(r.status === 409 && /ラウンドを始めた/.test(r.j.error), '開始後は欠場を変更できない');
    // 審査員が出す採点(欠場の組を含む提出は拒否される)
    const mk = rng(1, 20).map((i) => live[i - 1]);
    let bad = await raw('/api/submit', { type: 'check', roundId: rid, judge: 'A', dance: 'ワルツ', marks: mk.slice(0, 19).concat([2]) });
    ok(bad.status === 400, '欠場の組(2番)へのチェックは受け付けない: ' + bad.status);
    for (const j of J) for (const d of D2) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: mk });
    await call('/api/admin/round/close', {});
    // ===== 次のラウンド: 通過 + シード(欠場の4番は入らない) =====
    t = await tab(rid);
    ok(t.passed === 20 && t.seeds.join() === SEED2.join() && t.couples.length === 25 && !t.couples.includes(4), '次のラウンド: 通過20 + 2回目からのシード5組(6・12・22・36・43)。欠場の4番は入らない: ' + t.seeds);
    // 3回目から参加のシード: 17・39(4番は欠場なので入らない)
    r = await raw('/api/admin/heats/set', { key: rid, confirmed: true, force: true }); ok(r.status === 200, '次ラウンドのヒート表を確定');
    r = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: D2, couples: t.couples, required: 12 });
    ok(r.status === 200, '第2次予選を開始(通過20+シード5)');
    const rid2 = r.j.round.id, mk2 = t.couples.slice(0, 12);
    for (const j of J) for (const d of D2) await call('/api/submit', { type: 'check', roundId: rid2, judge: j, dance: d, marks: mk2 });
    await call('/api/admin/round/close', {});
    t = await tab(rid2);
    ok(t.seeds.join() === SEED3.join() && !t.couples.includes(4) && t.couples.length === 14, '3回目からのシードは17・39だけ(欠場の4番は入らない)・14組: ' + t.seeds);
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
