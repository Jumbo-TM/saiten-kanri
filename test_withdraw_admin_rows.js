'use strict';
// 棄権: 運営画面の「ラウンド結果のチェック表」に、前のラウンドを通過してこのラウンドで棄権した組を0点の行で出す(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-')), PORT = 20400 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} })); } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], W = 'ワルツ', rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    await call('/api/admin/event', { parsed: { entries: rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })), meta: { competition: 'WD', category: 'プロ', section: 'ボールルーム' }, source: 't' } });
    const r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W], couples: rng(1, 12), required: 8, heats: [rng(1, 12)] }); const r1 = r.j.round.id;
    for (const j of J) await call('/api/submit', { type: 'check', roundId: r1, judge: j, dance: W, marks: rng(1, 8) });
    await call('/api/admin/round/close', {});
    ok((await raw('/api/admin/withdraw', { roundId: r1, no: 8, withdrawn: true })).status === 200, '8番を棄権にできる');
    // 第1次予選の結果表: 次のラウンドの棄権者は、従来どおり「通過した組が次で棄権」の行(wdIn の行は出ない)
    const wa = await page('/admin.html');
    ok(!wa.document.querySelector('#lastResult tr.wdin'), '第1次予選の結果表には wdIn の行は出ない(棄権の組は通過の行で表示)');
    wa.close();
    const r2 = await raw('/api/admin/round/start', { name: '第2次予選', type: 'check', dances: [W], couples: rng(1, 7), required: 4, heats: [rng(1, 7)] }); const rid2 = r2.j.round.id;
    ok(r2.status === 200 && !!rid2, '第2次予選は棄権を除く7組で開始: ' + r2.status);
    for (const j of J) await call('/api/submit', { type: 'check', roundId: rid2, judge: j, dance: W, marks: [1, 2, 3, 4] });
    await call('/api/admin/round/close', {});
    const w = await page('/admin.html'), d = w.document;
    const rows = [...d.querySelectorAll('#lastResult table.st tbody tr')], row8 = rows.find((tr) => tr.querySelector('td.no b') && tr.querySelector('td.no b').textContent === '8');
    ok(rows.length === 8, '結果表は参加7組+棄権1組の8行: ' + rows.length);
    ok(row8 && row8.classList.contains('wd') && /棄権\(全て0点\)/.test(row8.textContent), '8番の行がグレーで「棄権(全て0点)」');
    ok(row8 && /男8/.test(row8.textContent), '8番の氏名が出る');
    ok(row8 && row8 === rows[rows.length - 1], '棄権の行は表の最後');
    const tds = row8 ? [...row8.querySelectorAll('td')] : [];
    ok(tds.length >= 4 && tds[tds.length - 3].textContent.trim() === '0', '合計は0');
    ok(tds.length >= 4 && tds[tds.length - 2].textContent.trim() === '5', '順位はチェック0点の組と同じ(1+チェックのある組の数=5位): ' + (tds.length ? tds[tds.length - 2].textContent : ''));
    ok(row8 && !row8.querySelector('[data-act=wd]') && !row8.querySelector('[data-act=unwd]'), '棄権の行にボタンは付かない');
    ok(/8番は前のラウンドを通過しましたが.*0点.*繰り上げ/.test(d.getElementById('lastResult').textContent), '説明文が出る');
    const x = await call('/api/admin/status'); const res = (x.results || {})[rid2];
    ok(res && !(Object.keys(res.tally).map(Number).includes(8)) && !res.advance.includes(8), '集計・通過の計算には8番は入らない');
    // 棄権が無いラウンドでは出ない
    w.close();
  } catch (e) { fail++; console.log('例外:', e.stack || e); }
  srv.kill();
  console.log(`withdraw_admin_rows: 合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0);
})();
