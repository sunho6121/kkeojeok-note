'use strict';
/* 끄적노트 — 날마다 이어 쓰기
   - 노트에 날짜만 한 줄로 적으면(예: 11/11, 11.11(수), 11월 11일) 전날까지 못 끝낸 할 일·전달사항을 바로 아래에 불러와 정리해 넣는다.
   - 불러온 일 가운데 우선순위를 아직 안 정한 것이 있으면 '우선순위 정하기' 창을 띄워 높음·보통·낮음을 고르게 한다.
   - 불러온 줄은 기존 항목이라 Claude가 정리할 때 새 항목으로 만들지 않는다(app.js existingFor · claude.js 규칙).
   - 같은 날짜는 하루 한 번(노트가 둘이어도). 다른 날 미리 적어 불러온 날짜(예: 금요일에 월요일 날짜)를 그날 다시 적으면 그날 기준으로 다시 불러온다.
     오늘 이미 불러온 날짜를 또 적으면 조용히 넘어가지 않고 알림(우선순위 · 여기에 다시 불러오기). 지난 달·가져온 노트도 알림(kk-v39)
   - 우선순위 창에서 '내 일 아님'(kk-v43): 다른 사람·부서가 맡은 일은 할 일에서 지우고 노트 목록에서도 뺀다(되돌리기).
     다른 사람 일로 보이는 것(정리 때 Claude가 담당을 적은 일, 회의록에서 온 일의 담당)은 골라 둔 채로 보여 줌 */
window.KK = window.KK || {};

