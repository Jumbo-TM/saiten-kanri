'use strict';
// 総合成績の画面の試験(jsdom が必要): 運営画面の「最終結果」タブ・欠場ボタン・分岐ダイアログの最初のラウンド名 / 印刷ページの最終結果
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ou-')), PORT = 19900 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url, pre) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = () => true; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; w.open = (u) => { w._opened = u; }; if (pre) pre(w); } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), W = 'ワルツ', T = 'タンゴ';
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 14).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC20261109', category: 'プロフェッショナル', section: 'ボールルーム' }, source: 't' } });
    // --- 欠場ボタン(開始前の運営画面) ---
    let w = await page('/admin.html'); w.document.querySelector('nav button[data-t=entry]').click(); await sleep(300);
    let btn = w.document.querySelector('#entTbl [data-abs="14"]'); ok(!!btn && btn.type === 'checkbox' && !btn.checked && /欠場/.test(w.document.querySelector('#entTbl thead').textContent), '出場者表に「欠場」列とスイッチ(チェックボックス)');
    btn.click(); await sleep(700);
    ok((await call('/api/admin/status')).entries.find((e) => e.no === 14).absent === true && w.document.querySelector('#entTbl [data-abs="14"]').checked === true && /欠場/.test(w.document.querySelector('#entTbl tbody').textContent), 'スイッチを入れると欠場になる'); w.close();
    // --- 親→分岐 ---
    let r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 13), required: 8, heats: [rng(1, 13)] }); const rid = r.j.round.id;
    for (const j of J) for (const d of [W, T]) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: rng(1, 8) });
    await call('/api/admin/round/close', {}); await call('/api/admin/branch/flag', { roundId: rid, on: true });
    w = await page('/admin.html'); w.document.querySelector('#lastResult [data-act=bopen]').click(); await sleep(300);
    let mb = w.document.getElementById('mB');
    ok(mb.querySelectorAll('input[data-fr]').length === 3 && /準々決勝/.test(mb.textContent) && /最終予選/.test(mb.textContent), '分岐ダイアログ: 最初のラウンド名を選べる(準々決勝・最終予選・準決勝)');
    ok(mb.querySelectorAll('input[data-d]').length === 5, '分岐ダイアログ: 初期は5種目すべて選択');
    for (const d of ['ヴィニーズワルツ', 'スローフォックストロット', 'クイックステップ']) { const i = w.document.querySelector(`#mB input[data-d="${d}"]`); i.checked = false; i.dispatchEvent(new w.Event('change')); await sleep(100); }
    mb = w.document.getElementById('mB'); ok(mb.querySelectorAll('input[data-d]:checked').length === 2, 'V・F・Q を外して W・T だけにする');
    mb.querySelector('input[data-fr="最終予選"]').click(); mb.querySelector('input[data-fr="最終予選"]').dispatchEvent(new w.Event('change')); await sleep(200);
    ok(/最終予選/.test(w.document.getElementById('mB').querySelector('table.t tbody').textContent), '選ぶと「作られる子の競技会」の表に反映');
    [...w.document.querySelectorAll('#mBtn button')].find((b) => /分岐する/.test(b.textContent)).click(); await sleep(900);
    const st = await call('/api/admin/status'); ok(st.branchOut && st.branchOut.firstRound === '最終予選', '選んだ名前で分岐された: ' + (st.branchOut && st.branchOut.firstRound));
    const kids = st.sections.filter((x) => x.branch);
    // --- 子を最後まで進める ---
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
    // --- 運営画面: 最終結果タブ(待機中) ---
    w = await page('/admin.html'); w.document.querySelector('#subTabs [data-sec="s1"]').click(); await sleep(900);
    const tab = w.document.querySelector('#subTabs [data-ov]'); ok(!!tab && /最終結果/.test(tab.textContent), '親の小タブに「最終結果」');
    tab.click(); await sleep(400);
    ok(/集計待ち/.test(w.document.getElementById('overallCard').textContent) && /決勝が終わっていません/.test(w.document.getElementById('overallCard').textContent) && w.document.getElementById('branchCard').style.display === 'none', '決勝が終わるまでは「集計待ち」+ 理由。他のカードは隠れる');
    await play(kids[0], W, [1, 2, 3, 4]); await play(kids[1], T, [2, 1, 3, 4]); await sleep(4500);
    const oc = w.document.getElementById('overallCard'); ok(/最終結果/.test(oc.textContent) && oc.querySelectorAll('table.st tbody tr').length === 14, '全種目が終わると表が出る(14行: 欠場を含む): ' + oc.querySelectorAll('table.st tbody tr').length);
    const rows = [...oc.querySelectorAll('table.st tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
    ok(rows[0][0] === '1' && rows[1][0] === '1' && rows[2][0] === '3' && rows[0][3] === '第1位' && rows[0][6] === '第1位', '同順位(1・1・3)と、決勝の欄は「第1位」: ' + JSON.stringify(rows[0]));
    ok(rows[4][3] === '終予選' && rows[8][3] === '1予選' && rows[8][6] === '準決勝', '落ちた組は総合PDFの書き方(終予選・1予選)、9位の総合成績は「準決勝」: ' + JSON.stringify(rows[8]));
    ok(rows[13][0] === '14' && rows[13][3] === '欠　場' && rows[13][1] === '14', '欠場は最後・出場13組の次の14位');
    oc.querySelector('select[data-ovo=abbr]').value = 'abbr'; oc.querySelector('select[data-ovo=abbr]').dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(200);
    ok(w.document.querySelectorAll('#overallCard table.st tbody tr')[4].children[3].textContent === '終予選' && w.document.querySelectorAll('#overallCard table.st tbody tr')[8].children[3].textContent === '1予選', '略称に切替(終予選・1予選)');
    oc.querySelector('select[data-ovo=range]').value = '12'; oc.querySelector('select[data-ovo=range]').dispatchEvent(new w.Event('change', { bubbles: true })); await sleep(200);
    ok(w.document.querySelectorAll('#overallCard table.st tbody tr').length === 13, '上位12位まで: 12位以内は全員(9位が5組同点で13組)・欠場は出ない: ' + w.document.querySelectorAll('#overallCard table.st tbody tr').length);
    w.document.querySelector('#overallCard [data-ovprint]').click(); ok(/print\.html\?rid=overall&sec=s1/.test(w._opened || ''), '印刷ボタンは print.html の最終結果を開く: ' + w._opened);
    w.document.querySelector('#subTabs .sbt.par').click(); await sleep(300); ok(w.document.getElementById('overallCard').innerHTML === '' && w.document.getElementById('branchCard').style.display !== 'none', '「親」に戻ると通常の画面');
    w.close();
    // --- 印刷ページ ---
    w = await page('/print.html?sec=s1&rid=overall'); let doc = w.document, pg = doc.getElementById('page');
    ok(doc.getElementById('sel').value === 'overall' && /最終結果/.test(pg.textContent) && pg.querySelectorAll('table.st tbody tr').length === 14, '印刷: 最終結果の表(14行)');
    ok(doc.getElementById('ovCtl1').style.display !== 'none' && doc.getElementById('ovCtl2').style.display !== 'none', '印刷: 範囲・種目の欄の選択が出る');
    ok(doc.getElementById('fileName').value === '20261109_Pro_ボールルーム_最終結果', '印刷: ファイル名「日付_部門_区分_最終結果」: ' + doc.getElementById('fileName').value);
    const hd = [...pg.querySelectorAll('thead th')].map((x) => x.textContent.replace(/\s+/g, '')).join('|'); ok(/順位\|背番号\|氏名\|W/.test(hd) && /合計\|総合成績/.test(hd), '印刷: 見出し(順位|背番号|氏名|種目|合計|総合成績): ' + hd);
    const prow = [...pg.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
    ok(prow[0][0].startsWith('1') && prow[0][0].includes('同点') && prow[2][0] === '3' && prow[8][prow[8].length - 1] === '準決勝' && prow[13][3] === '欠　場', '印刷: 同点・3位・9位=準決勝・欠場');
    doc.getElementById('ovAbbr').value = 'abbr'; doc.getElementById('ovAbbr').dispatchEvent(new w.Event('change')); await sleep(700);
    ok([...doc.querySelectorAll('#page tbody tr')][4].children[3].textContent === '終予選', '印刷: 略称');
    doc.getElementById('ovRange').value = '12'; doc.getElementById('ovRange').dispatchEvent(new w.Event('change')); await sleep(700);
    ok(doc.querySelectorAll('#page tbody tr').length === 13, '印刷: 上位12位まで(同点は全員・欠場は除く)');
    doc.getElementById('chkNames').checked = false; doc.getElementById('chkNames').dispatchEvent(new w.Event('change')); await sleep(700);
    ok(!/男1 \/ 女1/.test(doc.getElementById('page').textContent), '印刷: 氏名を外せる');
    doc.querySelector('input[name=mode][value=admin]').click(); await sleep(900);
    ok(doc.querySelectorAll('#page tbody .tg').length > 0 && /_運営控え$/.test(doc.getElementById('fileName').value), '印刷: 運営控えは成績点つき・ファイル名が変わる');
    w.close();
    // 分岐していない通常のセクションの印刷ページには「最終結果」の選択肢が出ない
    await call('/api/admin/section/add', {}); const s9 = (await call('/api/admin/status')).sections.slice(-1)[0].id;
    await call('/api/admin/event', { sectionId: s9, parsed: { entries: entries.slice(0, 4), meta: { competition: 'X', category: 'シニア', section: 'ラテン' }, source: 't' } });
    w = await page('/print.html?sec=' + s9); ok(![...w.document.getElementById('sel').options].some((o) => o.value === 'overall'), '通常のセクションに最終結果の選択肢はない'); w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
