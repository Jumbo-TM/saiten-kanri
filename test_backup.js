'use strict';
// バックアップ・印刷ページの通し試験。一時フォルダにコピーして実行するので、本番の state.json / data には触れない。
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-')), bkdir = path.join(tmp, 'nas', 'scoring'), PORT = 18080 + Math.floor(Math.random() * 500);
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: ['A', 'B', 'C', 'D', 'E'], event: null, entries: [], round: null, rounds: [] }));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, b) => { const r = await fetch(`http://localhost:${PORT}${p}`, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) });
  await sleep(800);
  try {
    let s = (await call('/api/admin/status')).j;
    ok(s.backup && s.backup.dir === '', '未設定の状態');
    const entries = []; for (let i = 1; i <= 8; i++) entries.push({ no: i, reg: 'R' + i, male: 'M' + i, female: 'F' + i });
    await call('/api/admin/event', { parsed: { entries, meta: { competition: '試験大会', category: 'テスト部門', section: 'Standard' }, source: 't' } });
    // 設定: 書き込めない場所はエラー
    const blocker = path.join(tmp, 'afile'); fs.writeFileSync(blocker, 'x');
    let r = await call('/api/admin/backup/config', { dir: path.join(blocker, 'sub') });
    ok(r.status === 400 && /書き込めません/.test(r.j.error), '書き込めない先は拒否');
    // 正常な設定(引用符つきでも通る)
    r = await call('/api/admin/backup/config', { dir: '"' + bkdir + '"' });
    ok(r.status === 200 && r.j.backup.dir === bkdir && r.j.backup.lastOkAt && !r.j.backup.lastError, '設定して即バックアップ');
    ok(fs.existsSync(path.join(bkdir, 'latest', 'state.json')), 'latest/state.json');
    ok(JSON.parse(fs.readFileSync(path.join(bkdir, 'latest', 'state.json'), 'utf8')).sections[0].entries.length === 8, '内容が一致');
    // 予選→提出→終了
    await call('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6, 7, 8], required: 4, heats: [[1, 2, 3, 4], [5, 6, 7, 8]] });
    const sets = { A: [1, 2, 3, 5], B: [1, 2, 4, 5], C: [1, 3, 4, 6], D: [2, 3, 4, 7], E: [1, 2, 3, 4] };
    const rid = (await call('/api/admin/status')).j.round.id;
    for (const j of Object.keys(sets)) for (const d of ['ワルツ', 'タンゴ']) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: sets[j] });
    await sleep(3600); // 変更後の自動バックアップ待ち
    const sub = JSON.parse(fs.readFileSync(path.join(bkdir, 'latest', 'submissions.json'), 'utf8'));
    ok(Object.keys(sub).length === 10, '提出10件がNAS側にもある: ' + Object.keys(sub).length);
    ok(fs.existsSync(path.join(bkdir, 'latest', 'log.jsonl')), 'log.jsonl');
    await call('/api/admin/round/close', {});
    await sleep(3600);
    const hist = fs.readdirSync(path.join(bkdir, 'history'));
    ok(hist.length >= 2, '節目の履歴が残る: ' + hist.length);
    const st = JSON.parse(fs.readFileSync(path.join(bkdir, 'latest', 'state.json'), 'utf8'));
    ok(st.sections[0].rounds.length === 1 && st.sections[0].round === null, '終了済みラウンドが反映(セクション形式)');
    ok(!fs.readdirSync(path.join(bkdir, 'latest')).some((f) => f.endsWith('.tmp')), '一時ファイルが残らない');
    // NAS切断(フォルダが消える/書けない)→ 失敗表示→復旧
    fs.rmSync(bkdir, { recursive: true, force: true }); fs.writeFileSync(bkdir.replace(/scoring$/, 'x'), ''); // nas/scoring を消す
    fs.rmSync(path.join(tmp, 'nas'), { recursive: true, force: true }); fs.writeFileSync(path.join(tmp, 'nas'), 'blocked'); // nas をファイルにして作成不能にする
    await call('/api/admin/judges', { judges: ['A', 'B', 'C', 'D', 'E'] }); // 変更を発生させる
    await sleep(3600);
    s = (await call('/api/admin/status')).j;
    ok(s.backup.lastError, 'NAS不通でエラー表示: ' + s.backup.lastError);
    ok((await call('/api/admin/status')).status === 200, 'NAS不通でも運営APIは動く');
    r = await call('/api/submit', { type: 'check', roundId: 'zzz', judge: 'A', dance: 'ワルツ', marks: [] });
    ok(r.status === 409, 'NAS不通でも審査員APIは動く');
    fs.rmSync(path.join(tmp, 'nas'), { force: true });
    await sleep(3800);
    s = (await call('/api/admin/status')).j;
    ok(!s.backup.lastError && s.backup.lastOkAt, '復旧後は自動で保存し直す');
    ok(fs.existsSync(path.join(bkdir, 'latest', 'submissions.json')), '復旧後のファイル');
    // 無効化
    r = await call('/api/admin/backup/config', { dir: '' });
    ok(r.j.backup.dir === '', '空欄で無効化');
    r = await call('/api/admin/backup/now', {}); ok(r.status === 400, '未設定で「今すぐ」はエラー');
    // 設定の永続化
    await call('/api/admin/backup/config', { dir: bkdir });
    ok(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'config.json'), 'utf8')).backupDir === bkdir, 'config.json に保存');
    // 印刷ページの配信
    const pr = await fetch(`http://localhost:${PORT}/print.html`); ok(pr.status === 200 && /結果の印刷/.test(await pr.text()), 'print.html を配信');
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
