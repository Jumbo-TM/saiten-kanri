'use strict';
// 印刷レイアウト(ヒート分け→チェック表・不通過グレー・＊・氏名既定オン・審査員5名/20名の自動切替・決勝の表)の試験(jsdom が必要)
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function scenario(nj, PORT) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-')), base = `http://localhost:${PORT}`;
  for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
  const J = Array.from({ length: nj }, (_, i) => String.fromCharCode(65 + i));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: J, event: null, entries: [], round: null, rounds: [] }));
  const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
  const call = async (p, b) => (await raw(p, b)).j;
  const page = async (url) => { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = () => {}; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; };
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  const tag = `[${nj}名] `;
  try {
    const D = ['ワルツ', 'タンゴ', 'ヴィニーズワルツ', 'スローフォックストロット', 'クイックステップ'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    await call('/api/admin/event', { parsed: { entries: rng(1, 22).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i })), meta: { competition: '試験大会', category: 'テスト', section: 'Standard' }, source: 't' } });
    const r1 = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: D, couples: rng(1, 22), required: 8, heats: [rng(1, 11), rng(12, 22)] }); const rid = r1.j.round.id;
    for (const j of J) for (const d of D) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: rng(1, 8) });
    const cl = await raw('/api/admin/round/close', {}); ok(cl.status === 200, tag + '予選終了');
    let w = await page('/print.html'); let doc = w.document, pg = doc.getElementById('page'), t = pg.textContent;
    ok(!/★/.test(t) && /＊/.test(t), tag + 'チェックは＊(★なし)');
    ok(doc.getElementById('chkNames').checked && /男1 \/ 女1/.test(t), tag + '氏名が既定で載る');
    ok(pg.querySelectorAll('.nums span').length === 0, tag + '通過者の背番号一覧は無い');
    const iHeat = pg.innerHTML.indexOf('hrow'), iTbl = pg.innerHTML.indexOf('class="st'); ok(iHeat > 0 && iHeat < iTbl, tag + 'ヒート分けがチェック表より上');
    ok(pg.querySelectorAll('.hrow').length === 1 && pg.querySelectorAll('.hnums span').length === 8, tag + '次ラウンドのヒート(8組・1ヒート)を1行で');
    const nTab = pg.querySelectorAll('table.st').length;
    if (nj <= 8) ok(nTab === 1 && !pg.querySelector('table.st.sp'), tag + '列数が少ない → 1つの表');
    else ok(nTab === 6 && pg.querySelectorAll('table.st.sp').length === 6, tag + '列数が多い → 種目ごと5表+総合: ' + nTab);
    ok(pg.querySelectorAll('tr.out').length >= (nj <= 8 ? 14 : 14 * 6), tag + '不通過の行がグレー(.out)');
    ok(!pg.querySelector('table.st tr.out td.pj') || [...pg.querySelectorAll('tr.out td.pj')].every((e) => e.textContent === ''), tag + '不通過に「P」は付かない');
    doc.getElementById('fmtSel').value = nj <= 8 ? 'split' : 'single'; doc.getElementById('fmtSel').dispatchEvent(new w.Event('change')); await sleep(700);
    ok(doc.getElementById('page').querySelectorAll('table.st.sp').length === (nj <= 8 ? 6 : 0), tag + '表の形式を手動で切替できる');
    doc.getElementById('chkNames').checked = false; doc.getElementById('chkNames').dispatchEvent(new w.Event('change')); await sleep(700);
    ok(!/男1 \/ 女1/.test(doc.getElementById('page').textContent), tag + '「氏名を載せる」を外すと消える'); w.close();
    // 決勝(順位法)
    for (const [i, nm] of [[0, '準決勝']]) { /* 準決勝は省略: 予選通過の8組で決勝へ */ }
    await call('/api/admin/decision', { roundId: rid, nodeId: rid, mode: 'all' }).catch(() => {});
    const r2 = await raw('/api/admin/round/start', { name: '決勝', type: 'rank', dances: D, couples: rng(1, 6) }); ok(r2.status === 200, tag + '決勝開始: ' + r2.status);
    const rid2 = r2.j.round && r2.j.round.id;
    for (const j of J) for (const d of D) { const ranks = {}; rng(1, 6).forEach((n, i) => (ranks[n] = i + 1)); await call('/api/submit', { type: 'rank', roundId: rid2, judge: j, dance: d, ranks }); }
    const c2 = await raw('/api/admin/round/close', {}); ok(c2.status === 200, tag + '決勝終了: ' + c2.status);
    w = await page('/print.html'); doc = w.document; pg = doc.getElementById('page');
    const nf = pg.querySelectorAll('table.st').length; t = pg.textContent;
    ok(/決勝/.test(t) && /男1 \/ 女1/.test(t), tag + '決勝の結果が出る(氏名あり)');
    if (nj * 6 <= 40 && nj <= 5) ok(nf === 1, tag + '決勝: 1つの表 ' + nf); else ok(nf === 6, tag + '決勝: 種目ごと5表+総合 ' + nf);
    ok(pg.querySelectorAll('table.st')[nf - 1].textContent.indexOf('順位') >= 0, tag + '総合結果の表がある');
    w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); fs.rmSync(tmp, { recursive: true, force: true });
}
(async () => { await scenario(5, 19700 + Math.floor(Math.random() * 40)); await scenario(20, 19750 + Math.floor(Math.random() * 40)); console.log(`合格 ${pass} / 不合格 ${fail}`); process.exit(fail ? 1 : 0); })();
