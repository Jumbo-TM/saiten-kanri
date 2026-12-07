'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-')), PORT = 19000 + Math.floor(Math.random() * 500), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, b) => (await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
async function page(url, after) {
  const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => console.log('alert', m); w.matchMedia = () => ({ matches: false }); } });
  await sleep(700); if (after) { await after(dom.window); await sleep(500); } const w = dom.window; return w;
}
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });
    let w = await page('/print.html'); ok(/終了したラウンドがありません/.test(w.document.body.textContent), '終了ラウンドなしの表示'); w.close();
    // 予選
    await call('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    let rid = (await call('/api/admin/status')).round.id;
    const sets = { A: [1, 2, 3, 4], B: [1, 2, 3, 4], C: [1, 2, 3, 5], D: [1, 2, 4, 6], E: [1, 2, 3, 4] };
    for (const j in sets) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: sets[j] });
    await call('/api/admin/round/close', {});
    w = await page('/print.html'); let t = w.document.getElementById('page').textContent;
    ok(/試験大会/.test(t) && /第1次予選/.test(t) && /通過 4 組/.test(t), '予選: 見出しと通過組数');
    ok(w.document.querySelectorAll('.hnums span').length === 4 && w.document.querySelectorAll('.nums span').length === 0 && /男1 \/ 女1/.test(t), '予選: 次ラウンドのヒート分け(背番号)とチェック表の氏名');
    ok(/チェック表/.test(t) && w.document.querySelectorAll('table.st').length === 1 && !/★/.test(t) && /＊/.test(t), '掲示用にもチェック表(＊)が出る');
    ok(/第1次予選 通過者/.test(t) && !/暫定/.test(t), '予選: 見出し「通過者」/ 未提出なしなら警告は出ない');
    w.document.getElementById('chkNames').click(); await sleep(700);
    ok(!/男1 \/ 女1/.test(w.document.getElementById('page').textContent) && w.document.querySelectorAll('.hnums span').length === 4, '予選: 氏名を外してもヒート分けの番号は出る');
    w.document.getElementById('chkNames').click(); await sleep(700);
    w.document.querySelector('input[name=mode][value=admin]').click(); await sleep(700); t = w.document.getElementById('page').textContent;
    ok(/チェック表/.test(t) && /通過予定 4組/.test(t) && w.document.querySelectorAll('table.st td.on').length === 40 && /仕切点数 = /.test(t), '運営控えに星印のチェック表: ' + w.document.querySelectorAll('table.st td.on').length);
    w.close();
    // 決勝
    await call('/api/admin/round/start', { name: '決勝', type: 'rank', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4] });
    rid = (await call('/api/admin/status')).round.id;
    const order = { A: [1, 2, 3, 4], B: [1, 2, 4, 3], C: [2, 1, 3, 4], D: [1, 3, 2, 4], E: [1, 2, 3, 4] };
    for (const j in order) for (const d of ['ワルツ', 'タンゴ']) { const ranks = {}; order[j].forEach((no, i) => (ranks[no] = i + 1)); await call('/api/submit', { type: 'rank', roundId: rid, judge: j, dance: d, ranks }); }
    await call('/api/admin/round/close', {});
    w = await page('/print.html'); t = w.document.getElementById('page').textContent;
    ok(/決勝/.test(t) && w.document.querySelectorAll('#page tbody tr').length === 4, '決勝: 4行の順位表(最新ラウンドに自動切替)');
    const first = w.document.querySelector('#page tbody tr'); ok(first.children[0].textContent.startsWith('1') && first.children[1].textContent === '1', '1位は1番');
    ok(!/審査員ごとの順位/.test(t), '掲示用では審査員別なし');
    // ③掲示用の様式: 見出し・氏名・種目別の順位(総合成績表)
    ok(/決勝 結果/.test(t) && /男1 \/ 女1/.test(t), '決勝: 見出し「決勝 結果」と氏名');
    ok(w.document.querySelectorAll('table.st').length === 1 && w.document.querySelectorAll('#page thead th').length === 6 + 12 && /W=ワルツ/.test(t) && /合計/.test(t), '決勝(掲示用): 種目ごとの審査員の順位・種目順位・合計(略称つき)');
    w.document.getElementById('chkNames').click(); await sleep(700); t = w.document.getElementById('page').textContent;
    ok(!/男1 \/ 女1/.test(t), '「氏名を載せる」を外すと氏名が消える');
    w.document.getElementById('chkNames').click(); const fs0 = w.document.getElementById('fmtSel'); fs0.value = 'split'; fs0.dispatchEvent(new w.Event('change')); await sleep(700);
ok(w.document.querySelectorAll('#page table.st.sp').length === 3, '「表の形式」を種目ごとにすると、種目別2表+総合の3表');
fs0.value = 'auto'; fs0.dispatchEvent(new w.Event('change')); await sleep(700);
ok(w.document.querySelectorAll('#page table.st').length === 1 && !/審査員ごとの順位/.test(w.document.getElementById('page').textContent), '自動に戻すと1つの表');
w.document.getElementById('sel').value = (await call('/api/admin/status')).rounds[0].id; w.document.getElementById('sel').onchange(); await sleep(900);
    ok(/第1次予選/.test(w.document.getElementById('page').textContent), 'ラウンド切替');
    w.close();
    // 運営画面: 印刷ボタン・バックアップタブ
    w = await page('/admin.html', async (w) => { w.document.querySelector('nav button[data-t=hist]').click(); });
    ok(w.document.querySelectorAll('[data-act=print]').length === 3, '履歴の各結果に印刷ボタン: ' + w.document.querySelectorAll('[data-act=print]').length + ' / ' + w.document.querySelectorAll('details.res').length);
    w.document.querySelector('nav button[data-t=backup]').click(); await sleep(300);
    ok(!w.document.getElementById('t-backup').classList.contains('hide') && /未設定/.test(w.document.getElementById('bkStat').textContent), 'バックアップタブ(未設定の案内)');
    ok(/バックアップ未設定/.test(w.document.getElementById('conn').textContent), 'ヘッダーにバックアップ状態');
    const bkd = path.join(tmp, 'nas');
    w.document.getElementById('bkIn').value = bkd; w.document.getElementById('bkSave').click(); await sleep(1200);
    ok(/最後に保存できた時刻/.test(w.document.getElementById('bkStat').textContent), '設定後に成功表示: ' + w.document.getElementById('bkStat').textContent.slice(0, 60));
    w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
