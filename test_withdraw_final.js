'use strict';
// 棄権(段階3: 決勝の棄権)の試験: 次のラウンドが決勝かの判定(ヒート表の「決勝」選択/開始後は方式)・決勝進出者数F/実施組数・決勝の開始と順位ボックス・最終結果の「決勝(棄権)」・準決勝落ちの最上位F+1位・取り消し・2組以下の警告・開始フォームの初期値・印刷画面 (jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-')), PORT = 20400 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
let lastConfirm = '';
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = (m) => { lastConfirm = m; return true; }; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', T = 'タンゴ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const tab = async (k) => (await call('/api/admin/status')).heatPlan.tables.find((t) => t.key === k);
const sendChecks = async (rid, marks, dances) => { for (const j of J) for (const d of dances) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks }); };
const sendRanks = async (rid, order, dances) => { const ranks = {}; order.forEach((no, i) => (ranks[no] = i + 1)); for (const j of J) for (const d of dances) await call('/api/submit', { type: 'rank', roundId: rid, judge: j, dance: d, ranks }); };
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    await call('/api/admin/event', { parsed: { entries: rng(1, 10).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })), meta: { competition: 'WF', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let r = await raw('/api/admin/round/start', { name: '準決勝', type: 'check', dances: [W, T], couples: rng(1, 10), required: 6, heats: [rng(1, 10)] }); const r1 = r.j.round.id;
    await sendChecks(r1, rng(1, 6), [W, T]); await call('/api/admin/round/close', {});
    let st = await call('/api/admin/status'), wd = st.results[r1].wd;
    ok(wd.can && wd.toFinal === false && wd.withdrawn.length === 0, '(準備)準決勝の結果が出た。決勝の指定前は toFinal=false');
    // ---- 開始フォームの初期値: 棄権者を除く(段階2の取りこぼし) ----
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 6, withdrawn: true }); ok(r.status === 200, '6番の棄権を入力(まだ決勝の指定なし)');
    st = await call('/api/admin/status'); wd = st.results[r1].wd;
    ok(wd.toFinal === false && wd.held === 5 && wd.finalists === 6, '決勝の指定前: toFinal=false(次の予選扱い)。実施5組・進出6組は数えられる: ' + JSON.stringify(wd));
    let t = await tab(r1); ok(t.couples.join() === '1,2,3,4,5' && t.withdrawn.join() === '6' && t.finalists === 6, 'ヒート表の組は5組・棄権6番・進出者数F=6');
    // ---- ヒート表パネルで「決勝(ヒートなし)」を選ぶ → 決勝(棄権)の扱い ----
    r = await raw('/api/admin/heats/set', { key: r1, kind: 'final', confirmed: false }); t = await tab(r1);
    ok(r.status === 200 && t.kind === 'final' && t.heats.length === 1 && t.heats[0].join() === '1,2,3,4,5' && t.finalists === 6, '決勝を選ぶと、1グループは実施の5組(棄権者は載せない)・F=6');
    wd = (await call('/api/admin/status')).results[r1].wd; ok(wd.toFinal === true && wd.held === 5 && wd.finalists === 6, '決勝の選択で toFinal=true・実施5・進出6');
    // 取り消し → 戻し → 決勝の選択は引き継がれる
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 6, withdrawn: false }); t = await tab(r1);
    ok(r.status === 200 && t.kind === 'final' && t.couples.join() === '1,2,3,4,5,6' && !t.withdrawn.length && t.finalists === 6, '取り消すと6組が決勝に戻る(決勝の選択は引き継ぐ)');
    r = await raw('/api/admin/withdraw', { roundId: r1, no: 6, withdrawn: true }); ok(r.status === 200, '(準備)もう一度棄権');
    // ---- 決勝の開始 ----
    r = await raw('/api/admin/round/start', { name: '決勝', type: 'rank', dances: [W, T], couples: rng(1, 6) }); ok(r.status === 400 && /棄権/.test(r.j.error), '棄権した6番を決勝の参加組に入れると拒否: ' + r.j.error);
    r = await raw('/api/admin/round/start', { name: '決勝', type: 'rank', dances: [W, T], couples: rng(1, 5) }); ok(r.status === 200 && r.j.round.couples.join() === '1,2,3,4,5', '棄権を除いた5組で決勝を開始: ' + (r.j.error || '')); const f = r.j.round.id;
    ok((await call('/api/admin/status')).results[r1].wd.toFinal === true && (await call('/api/admin/status')).results[r1].wd.code === 'used', '開始後も toFinal=true(実際の方式)・変更不可(used)');
    // 審査員の順位ボックスは実施する組数(5)
    const rj = await page('/judge.html'); const dj = rj.document; ok(dj.documentElement.outerHTML.length > 0, '(準備)審査員画面を開く'); rj.close();
    r = await raw('/api/submit', { type: 'rank', roundId: f, judge: 'A', dance: W, ranks: { 1: 1, 2: 2, 3: 3, 4: 4, 5: 6 } }); ok(r.status >= 400, '順位ボックスは実施の5組ぶん(6位は付けられない): ' + r.status);
    await sendRanks(f, [3, 1, 2, 5, 4], [W, T]); await call('/api/admin/round/close', {});
    // ---- 最終結果 ----
    st = await call('/api/admin/status'); const x = st.results[f];
    ok(x.status === 'done' && x.rows.length === 5 && x.rows.map((q) => q.place).join() === '1,2,3,4,5', '決勝の順位は1〜5位(5組): ' + x.rows.map((q) => q.place));
    ok(x.rows[0].no === 3 && x.rows[4].no === 4, '順位の中身(3番が1位・4番が5位)');
    ok(x.fin && x.fin.total === 6 && x.fin.held === 5 && x.fin.withdrawn.join() === '6' && x.fin.below === 7, '最終結果の情報: 進出6・実施5・棄権6番・準決勝落ちの最上位は7位: ' + JSON.stringify(x.fin));
    ok(!x.rows.some((q) => q.no === 6), '棄権者は「6位」の行にならない(順位をつけない)');
    // ---- 運営画面 ----
    const w = await page('/admin.html'), d = w.document, txt = d.body.textContent;
    ok(/決勝\(棄権\)/.test(txt) && /決勝進出 6組のうち/.test(txt) && /7位/.test(txt), '運営画面の結果: 「決勝(棄権)」と「準決勝落ちの最上位は7位」の説明');
    const wr = [...d.querySelectorAll('tr.wd')].find((tr) => /決勝\(棄権\)/.test(tr.textContent) && /6/.test(tr.textContent)); ok(!!wr, '決勝の結果表に、グレーの「決勝(棄権)」行(6番)');
    w.close();
    // ---- 印刷画面 ----
    const pw = await page('/print.html?rid=' + encodeURIComponent(f)), pd = pw.document, pt = pd.body.textContent;
    ok(/決勝\(棄権\)/.test(pt) && /準決勝落ちの最上位は7位/.test(pt) && /決勝は5組で実施/.test(pt), '印刷画面: 「決勝(棄権)」行と説明(5組で実施・7位): ' + pt.slice(0, 0));
    ok([...pd.querySelectorAll('tr.wd')].length >= 1, '印刷画面に棄権の行');
    pw.close();
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  // ===== 別の流れ: 開始フォームの初期値・決勝の組数の警告 =====
  const srv2Port = PORT + 100; const base2 = `http://localhost:${srv2Port}`; const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wf2-'));
  for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp2, f));
  const s2 = spawn(process.execPath, ['server.js'], { cwd: tmp2, env: Object.assign({}, process.env, { PORT: srv2Port }) }); await sleep(800);
  const raw2 = async (p, b) => { const r = await fetch(base2 + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
  const call2 = async (p, b) => (await raw2(p, b)).j;
  try {
    await call2('/api/admin/event', { parsed: { entries: rng(1, 6).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })), meta: { competition: 'WF2', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    let r = await raw2('/api/admin/round/start', { name: '準決勝', type: 'check', dances: [W], couples: rng(1, 6), required: 4, heats: [rng(1, 6)] }); const q1 = r.j.round.id;
    for (const j of J) await call2('/api/submit', { type: 'check', roundId: q1, judge: j, dance: W, marks: rng(1, 4) });
    await call2('/api/admin/round/close', {});
    await raw2('/api/admin/heats/set', { key: q1, kind: 'final', confirmed: false });
    await raw2('/api/admin/withdraw', { roundId: q1, no: 4, withdrawn: true });
    const wdi = (await call2('/api/admin/status')).results[q1].wd; ok(wdi.held === 3 && wdi.finalists === 4 && wdi.toFinal, '4組の決勝で1組棄権 → 実施3組');
    await raw2('/api/admin/withdraw', { roundId: q1, no: 3, withdrawn: true });
    const wdj = (await call2('/api/admin/status')).results[q1].wd; ok(wdj.held === 2 && wdj.finalists === 4, '2組棄権 → 実施2組(警告の対象)');
    // 開始フォームの初期値(棄権者を除く)と、2組以下の警告
    const w2 = await (async () => { const dom = await JSDOM.fromURL(base2 + '/admin.html', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base2), o); w.alert = () => {}; w.confirm = (m) => { lastConfirm = m; return true; }; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; })();
    const d2 = w2.document;
    ok(d2.getElementById('fCouples').value.replace(/\s/g, '') === '1,2' || d2.getElementById('fCouples').value.replace(/\s/g, '') === '1-2', '開始フォームの参加組の初期値は棄権者(3・4番)を除く: ' + d2.getElementById('fCouples').value);
    ok(/決勝が2組になります/.test(d2.getElementById('lastResult').textContent) && /決勝が2組になります/.test(d2.getElementById('heatPanel').textContent), '決勝が2組になる警告(結果表の下・ヒート表パネル)');
    d2.querySelector('#lastResult [data-act=unwd][data-no="3"]').click(); await sleep(900);
    d2.querySelector('#lastResult [data-act=wd][data-no="3"]').click(); await sleep(900);
    ok(/決勝の棄権/.test(lastConfirm) && /決勝は2組で実施/.test(lastConfirm) && /5位/.test(lastConfirm) && /繰り上げ/.test(lastConfirm) && /⚠/.test(lastConfirm), '確認ダイアログ(決勝): 決勝は2組・準決勝落ちの最上位5位・繰り上げなし・⚠: ' + lastConfirm);
    w2.close();
    await raw2('/api/admin/withdraw', { roundId: q1, no: 2, withdrawn: true });
    const one = await raw2('/api/admin/round/start', { name: '決勝', type: 'rank', dances: [W], couples: [1] }); ok(one.status === 400, '決勝が1組になると開始できない(運営が判断): ' + (one.j.error || ''));
  } catch (e) { fail++; console.log('例外2:', e.stack || e); }
  s2.kill();
  console.log(`withdraw_final: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