(function () {
  const { $, h, toast } = KK.ui;
  const D = KK.date, db = KK.db;
  const A = () => KK.app;

  const PRI = [['high', '높음'], ['normal', '보통'], ['low', '낮음']];
  const PRI_KO = { high: '높음', normal: '보통', low: '낮음' };
  const RANK = { high: 0, normal: 1, low: 2 };
  const rank = it => (it.priority in RANK ? RANK[it.priority] : 1);
  const HEAD = '[이어서 할 일 · ';
  const MAX = 25;
  const md = s => { const d = D.parse(s); return (d.getMonth() + 1) + '/' + d.getDate(); };
  const dateLabel = s => md(s) + '(' + D.DOW[D.parse(s).getDay()] + ')';
  const prevDay = x => D.ymd(D.addDays(D.parse(x), -1));

  /* ---------- 날짜만 적은 줄 알아보기 ---------- */
  const DECO_L = /^[\s#■□▶▷►●○◆◇★☆※=\-–—*·•<[(【〈《「『]+/;
  const DECO_R = /[\s\]>】〉》」』=\-–—*·•:■□▶◀►●○◆◇★☆※]+$/;
  const DOW_RE = '(?:[(（]?\\s*[월화수목금토일](?:요일)?\\s*[)）]?)?'; // 전각 괄호（월）도
  const RES = [
    new RegExp('^(\\d{4})\\s*[.\\-/년]\\s*(\\d{1,2})\\s*[.\\-/월]\\s*(\\d{1,2})\\s*[.일]?\\s*' + DOW_RE + '$'),
    new RegExp('^(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일?\\s*' + DOW_RE + '$'),
    new RegExp('^(\\d{1,2})\\s*[./]\\s*(\\d{1,2})\\s*\\.?\\s*' + DOW_RE + '$'),
  ];
  function toYmd(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    if (!y) {
      const now = new Date(); y = now.getFullYear();
      if (now.getMonth() === 11 && m === 1) y++;       // 12월에 1/2를 적으면 내년
      else if (now.getMonth() === 0 && m === 12) y--;  // 1월에 12/31을 적으면 작년
    }
    const s = y + '-' + D.pad(m) + '-' + D.pad(d);
    return D.isValid(s) ? s : null;
  }
  function dateOfLine(line) {
    let t = String(line || '').trim();
    if (!t || t.length > 24) return null;
    t = t.replace(DECO_L, '').replace(DECO_R, '');
    for (let i = 0; i < RES.length; i++) {
      const m = t.match(RES[i]);
      if (m) return i === 0 ? toYmd(+m[1], +m[2], +m[3]) : toYmd(0, +m[1], +m[2]);
    }
    return null;
  }
  // 어제 ~ 사흘 뒤 날짜만 '오늘 쓰는 날짜'로 본다 (지난 기록을 옮겨 적을 때는 불러오지 않음)
  const inWindow = x => { const k = D.diffDays(D.today(), x); return k >= -1 && k <= 3; };

  /* ---------- 못 끝낸 일 고르기 ---------- */
  const isWork = i => !i.deleted && (i.type === 'task' || i.type === 'notice');
  const isRunning = n => n && !n.closed && !n.imported;
  function carryList(x) {
    const start = D.parse(x).getTime();
    return [...A().S.items.values()].filter(i => isWork(i) && ['todo', 'doing'].includes(i.status || 'todo') &&
      !(i.carryDays || []).includes(x) && (i.date ? i.date < x : (i.createdAt || 0) < start));
  }
  const holdCount = x => [...A().S.items.values()].filter(i => isWork(i) && i.status === 'hold' && (!i.date || i.date < x)).length;
  const sortList = list => list.sort((a, b) => (a.status === 'done') - (b.status === 'done') || rank(a) - rank(b) ||
    (a.date || '9999').localeCompare(b.date || '9999') || (a.createdAt || 0) - (b.createdAt || 0));
  // 우선순위를 정해야 하는 일: 아직 사람이 안 정했고, 노트에 '급함·중요'로 적힌 것도 아님
  const needsPri = it => !it.priSet && (it.priority || 'normal') === 'normal' && !['done', 'cancel'].includes(it.status);
  // '내 일 아님'을 고를 수 있는 일(업무보드와 이어진 일은 보드가 담당을 정하므로 뺌)
  const canOther = it => it.type === 'task' && it.source !== 'board' && !(it.board && !it.board.gone);
  // 다른 사람 일로 보이면 그 담당 이름(정리 때 Claude가 적은 담당, 회의록에서 온 일은 제목 끝 괄호의 담당)
  function otherOf(it) {
    if (!canOther(it) || it.who === 'me') return '';
    if (it.who) return it.who;
    const m = it.source === 'minutes' && String(it.title).match(/\(([^()]{1,30})\)\s*$/);
    return m && KK.work && !KK.work.mineOwner(m[1]) ? m[1].trim() : '';
  }

  /* ---------- 노트에 넣는 글 ---------- */
  function lineOf(it, x) {
    const st = it.status || 'todo', closed = st === 'done' || st === 'cancel';
    const tag = closed ? '' : it.priSet || it.priority === 'high' || it.priority === 'low' ? '[' + PRI_KO[it.priority || 'normal'] + '] ' : '';
    const bits = [];
    if (it.date) { const late = D.diffDays(it.date, x); bits.push(md(it.date) + '까지' + (late >= 2 ? '·' + late + '일 지남' : '')); }
    else bits.push('기한 없음');
    if (st === 'doing') bits.push('진행 중');
    if (st === 'done') bits.push('끝냄');
    if (st === 'cancel') bits.push('취소');
    return '- ' + tag + it.title + (it.type === 'notice' && it.to ? ' → ' + it.to : '') + ' · ' + bits.join(', ');
  }
  function blockText(x, list) {
    const open = list.filter(i => !['done', 'cancel'].includes(i.status)).length;
    const lines = [HEAD + md(prevDay(x)) + '까지 못 끝낸 ' + list.length + '건' + (open < list.length ? ', 남은 ' + open + '건' : '') + ']']
      .concat(list.slice(0, MAX).map(i => lineOf(i, x)));
    if (list.length > MAX) lines.push('- 외 ' + (list.length - MAX) + '건은 업무 탭에서 보기');
    return lines.join('\n');
  }
  const itemsOf = (n, x) => ((n.dailyCarry && n.dailyCarry[x] && n.dailyCarry[x].ids) || []).map(id => A().S.items.get(id)).filter(i => i && !i.deleted);

  /* 이 노트에 불러다 적은 항목 id (정리할 때 기존 항목으로 넘긴다) */
  function refs(n) {
    const s = new Set();
    Object.values((n && n.dailyCarry) || {}).forEach(d => (d.ids || []).forEach(id => s.add(id)));
    return s;
  }

  /* ---------- 날짜 줄을 적으면 불러오기 ---------- */
  let idle = null, composing = false;
  function onInput() {
    clearTimeout(idle);
    const el = $('body'), v = el.value, c = el.selectionStart;
    if (c == null || c !== el.selectionEnd) return;
    // 1) 날짜 줄 끝에서 줄을 바꿨을 때 → 곧바로
    if (v[c - 1] === '\n') {
      const ls = v.lastIndexOf('\n', c - 2) + 1;
      const x = dateOfLine(v.slice(ls, c - 1));
      if (x) setTimeout(() => { if ($('body').value === v) run(x, c, true); }, 60);
      return;
    }
    // 2) 날짜만 적고 잠깐 멈췄을 때 (커서가 그 줄 끝에 있을 때)
    const le = v.indexOf('\n', c);
    if (c !== (le < 0 ? v.length : le)) return;
    const x = dateOfLine(v.slice(v.lastIndexOf('\n', c - 1) + 1, c));
    if (x) idle = setTimeout(() => { if (!composing && $('body').value === v && $('body').selectionStart === c) run(x, c, false); }, 2500);
  }
  $('body').addEventListener('compositionstart', () => { composing = true; });
  // 조합이 끝날 때도 다시 봄: 삼성 키보드는 마지막 글자(예: '11/30 월'의 '월')를 조합 중으로 두다가 입력 없이 끝내기도 함
  $('body').addEventListener('compositionend', () => { composing = false; onInput(); });

  // 이 날짜를 어느 노트에서 이미 불러왔는지
  const takenBy = x => [...A().S.notes.values()].find(n => n.dailyCarry && n.dailyCarry[x]);
  // 오늘 불러온 것만 '이미 불러옴'. 다른 날 미리 불러온 것(금요일에 월요일 날짜 등)은 그날 다시 불러옴
  const loadedToday = (n, x) => ((n.dailyCarry[x].at || 0) >= D.parse(D.today()).getTime());
  const takenToday = x => { const t = takenBy(x); return t && loadedToday(t, x) ? t : null; };
  // 불러온 표시를 풀어 다시 불러오게 함. 그 노트에 적힌 목록 글은 그대로 두고, 기록은 다른 이름으로 남김
  // (refs가 그 항목들을 계속 기존 항목으로 넘겨야 정리할 때 같은 일이 새로 생기지 않음)
  function release(x) {
    const t = takenBy(x);
    if (!t) return;
    const d = t.dailyCarry[x], ch = [];
    (d.ids || []).forEach(id => { const i = A().S.items.get(id); if (i && (i.carryDays || []).includes(x)) { i.carryDays = i.carryDays.filter(v => v !== x); ch.push(i); } });
    if (ch.length) db.putMany(ch);
    delete t.dailyCarry[x];
    if ((d.ids || []).length) t.dailyCarry[x + '@' + (d.at || 0)] = { at: d.at, ids: d.ids, text: '' };
    if (t.id !== A().S.cur) { t.updatedAt = Date.now(); db.put(t); }
  }
  // 이 노트 본문에서 그 날짜 줄 바로 아래 자리(없으면 끝에 날짜 줄을 적고 그 아래)
  function placeFor(x) {
    const el = $('body'), v = el.value, lines = v.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (dateOfLine(lines[i]) !== x) continue;
      const end = lines.slice(0, i + 1).join('\n').length, more = end < v.length;
      return { pos: more ? end + 1 : end, afterBreak: more };
    }
    const cur = v.replace(/\s+$/, '');
    el.value = (cur ? cur + '\n\n' : '') + dateLabel(x) + '\n';
    A().bodyEdited();
    return { pos: el.value.length, afterBreak: true };
  }
  function reload(x) {
    if (!isRunning(A().curNote())) return;
    release(x);
    const p = placeFor(x);
    run(x, p.pos, p.afterBreak);
  }

  function run(x, pos, afterBreak) {
    const n = A().curNote();
    if (!inWindow(x)) return; // 지난 기록을 옮겨 적는 날짜는 그대로
    if (!isRunning(n)) {
      if (n) toast((n.closed ? '지난 달 노트' : '삼성 노트에서 가져온 노트') + '에서는 못 끝낸 일을 불러오지 않아요 · 이번 달 노트에 날짜를 적어 주세요', null, null, 8000);
      return;
    }
    const t = takenBy(x);
    if (t && loadedToday(t, x)) { // 같은 날짜는 하루 한 번 (노트가 둘이어도) → 조용히 넘어가지 않고 알림
      const d = t.dailyCarry[x], left = itemsOf(t, x).filter(i => !['done', 'cancel'].includes(i.status || 'todo')).length;
      if (t.id !== n.id) toast(md(x) + ' 이어서 할 일은 오늘 이미 「' + KK.views.noteLabel(t) + '」 노트에 불러왔어요', '여기에 다시 불러오기', () => reload(x), 10000);
      // 목록 머리줄까지 지웠으면 다시 불러오기
      else if (d.text && !$('body').value.includes(HEAD + md(prevDay(x)) + '까지')) toast(md(x) + ' 이어서 할 일은 오늘 이 노트에 불러왔다가 지웠어요', '다시 불러오기', () => reload(x), 10000);
      else toast(md(x) + ' 이어서 할 일은 오늘 이미 이 노트에 불러왔어요' + (left ? ' (' + left + '건)' : ''), left ? '우선순위' : null, () => openPri(n, x), 9000);
      return;
    }
    if (t) release(x); // 다른 날 미리 불러온 것 → 오늘 기준으로 다시
    const list = sortList(carryList(x));
    n.dailyCarry = n.dailyCarry || {};
    n.dailyCarry[x] = { at: Date.now(), ids: list.map(i => i.id), text: '' };
    const hold = holdCount(x);
    if (!list.length) {
      A().bodyEdited();
      toast(md(prevDay(x)) + '까지 못 끝낸 일이 없어요' + (hold ? ' (보류 ' + hold + '건 빼고)' : ''));
      renderBar();
      return;
    }
    const el = $('body'), text = blockText(x, list);
    el.setRangeText((afterBreak ? '' : '\n') + text + '\n', pos, pos, 'end');
    n.dailyCarry[x].text = text;
    list.forEach(i => { i.carryDays = (i.carryDays || []).concat(x).slice(-60); });
    db.putMany(list);
    A().bodyEdited();
    afterLoad(n, x, list, hold);
  }
  function afterLoad(n, x, list, hold) {
    // 불러오면 우선순위 창을 늘 띄움(kk-v39). 전에 정한 일은 골라 둔 채로, 안 정한 일은 위로
    renderBar();
    setTimeout(() => openPri(n, x, hold), 300);
  }

  /* 쓰기 화면 위 안내 줄의 '지금 불러오기' (필기로 쓸 때 등) */
  function loadToday() {
    const n = A().ensureNote(), x = D.today();
    if (!isRunning(n) || takenToday(x)) { renderBar(); return; }
    const el = $('body');
    const cur = el.value.replace(/\s+$/, '');
    const lines = cur.split('\n');
    // 맨 끝 줄이 이미 오늘 날짜면 그 아래에, 아니면 날짜 줄부터 적는다
    const hasDate = dateOfLine(lines[lines.length - 1]) === x;
    el.value = hasDate ? cur + '\n' : (cur ? cur + '\n\n' : '') + dateLabel(x) + '\n';
    A().bodyEdited();
    run(x, el.value.length, true);
    el.scrollTop = el.scrollHeight;
  }

  /* ---------- 우선순위 정하기 창 ---------- */
  let pri = null; // { n, x, rows: [{ it, pick, done }] }
  function openPri(n, x, hold) {
    n = n || A().curNote(); x = x || D.today();
    if (!n) return;
    const list = sortList(itemsOf(n, x).filter(i => !['done', 'cancel'].includes(i.status || 'todo')));
    if (!list.length) { toast('우선순위를 정할 일이 없어요'); return; }
    // 정해야 하는 일을 위로
    list.sort((a, b) => needsPri(b) - needsPri(a));
    pri = { n, x, rows: list.map(it => { const p = it.priority || 'normal', o = otherOf(it); return { it, pick: it.priSet || p !== 'normal' ? p : '', done: false, other: !!o, owner: o, guess: !!o }; }) };
    const need = pri.rows.filter(r => needsPri(r.it) && !r.other).length, guess = pri.rows.filter(r => r.guess).length;
    $('pHead').textContent = md(x) + ' 이어서 할 일 · 우선순위';
    $('pText').textContent = need
      ? '전날까지 못 끝낸 일 ' + list.length + '건 가운데 ' + need + '건은 우선순위가 아직 없어요. 높음·보통·낮음을 골라 주세요. 이미 끝낸 일은 \'끝냄\'을 누르세요.'
      : '전날까지 못 끝낸 일 ' + list.length + '건이에요. 전에 정한 우선순위가 골라져 있어요. 바꿀 것만 고르세요. 이미 끝낸 일은 \'끝냄\'을 누르세요.';
    if (hold) $('pText').textContent += ' 보류 ' + hold + '건은 뺐어요.';
    $('pText').textContent += guess ? ' 다른 사람이 맡은 일로 보이는 ' + guess + '건은 \'내 일 아님\'으로 골라 두었어요(저장하면 할 일에서 빠짐). 내 일이면 다시 누르세요.'
      : ' 내 업무가 아닌 일은 \'내 일 아님\'을 누르면 할 일에서 빠져요.';
    renderPri();
    if (!$('dlgPri').open) { $('dlgPri').showModal(); $('pHead').focus(); } // 첫 버튼이 눌린 것처럼 보이지 않게
  }
  function renderPri() {
    const box = $('pList'); box.textContent = '';
    pri.rows.forEach(r => {
      const it = r.it, meta = [];
      if (it.date) { const late = D.diffDays(it.date, D.today()); meta.push(md(it.date) + '까지' + (late >= 2 ? ' · ' + late + '일 지남' : '')); }
      else meta.push('기한 없음');
      if (it.status === 'doing') meta.push('진행 중');
      const times = (it.carryDays || []).length;
      if (times >= 2) meta.push(times + '번째 넘어옴');
      if (it.type === 'notice') meta.push('전달' + (it.to ? ' → ' + it.to : ''));
      const off = r.done || r.other;
      box.append(h('li', { class: 'prow' + (r.done ? ' done' : '') + (r.other ? ' other' : '') + (!r.pick && !off ? ' need' : '') },
        h('div', { class: 'pmain' },
          h('span', { class: 'pt' }, it.title),
          h('span', { class: 'pm' }, meta.join(' · '), r.owner ? h('span', { class: 'pwho' }, ' · 담당 ' + r.owner) : null, !r.pick && !off ? h('b', null, ' · 정해 주세요') : null)),
        h('div', { class: 'pctl' },
          h('div', { class: 'seg pseg', role: 'group', 'aria-label': it.title + ' 우선순위' }, PRI.map(([k, label]) => h('button', {
            type: 'button', class: 'p-' + k, 'aria-pressed': String(r.pick === k), disabled: off,
            onclick: () => { r.pick = k; renderPri(); },
          }, label))),
          h('button', { type: 'button', class: 'pdone', 'aria-pressed': String(r.done), disabled: r.other, onclick: () => { r.done = !r.done; renderPri(); } }, '끝냄'),
          canOther(it) ? h('button', { type: 'button', class: 'pother', 'aria-pressed': String(r.other), disabled: r.done, title: '다른 사람·부서가 맡은 일이면 할 일에서 빼요', onclick: () => { r.other = !r.other; renderPri(); } }, '내 일 아님') : null)));
    });
    const left = pri.rows.filter(r => !r.pick && !r.done && !r.other).length;
    $('pSave').textContent = left ? '저장 (' + left + '건은 보통으로)' : '저장';
  }
  function savePri() {
    if (!pri) return;
    const { n, x } = pri, now = Date.now(), changed = [];
    pri.rows.forEach(r => {
      const it = r.it;
      let ch = false;
      if (r.other) { // 내 일 아님 → 할 일에서 지움(다시 정리해도 안 생김)
        it.deleted = true; it.deletedAt = now; it.who = r.owner || '다른 사람';
        changed.push(it); return;
      }
      if (r.guess && it.who !== 'me') { it.who = 'me'; ch = true; } // 다른 사람 일로 보였지만 내 일 → 다시 묻지 않음
      const p = r.pick || 'normal';
      if (!r.done && (p !== (it.priority || 'normal') || !it.priSet)) { it.priority = p; it.priSet = true; ch = true; }
      if (r.done && it.status !== 'done') { it.status = 'done'; it.locked = true; it.statusAt = now; it.doneAt = now; ch = true; }
      if (ch) { it.updatedAt = now; changed.push(it); }
    });
    if (changed.length) {
      db.putMany(changed);
      if (KK.board) KK.board.sync(changed.filter(i => !i.deleted));
      if (KK.gcal) KK.gcal.syncSoon();
    }
    const done = pri.rows.filter(r => r.done).length, gone = pri.rows.filter(r => r.other).map(r => r.it);
    pri = null;
    $('dlgPri').close();
    const same = rewrite(n, x);
    A().renderAll(); renderBar();
    // 내 일 아님으로 뺀 일 되돌리기: 다시 할 일로, 노트 목록에도 다시
    const back = () => {
      gone.forEach(i => { i.deleted = false; i.deletedAt = 0; i.who = 'me'; });
      db.putMany(gone); rewrite(n, x); A().renderAll(); renderBar(); if (KK.gcal) KK.gcal.syncSoon();
    };
    toast('우선순위를 정했어요' + (done ? ' · 끝낸 일 ' + done + '건' : '') + (gone.length ? ' · 내 일 아닌 일 ' + gone.length + '건 뺌' : '') + (same ? '' : ' · 노트의 목록은 이미 고쳐 써서 그대로 두었어요'),
      gone.length ? '되돌리기' : null, gone.length ? back : null, gone.length ? 9000 : undefined);
  }
  // 노트에 넣은 목록을 고치지 않았으면 새 우선순위 순서로 다시 적는다
  function rewrite(n, x) {
    const d = n.dailyCarry && n.dailyCarry[x];
    if (!d || !d.text) return true;
    const isCur = n.id === A().S.cur, el = $('body');
    const body = isCur ? el.value : n.body || '';
    const at = body.indexOf(d.text);
    if (at < 0) return false;
    const text = blockText(x, sortList(itemsOf(n, x)));
    const nb = body.slice(0, at) + text + body.slice(at + d.text.length);
    d.text = text;
    if (isCur) {
      const c = el.selectionStart;
      el.value = nb;
      const pos = c > at ? c + (nb.length - body.length) : c;
      el.setSelectionRange(pos, pos);
      A().bodyEdited();
    } else { n.body = nb; n.updatedAt = Date.now(); db.put(n); }
    return true;
  }
  $('pSave').addEventListener('click', savePri);
  $('pLater').addEventListener('click', () => { pri = null; $('dlgPri').close(); renderBar(); });

  /* ---------- 쓰기 화면 위 안내 줄 ---------- */
  function renderBar() {
    const el = $('daybar');
    if (!el) return;
    el.textContent = '';
    const n = A().curNote(), x = D.today();
    if (!isRunning(n) || n.dayBarOff === x) { el.hidden = true; return; }
    const close = h('button', { class: 'linkbtn', style: 'margin-left:0', 'aria-label': '안내 닫기', onclick: () => { n.dayBarOff = x; db.put(n); renderBar(); } }, '닫기');
    const mineToday = n.dailyCarry && n.dailyCarry[x] && loadedToday(n, x);
    if (mineToday) {
      const need = itemsOf(n, x).filter(needsPri).length;
      if (!need) { el.hidden = true; return; }
      el.hidden = false;
      el.append(h('span', null, '오늘 불러온 일 중 우선순위를 안 정한 일 ' + need + '건'),
        h('button', { class: 'linkbtn', onclick: () => openPri(n, x) }, '우선순위 정하기'), close);
      return;
    }
    if (takenToday(x)) { el.hidden = true; return; }
    const stale = takenBy(x); // 다른 날 미리 불러온 것은 그 목록을 빼지 않고 다시 셈
    const cnt = stale ? carryList(x).length + itemsOf(stale, x).filter(i => ['todo', 'doing'].includes(i.status || 'todo')).length : carryList(x).length;
    if (!cnt) { el.hidden = true; return; }
    el.hidden = false;
    el.append(h('span', null, md(prevDay(x)) + '까지 못 끝낸 일 ' + cnt + '건 · 노트에 오늘 날짜만 한 줄로 적으면(예: ' + md(x) + ') 불러와요'),
      h('button', { class: 'linkbtn', onclick: loadToday }, '지금 불러오기'), close);
  }

  KK.daily = { onInput, refs, renderBar, openPri, dateOfLine, carryList, rank, PRI, PRI_KO };
})();
