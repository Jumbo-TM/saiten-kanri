'use strict';
// 種目別分岐の通し試験(jsdom が必要): 分岐の条件 / 子の自動作成 / 親の閲覧専用 / 再開ガード / 1種目の決勝 / 残存者Excel / ファイル名 / 運営画面
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { JSDOM } = require('jsdom');
const S = require('./skating.js'), IMP = require('./import-entries.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')), PORT = 19700 + Math.floor(Math.random() * 90), base = `http://localhost:${PORT}`;
for (const f of ['server.js', 'skating.js', 'import-entries.js', 'admin.html', 'judge.html', 'print.html']) fs.copyFileSync(path.join(__dirname, f), path.join(tmp, f));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('NG:', m)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = async (p, b) => { const r = await fetch(base + p, b === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const call = async (p, b) => (await raw(p, b)).j;
async function page(url) { const dom = await JSDOM.fromURL(base + url, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base), o); w.alert = (m) => { w._alerts = (w._alerts || []).concat(m); }; w.confirm = (m) => { w._confirms = (w._confirms || []).concat(m); return true; }; w.matchMedia = () => ({ matches: false }); w.scrollTo = () => {}; } }); await sleep(900); return dom.window; }
const J = ['A', 'B', 'C', 'D', 'E'], rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const W = 'ワルツ', T = 'タンゴ', V = 'ヴィニーズワルツ';
(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: tmp, env: Object.assign({}, process.env, { PORT }) }); await sleep(800);
  try {
    const entries = rng(1, 12).map((i) => ({ no: i, reg: 'R' + i, male: '男' + i, female: '女' + i }));
    await call('/api/admin/event', { parsed: { entries, meta: { competition: 'SJC20261109', category: 'プロフェッショナル', section: 'ボールルーム' }, source: 't' } });
    let st = await call('/api/admin/status');
    ok(st.branchPlan && st.branchPlan.ready === true && st.branchPlan.zero === true, '予選前(ラウンド0個)でも分岐できる(moore型): ' + JSON.stringify(st.branchPlan));
    let r = await raw('/api/admin/branch', { dances: [W], heats: 2 }); ok(r.status === 200 && r.j.sections.length === 2, 'ラウンドがなくても分岐できる(以前は409)');
    r = await raw('/api/admin/branch/undo', { sectionId: 's1' }); ok(r.status === 200 && r.j.sections.length === 1, '未開始なので取り消して元に戻す(以降は従来の流れ)');
    r = await raw('/api/admin/round/start', { name: '第1次予選', type: 'check', dances: [W, T], couples: rng(1, 12), required: 6, heats: [rng(1, 6), rng(7, 12)] });
    const rid = r.j.round.id;
    ok((await call('/api/admin/status')).branchPlan.ready === false, '進行中のラウンドがあると分岐できない');
    for (const j of J) for (const d of [W, T]) await call('/api/submit', { type: 'check', roundId: rid, judge: j, dance: d, marks: rng(1, 6) });
    await call('/api/admin/round/close', {});
    st = await call('/api/admin/status'); const bp = st.branchPlan;
    ok(bp.ready && bp.couples === 6 && bp.flag === false && bp.choices.length === 5 && bp.choices.find((c) => c.name === V).inRound === false && bp.choices.find((c) => c.name === W).abbr === 'W', '分岐できる状態: 通過6組・予選にないVも選べる');
    // --- 残存者のExcel ---
    r = await raw('/api/admin/branch/export', {}); const xl = IMP.parseFile(r.j.name, Buffer.from(r.j.data, 'base64'));
    ok(r.status === 200 && /\.xlsx$/.test(r.j.name) && xl.entries.length === 6 && xl.errors.length === 0 && xl.meta.competition === 'SJC20261109' && xl.meta.section === 'ボールルーム' && xl.entries[2].no === 3 && xl.entries[2].male === '男3' && xl.entries[2].reg === 'R3', '残存者Excel: 取り込みで読み戻せる(6組・メタ情報・氏名・登録番号)');
    // --- 分岐の実行 ---
    r = await raw('/api/admin/branch', { dances: [W, T], heats: 2 }); ok(r.status === 409 && /設定してください/.test(r.j.error), '「次から種目別に分ける」を設定する前は分岐できない');
    r = await raw('/api/admin/branch/flag', { roundId: 'x', on: true }); ok(r.status === 409, '最後のラウンド以外には設定できない');
    r = await raw('/api/admin/branch/flag', { roundId: rid, on: true }); ok(r.status === 200 && r.j.branchPlan.flag, '設定する');
    r = await raw('/api/admin/branch', { dances: [], heats: 2 }); ok(r.status === 400, '種目が空は拒否');
    r = await raw('/api/admin/branch', { dances: [W, T], heats: 9 }); ok(r.status === 400, 'ヒート数が組数を超えると拒否');
    r = await raw('/api/admin/branch', { dances: [W, T, V], heats: 2 }); st = r.j;
    ok(r.status === 200 && st.sections.length === 4 && st.sections.filter((x) => x.branch).length === 3 && st.branchOut && st.branchOut.children.length === 3, '分岐: 親1+子3');
    const kid = st.sections.find((x) => x.branch && x.branch.abbr === 'W');
    ok(kid.name === 'プロフェッショナル ボールルーム W' && kid.entries === 6 && kid.panel.join() === J.join() && kid.state === 'ready' && kid.canRemove === false && kid.branch.sectionId === 's1' && kid.branch.roundId === rid, '子: 名前=親+頭文字・通過6組・審査員コピー・分岐元');
    ok(st.sections[0].kids.map((k) => k.abbr).join('') === 'WTV', '親に子の一覧(W/T/V)');
    let ks = await call('/api/admin/status?sec=' + kid.id);
    ok(ks.entries.map((e) => e.no).join() === '1,2,3,4,5,6' && ks.entries[0].male === '男1' && ks.event.dances.join() === W && ks.branchFrom.abbr === 'W', '子: 背番号・氏名をコピー、種目は1つ');
    let t0 = ks.heatPlan.tables.find((t) => t.key === 'first'); ok(t0.heats.length === 2 && !t0.confirmed && !t0.stale, '子: ヒート表は案(2ヒート)');
    // --- 親は閲覧のみ ---
    r = await raw('/api/admin/round/start', { sectionId: 's1', name: 'x', type: 'check', dances: [W], couples: rng(1, 6), required: 3, heats: [rng(1, 6)] }); ok(r.status === 409 && /分岐済み/.test(r.j.error), '親ではラウンドを開始できない');
    r = await raw('/api/admin/heats/set', { sectionId: 's1', key: rid, confirmed: true }); ok(r.status === 409, '親のヒート表は変更できない');
    r = await raw('/api/admin/event', { sectionId: 's1', parsed: { entries, meta: {}, source: 't' }, force: true }); ok(r.status === 409, '親・子には出場者を取り込めない');
    r = await raw('/api/admin/section/remove', { sectionId: kid.id }); ok(r.status === 409, '子だけを個別に削除できない');
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [W], heats: 2 }); ok(r.status === 409, '二重に分岐できない');
    // --- 再開ガード: 子が全て未開始 → 確認つきで子を削除して再開 ---
    r = await raw('/api/admin/round/reopen', { sectionId: 's1', roundId: rid }); ok(r.status === 409 && r.j.branch === 'children' && r.j.children.length === 3, '未開始: 「子を削除して再開」の確認が返る');
    r = await raw('/api/admin/round/reopen', { sectionId: 's1', roundId: rid, deleteChildren: true });
    ok(r.status === 200 && r.j.sections.length === 1 && !r.j.branchOut && r.j.round && r.j.round.id === rid, '子を削除して親を再開');
    await call('/api/admin/round/close', { sectionId: 's1' });
    // --- もう一度分岐(W・Tの2種目)。フラグは再開後も残っている ---
    r = await raw('/api/admin/branch', { sectionId: 's1', dances: [W, T], heats: 1 }); ok(r.status === 200 && r.j.sections.length === 3, '再分岐(フラグは残る)');
    const kW = r.j.sections.find((x) => x.branch && x.branch.abbr === 'W'), kT = r.j.sections.find((x) => x.branch && x.branch.abbr === 'T');
    // 子W: 1種目だけ。別の種目は拒否
    await call('/api/admin/heats/set', { sectionId: kW.id, key: 'first', confirmed: true });
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '準々決勝', type: 'check', dances: [W, T], couples: rng(1, 6), required: 4 }); ok(r.status === 400 && /ワルツ だけ/.test(r.j.error), '子は分岐した種目だけ');
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '準々決勝', type: 'check', dances: [W], couples: rng(1, 6), required: 4 });
    ok(r.status === 200 && r.j.round.dances.join() === W && r.j.round.heats.length === 1, '子W: 準々決勝を開始(確定したヒート表を使う)');
    ok((await call('/api/state?judge=A')).open.some((o) => o.sectionName === 'プロフェッショナル ボールルーム W'), '審査員端末: 子のセクション名で出る');
    // --- 再開ガード: 子が開始済み → 不可 ---
    r = await raw('/api/admin/round/reopen', { sectionId: 's1', roundId: rid, deleteChildren: true }); ok(r.status === 409 && r.j.branch === 'started' && /ボールルーム W/.test(r.j.error) && /再開できません/.test(r.j.error), '子が開始済みなら、親は再開できない: ' + r.j.error);
    ok((await call('/api/admin/status?sec=s1')).sections.length === 3, '拒否のあとも子は残っている');
    // --- 子W: 準々決勝 → 決勝(1種目)。決勝は単科(規定5〜8)で順位 ---
    const q = (await call('/api/admin/status?sec=' + kW.id)).round.id;
    for (const j of J) await call('/api/submit', { type: 'check', roundId: q, judge: j, dance: W, marks: rng(1, 4) });
    await call('/api/admin/round/close', { sectionId: kW.id });
    r = await raw('/api/admin/round/start', { sectionId: kW.id, name: '決勝', type: 'rank', dances: [W], couples: rng(1, 4) }); const fid = r.j.round.id;
    const sheets = { A: [1, 2, 3, 4], B: [2, 1, 3, 4], C: [1, 2, 4, 3], D: [2, 1, 3, 4], E: [1, 3, 2, 4] }, marks = {};
    rng(1, 4).forEach((c) => (marks[c] = J.map((j) => sheets[j][c - 1])));
    for (const j of J) await call('/api/submit', { type: 'rank', roundId: fid, judge: j, dance: W, ranks: Object.fromEntries(sheets[j].map((v, i) => [i + 1, v])) });
    await call('/api/admin/round/close', { sectionId: kW.id });
    const fs2 = await call('/api/admin/status?sec=' + kW.id), res = fs2.results[fid], exp = S.rankSingleDance(marks);
    ok(res.status === 'done' && res.rows.length === 4 && res.rows.every((x) => x.via === 'single' && x.place === exp[x.no].place && x.dances.length === 1), '子の決勝: 1種目の順位は rankSingleDance と一致(' + res.rows.map((x) => x.no + '=' + x.place).join(' ') + ')');
    // --- 印刷のファイル名に頭文字 ---
    let w = await page('/print.html?sec=' + kW.id);
    ok(w.document.getElementById('fileName').value === '20261109_Pro_ボールルーム_W_決勝_結果', '印刷ファイル名に種目の頭文字: ' + w.document.getElementById('fileName').value);
    ok(/ワルツ/.test(w.document.querySelector('#page .sub').textContent), '印刷の見出しに種目名'); w.close();
    // --- 運営画面 ---
    w = await page('/admin.html'); const d = w.document;
    ok(d.querySelectorAll('#secTabs .stab[data-sec]').length === 1 && /分岐済み/.test(d.getElementById('secTabs').textContent), '上のタブは親だけ(子はまとめる)');
    ok(!d.getElementById('subTabs').classList.contains('hide') && d.querySelectorAll('#subTabs .sbt').length === 4 && /W/.test(d.getElementById('subTabs').textContent) && /最終結果/.test(d.getElementById('subTabs').textContent), '親の下に「親」+子(W・T)+「最終結果」の小タブ');
    ok(/閲覧のみ/.test(d.getElementById('branchCard').textContent) && d.getElementById('newround').classList.contains('hide'), '親は閲覧のみ(ラウンド開始フォームは出ない)');
    ok(/開始済みのため不可/.test(d.getElementById('lastResult').textContent) && !!d.querySelector('#lastResult button[disabled]'), '「親を再開」は子が開始済みなら押せない');
    w.close();
    // 子の画面: 分岐元の表示・ラウンド名の初期値(未開始の子T)
    w = await page('/admin.html'); w.document.querySelector('#subTabs .sbt[data-sec="' + kT.id + '"]').click(); await sleep(1200);
    ok(/ワルツ|タンゴ/.test(w.document.getElementById('branchCard').textContent) && /分岐元/.test(w.document.getElementById('branchCard').textContent) && w.document.getElementById('fName').value === '準々決勝', '子T: 分岐元と、最初のラウンド名「準々決勝」が入る'); w.close();
    // 分岐ダイアログ(別の親を新しく作って確認)
    await call('/api/admin/section/add', {}); const s9 = (await call('/api/admin/status')).sections.slice(-1)[0].id;
    await call('/api/admin/event', { sectionId: s9, parsed: { entries, meta: { competition: 'X', category: 'シニア', section: 'ラテン' }, source: 't' } });
    const r9 = (await raw('/api/admin/round/start', { sectionId: s9, name: '第1次予選', type: 'check', dances: ['チャチャチャ', 'サンバ'], couples: rng(1, 12), required: 6, heats: [rng(1, 12)] })).j.round.id;
    for (const j of J) for (const dd of ['チャチャチャ', 'サンバ']) await call('/api/submit', { type: 'check', roundId: r9, judge: j, dance: dd, marks: rng(1, 6) });
    await call('/api/admin/round/close', { sectionId: s9 });
    const p9 = (await call('/api/admin/status?sec=' + s9)).branchPlan; ok(p9.ready && p9.choices.map((c) => c.abbr).join('') === 'CSRPJ', 'ラテンの頭文字 C S R P J');
    await call('/api/admin/branch/flag', { sectionId: s9, roundId: r9, on: true });
    w = await page('/admin.html'); w.document.querySelector('.stab[data-sec="' + s9 + '"]').click(); await sleep(1200);
    const bo = w.document.querySelector('#lastResult [data-act=bopen]'); ok(!!bo && !bo.disabled, '分岐ボタン(設定済みで有効)');
    bo.click(); await sleep(300); const mb = w.document.getElementById('mB').textContent;
    ok(w.document.getElementById('ovl').classList.contains('show') && /準々決勝/.test(mb) && /シニア ラテン C/.test(mb) && /子のどれかを開始すると/.test(mb) && w.document.querySelectorAll('#mB input[data-d]').length === 5, '分岐ダイアログ: 5種目・作られる子の一覧・警告');
    w.close();
  } catch (e) { fail++; console.log('例外', e); }
  srv.kill(); console.log(`合格 ${pass} / 不合格 ${fail}`); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
