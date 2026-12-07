'use strict';
// 全員通過(通過予定組数 >= 参加組数)の試験(jsdom が必要): 確認なしは警告(409) → 確認すれば開始(参加組数=通過予定組数) → 全員にチェック → 全員通過・同点なし → 次のラウンドへ
//   欠場の影響で結果的に同数になる場合 / 参加組数より多い数を入れた場合は参加組数にそろえる / 運営画面の警告(OK/キャンセル)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-')), PORT = 20500 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
let answers = [], asked = [];
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = (m) => { asked.push(m); return answers.length ? answers.shift() : true; }; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], D2 = ['ワルツ', 'タンゴ'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 8).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })); entries[7].absent = true; // 8番は欠場 → 出場7組
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'AP', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    const cp = rng(1, 7);
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: cp, required: 7, heats: [cp] });
    ok(r.status === 409 && r.j.error === 'allpass' && r.j.couples === 7 && r.j.required === 7, '通過予定=参加組数(7)は、確認なしだと警告(409 allpass): ' + r.status + ' ' + r.j.error);
    ok(!(await call('/api/admin/status')).round, '警告のときはラウンドが始まらない');
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: cp, required: 0, heats: [cp] }); ok(r.status === 400, '通過予定0は不可');
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D2, couples: cp, required: 9, heats: [cp], allPassOk: true });
    ok(r.status === 200 && r.j.round.required === 7, '参加組数(7)より多い数(9)は、確認後は参加組数(7)にそろえる: ' + (r.j.error || r.j.round && r.j.round.required)); const rid = r.j.round.id;
    // 審査員は全員(7組)にチェック。6組しか付けないとエラー
    r = await raw('/api/submit', { type: 'check', roundId: rid, judge: 'A', dance: D2[0], marks: rng(1, 6) }); ok(r.status >= 400, '7組すべてにチェックが必要(6組はエラー): ' + r.status);
    for (const j of J) for (const d of D2) { const s = await raw('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: cp }); if (s.status !== 200) ok(false, '提出 ' + j + d + ' ' + JSON.stringify(s.j)); }
    await call('/api/admin/round/close', {});
    let st = await call('/api/admin/status'), x = st.results[rid];
    ok(x.status === 'done' && x.advance.map(Number).sort((a, b) => a - b).join() === cp.join() && x.required === 7, '全員通過(7組)・同点の判断なし(done): ' + x.status + ' ' + x.advance);
    ok(Object.values(x.tally).every((v) => v === 10), '全員のチェック合計は同じ(5人×2種目=10)');
    // 棄権と組み合わせ: 全員通過のラウンドの結果で通過した組の棄権
    r = await raw('/api/admin/withdraw', { roundId: rid, no: 3, withdrawn: true }); ok(r.status === 200, '全員通過のラウンドでも、通過した組の棄権を入力できる: ' + (r.j.error || ''));
    await raw('/api/admin/withdraw', { roundId: rid, no: 3, withdrawn: false });
    // 次のラウンド(準決勝): 通常どおり。通過予定 < 参加組数 は確認なしで開始できる
    r = await raw('/api/admin/round/start', { name: '準決勝', type: 'check', dances: D2, couples: cp, required: 4, heats: [cp] }); ok(r.status === 200, '次のラウンドは通常どおり開始できる: ' + (r.j.error || ''));
    await call('/api/admin/round/cancel', {});
    // ---- 運営画面: 警告(OK/キャンセル) ----
    const w = await page('/admin.html'); w.HTMLElement.prototype.scrollIntoView = () => {}; const d = w.document;
    ok(!!d.getElementById('fReq'), '(準備)運営画面を開く');
    d.querySelector('nav button[data-t=round]') && d.querySelector('nav button[data-t=round]').click(); await sleep(200);
    const fill = async () => { d.getElementById('fName').value = '準決勝'; d.getElementById('fDances').value = 'ワルツ、タンゴ'; d.getElementById('fCouples').value = '1-7'; d.getElementById('fCouples').dispatchEvent(new w.Event('input')); d.getElementById('fReq').value = '7'; d.getElementById('fReq').dispatchEvent(new w.Event('input')); await sleep(300); };
    await fill();
    ok(!d.getElementById('bStart').disabled && !/1以上の整数/.test(d.getElementById('fMsg').textContent), '通過予定=参加組数でも、入力エラーにならない(開始できる状態): ' + d.getElementById('fMsg').textContent.slice(0, 60));
    asked = []; answers = [false]; d.getElementById('bStart').click(); await sleep(400);
    ok(asked.length === 1 && /通過予定組数が参加組数\(7組\)と同じか、それ以上/.test(asked[0]) && /全員が通過/.test(asked[0]) && !(await call('/api/admin/status')).round, 'キャンセルすると警告だけで止まり、ラウンドは始まらない: ' + asked.length);
    asked = []; answers = [true, true]; d.getElementById('bStart').click(); await sleep(800);
    st = await call('/api/admin/status');
    ok(asked.length >= 2 && !!st.round && st.round.name === '準決勝' && st.round.required === 7, 'OKを押すと、警告→開始の確認のあと、通過予定7組で始まる: ' + asked.length + ' ' + (st.round && st.round.required));
    w.close();
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  console.log(`allpass: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
