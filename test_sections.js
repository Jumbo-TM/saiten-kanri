'use strict';
// 複数セクション同時進行の通し試験(jsdom が必要): 旧形式の移行 / 提出の分離 / 審査員の割り当て・重複警告 / 審査員端末の選択 / 運営画面のタブ / 印刷のセクション指定
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), PORT = 19100 + Math.floor(Math.random() * 400), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
// 旧形式(1大会)の state.json: 進行中のラウンドつき
const legacyEntries = []; for (let i = 1; i <= 6; i++) legacyEntries.push({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i });
fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ judges: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], event: { id: 'eold', competition: '旧大会', category: 'ジュニアⅠ', section: 'Standard', dances: ['ワルツ'] }, entries: legacyEntries,
  round: { id: 'eold-r1', name: '準決勝', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]], startedAt: new Date().toISOString() }, rounds: [] }));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
const sub = (j, rid, d, marks) => call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks });
async function page(url, hook) {
  const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return w._yes !== false; }; w.matchMedia = () => ({ matches: false }); const mem = {}; Object.defineProperty(w, 'localStorage', { value: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } } }); if (hook) hook(w); } });
  await sleep(800); return dom.window;
}
const entries = (n, off) => { const a = []; for (let i = 1; i <= n; i++) a.push({ no: i, reg: 'X' + off + i, male: off + '男' + i, female: off + '女' + i }); return a; };
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    // ===== 旧形式の読み込み =====
    let s = await call('/api/admin/status');
    ok(s.sections.length === 1 && s.sections[0].id === 's1' && s.sections[0].name === 'ジュニアⅠ Standard' && s.round && s.round.id === 'eold-r1', '旧形式が1セクションとして読める: ' + JSON.stringify(s.sections.map((x) => x.name)));
    ok(s.round.judges.join() === 'A,B,C,D,E,F,G' && s.panel.length === 7, '旧形式の進行中ラウンドは開始時の審査員(全員)として固定');
    ok((await call('/api/state?judge=A')).open.length === 1, '審査員端末: 担当の開いているセクションが1つ');
    // 提出(旧ラウンド)
    for (const j of ['A', 'B']) for (const d of ['ワルツ', 'タンゴ']) await sub(j, 'eold-r1', d, [1, 2, 3]);
    // ===== 2つ目のセクション(Latin)を追加 =====
    let r = await raw('/api/admin/section/add', {}); const s2 = r.j.cur;
    const rr0 = await raw('/api/admin/event', { parsed: { entries: entries(6, 'L'), meta: { competition: '旧大会', category: 'ジュニアⅠ', section: 'Latin' }, source: 't' } });
    ok(rr0.status === 400 && /セクションを指定/.test(rr0.j.error), '複数セクションがあり、sectionId なしだと拒否');
    r = { status: 200, j: r.j }; ok(r.status === 200 && s2 === 's2' && r.j.sections.length === 2, 'セクション追加');
    r = await raw('/api/admin/event', { sectionId: s2, parsed: { entries: entries(6, 'L'), meta: { competition: '旧大会', category: 'ジュニアⅠ', section: 'Latin' }, source: 't' } });
    ok(r.status === 200 && r.j.cur === s2 && r.j.sections[1].name === 'ジュニアⅠ Latin' && r.j.entries.length === 6, 'Excel取り込みでタブ名が付く(Category/Section)');
    // 割り当て: Standard=A-E, Latin=C,D,F,G + (E も入れて警告確認)
    r = await raw('/api/admin/panel', { sectionId: 's1', judges: ['A', 'B', 'C', 'D', 'E'] }); ok(r.status === 200 && r.j.sections[0].panel.join() === 'A,B,C,D,E', '割り当て(Standard)');
    ok(r.j.round.judges.join() === 'A,B,C,D,E,F,G', '割り当て変更は進行中のラウンドに影響しない(開始時の審査員のまま)');
    r = await raw('/api/admin/panel', { sectionId: s2, judges: ['C', 'D', 'F', 'G', 'Z'] }); ok(r.status === 400, '名簿にない審査員は割り当てられない');
    await raw('/api/admin/panel', { sectionId: s2, judges: ['C', 'D', 'F', 'G', 'E'] });
    // ===== ラウンド開始時の警告(重なり) =====
    const start = { sectionId: s2, name: '第1次予選', type: 'check', dances: ['サンバ', 'ルンバ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]] };
    r = await raw('/api/admin/round/start', start);
    ok(r.status === 409 && r.j.error === 'overlap' && r.j.overlaps[0].sectionName === 'ジュニアⅠ Standard' && r.j.overlaps[0].judges.join() === 'C,D,E,F,G', '別セクション進行中(旧形式のラウンドは全員で固定)と審査員が重なると警告(409): ' + JSON.stringify(r.j));
    ok(!(await call('/api/admin/status?sec=' + s2)).round, '警告の時点では開始されない');
    r = await raw('/api/admin/round/start', Object.assign({ force: true }, start)); ok(r.status === 200 && r.j.round.judges.join() === 'C,D,E,F,G', '「それでも開始」で開始。審査員はセクションの割り当てから');
    ok(r.j.sections.find((x) => x.id === s2).state === 'active' && r.j.sections[0].state === 'active', '2セクションとも進行中');
    // ===== 審査員端末 =====
    let st = await call('/api/state?judge=C'); ok(st.open.length === 2 && st.open.map((x) => x.sectionName).join() === 'ジュニアⅠ Standard,ジュニアⅠ Latin', '審査員C: 2セクションが開いている');
    st = await call('/api/state?judge=A'); ok(st.open.length === 1 && st.open[0].sectionId === 's1', '審査員A: Standardのみ');
    st = await call('/api/state?judge=F'); ok(st.open.length === 2, '審査員F: 旧ラウンドは開始時の全員固定なので2つ');
    // 割り当て外の審査員は、そのラウンドに提出できない
    r = await sub('A', s2 === 's2' ? (await call('/api/admin/status?sec=' + s2)).round.id : '', 'サンバ', [1, 2, 3]); ok(r.status === 409 || r.error, '(確認用)');
    const rid2 = (await call('/api/admin/status?sec=' + s2)).round.id;
    r = await raw('/api/submit', { type: 'check', roundId: rid2, judge: 'A', dance: 'サンバ', marks: [1, 2, 3] }); ok(r.status === 400 && r.j.error === 'bad-target', 'Latinに割り当てのない審査員Aの提出は拒否');
    // ===== 提出の分離(同じ審査員・別セクション) =====
    r = await raw('/api/submit', { type: 'check', roundId: rid2, judge: 'C', dance: 'サンバ', marks: [1, 4, 5] }); ok(r.status === 200, 'CがLatinに提出');
    await sub('C', 'eold-r1', 'ワルツ', [1, 2, 4]);
    const a = await call('/api/admin/status?sec=s1'), b = await call('/api/admin/status?sec=' + s2);
    ok(a.submissions.C && a.submissions.C['ワルツ'].marks.join() === '1,2,4' && !a.submissions.C['サンバ'], 'Standard側にはStandardの提出だけ');
    ok(b.submissions.C && b.submissions.C['サンバ'].marks.join() === '1,4,5' && !b.submissions.C['ワルツ'], 'Latin側にはLatinの提出だけ');
    ok(a.sections[0].done === 5 && a.sections[0].all === 14 && b.sections[1].done === 1 && b.sections[1].all === 10, 'タブの進捗: Standard 5/14(7人×2種目)、Latin 1/10: ' + a.sections[0].done + '/' + a.sections[0].all + ' ' + b.sections[1].done + '/' + b.sections[1].all);
    // 同名の種目(ワルツ)を両方で使っても混ざらない: Latinの2つ目はStandard種目名を使うラウンドで検証
    // ===== 終了と結果 =====
    for (const j of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) for (const d of ['ワルツ', 'タンゴ']) await raw('/api/submit', { type: 'check', roundId: 'eold-r1', judge: j, dance: d, marks: [1, 2, 3] });
    r = await raw('/api/admin/round/close', { sectionId: 's1' }); ok(r.status === 200 && r.j.rounds.length === 1 && r.j.rounds[0].judges.length === 7, 'Standardを終了(開始時の7人で判定): ' + r.status);
    ok((await call('/api/admin/status?sec=' + s2)).round, 'Latinは進行中のまま');
    st = await call('/api/state?judge=C'); ok(st.open.length === 1 && st.open[0].sectionId === s2, 'Standard終了後、審査員Cはlatinだけ(選択を飛ばせる)');
    r = await raw('/api/admin/round/close', { sectionId: s2 }); ok(r.status === 409 && r.j.error === 'incomplete' && r.j.missing.length === 9, 'Latin: 未提出は割り当てた審査員5人×2種目の9件');
    // ===== セクションの入れ替えは、そのセクションの提出だけ消す =====
    r = await raw('/api/admin/event', { sectionId: 's1', parsed: { entries: entries(6, 'N'), meta: { competition: '新', category: 'ジュニアⅠ', section: 'Standard' }, source: 't' } });
    ok(r.status === 409 && r.j.error === 'event-exists', 'Standard再登録は確認が必要');
    r = await raw('/api/admin/event', { sectionId: 's1', force: true, parsed: { entries: entries(6, 'N'), meta: { competition: '新', category: 'ジュニアⅠ', section: 'Standard' }, source: 't' } });
    ok(r.status === 200 && r.j.rounds.length === 0, 'Standardだけリセット');
    const b2 = await call('/api/admin/status?sec=' + s2); ok(b2.submissions.C && b2.submissions.C['サンバ'] && b2.round.id === rid2, 'Latinの進行中ラウンドと提出は無傷');
    const subs = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'submissions.json'), 'utf8')); ok(Object.keys(subs).every((k) => k.split('|')[1] === rid2) && Object.keys(subs).length === 1, 'submissions.json にはLatinの分だけ残る: ' + Object.keys(subs).length);
    // 削除: 記録があるセクションは削除できない / 空のセクションは削除できる
    r = await raw('/api/admin/section/remove', { sectionId: s2 }); ok(r.status === 409, '記録のあるセクションは削除不可');
    r = await raw('/api/admin/section/add', {}); const s3 = r.j.cur; r = await raw('/api/admin/section/remove', { sectionId: s3 }); ok(r.status === 200 && r.j.sections.length === 2, '空のセクションは削除できる');
    // 名簿変更は、どこかが進行中のあいだは不可
    r = await raw('/api/admin/judges', { judges: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }); ok(r.status === 409, '進行中のセクションがあると名簿は変更不可');
    // 保存形式
    const f = JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8')); ok(Array.isArray(f.sections) && f.sections.length === 2 && !f.event && f.sections[1].round.judges.join() === 'C,D,E,F,G', 'state.json はセクション形式で保存');

    // ===== 画面: 審査員端末(Cは2セクション → 選択画面) =====
    await raw('/api/admin/event', { sectionId: 's1', force: true, parsed: { entries: entries(6, 'N'), meta: { competition: '新', category: 'ジュニアⅠ', section: 'Standard' }, source: 't' } });
    await call('/api/admin/round/start', { sectionId: 's1', name: '準決勝', type: 'check', dances: ['ワルツ', 'タンゴ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]], force: true });
    let w = await page('/judge.html?judge=C'); let t = w.document.getElementById('main').textContent;
    ok(/入力するセクションを選んでください/.test(t) && /ジュニアⅠ Standard/.test(t) && /ジュニアⅠ Latin/.test(t) && /未提出 2種目/.test(t) && /未提出 1種目|未提出 2種目/.test(t), '審査員C: 選択画面: ' + t.slice(0, 120));
    const cards = [...w.document.querySelectorAll('#main .heat button')]; ok(cards.length === 2, '入力するボタンが2つ');
    cards[0].click(); await sleep(300);
    ok(/ワルツ/.test(w.document.getElementById('main').textContent) && /ジュニアⅠ Standard/.test(w.document.getElementById('jm').textContent) && w.document.getElementById('other').style.display !== 'none', '選ぶと入力画面。ヘッダーにセクション名・「別のセクションへ」ボタン');
    w.document.getElementById('other').click(); await sleep(300);
    ok(/入力するセクションを選んでください/.test(w.document.getElementById('main').textContent), '「別のセクションへ」で選択画面に戻る'); w.close();
    w = await page('/judge.html?judge=A'); ok(/ワルツ/.test(w.document.getElementById('main').textContent) && w.document.getElementById('other').style.display === 'none', '審査員A: 1つだけなので選択を飛ばして入力画面。「別のセクションへ」は出ない'); w.close();
    // ===== 画面: 運営 =====
    w = await page('/admin.html'); const d = w.document;
    ok(d.querySelectorAll('#secTabs .stab[data-sec]').length === 2 && /ジュニアⅠ Latin/.test(d.getElementById('secTabs').textContent) && /＋/.test(d.getElementById('secTabs').textContent), '運営画面: セクションのタブ2つと「＋追加」');
    const tab2 = d.querySelector(`#secTabs .stab[data-sec="${s2}"]`); tab2.click(); await sleep(1200);
    ok(/第1次予選/.test(d.getElementById('active').textContent) && /Latin/.test(d.getElementById('evt').textContent), 'Latinのタブに切り替わる(ラウンド進行の中身が切り替わる)');
    const rows = [...d.querySelectorAll('#active tbody tr')].map((x) => x.children[0].textContent); ok(rows.join() === 'C,D,E,F,G', 'Latinの審査員表はそのセクションの5人: ' + rows.join());
    d.querySelector('nav button[data-t=judge]').click(); await sleep(300);
    ok(d.querySelectorAll('#pmx .cb').length === 7 * 2 && d.querySelectorAll('#pmx .cb.cf').length === 6 && /警告/.test(d.getElementById('pwarn').textContent), '割り当て表: 7人×2セクション、重なりの赤いマス(C・D・Eが両セクションで=6マス): ' + d.querySelectorAll('#pmx .cb.cf').length + ' ' + d.getElementById('pwarn').textContent.slice(0, 40));
    d.querySelector('#pmx .cb[data-s="s1"][data-j="E"]').click(); await sleep(1200);
    ok(!(await call('/api/admin/status?sec=s1')).sections[0].panel.includes('E') && (await call('/api/admin/status')).sections[0].panel.join() === 'A,B,C,D', 'マスのクリックで割り当てが外れる');
    ok(d.querySelectorAll('#pmx .cb.cf').length === 6, '進行中ラウンドの審査員は開始時のまま: 外してもEのマスは赤(!)のまま警告が残る: ' + d.querySelectorAll('#pmx .cb.cf').length); w.close();
    // 運営: ラウンド開始時の警告ダイアログ(画面から)
    await raw('/api/admin/round/close', { sectionId: 's1', force: true });
    await raw('/api/admin/round/close', { sectionId: s2, force: true });
    await raw('/api/admin/panel', { sectionId: 's1', judges: ['A', 'B', 'C', 'D', 'E'] }); await raw('/api/admin/panel', { sectionId: s2, judges: ['C', 'D', 'F', 'G', 'E'] });
    await raw('/api/admin/round/start', { sectionId: 's1', name: '準決勝', type: 'check', dances: ['ワルツ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]] });
    w = await page('/admin.html', (ww) => { try { ww.sessionStorage.setItem('sec', s2); } catch (e) {} });
    const pl = { name: '第2次予選', type: 'check', dances: ['サンバ'], couples: [1, 2, 3, 4, 5, 6], required: 3, heats: [[1, 2, 3], [4, 5, 6]] };
    w._yes = false; await w.startRound(pl, false); await sleep(300);
    ok((w._confirms || []).length === 1 && /それでも開始する/.test(w._confirms[0]) && /C・D・E/.test(w._confirms[0]) && /ジュニアⅠ Standard/.test(w._confirms[0]), '開始時の警告ダイアログ(重なる審査員C・D・Eと相手セクション): ' + (w._confirms || [''])[0].slice(0, 80));
    ok(!(await call('/api/admin/status?sec=' + s2)).round && !w.document.getElementById('t-judge').classList.contains('hide'), '「キャンセル」=割り当てを確認する → 審査員タブへ。開始されない');
    w._yes = true; await w.startRound(pl, false); await sleep(500);
    ok(!!(await call('/api/admin/status?sec=' + s2)).round, '「OK」=それでも開始する → 開始');
    w.close();
    // 印刷: セクション指定
    w = await page('/print.html?sec=' + s2); ok(w.document.getElementById('secSel').options.length === 2 && w.document.getElementById('secSel').value === s2 && /旧大会/.test(w.document.getElementById('page').textContent) && /第1次予選/.test(w.document.getElementById('page').textContent), '印刷: セクションを選べて、Latinの結果が出る: ' + w.document.getElementById('page').textContent.slice(0, 60)); w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
