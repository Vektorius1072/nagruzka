'use strict';
/* ИАС «Нагрузка» — клиентская часть (без сборки, чистый JavaScript). */

const state = { user: null, meta: null, refs: { teachers: [], programs: [], groups: [], rooms: [] }, charts: [], hz: 'year', refTab: 'teachers', sch: null };
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ru = (d) => (d ? d.split('-').reverse().join('.') : '');
const fmtNum = (n) => String(n).replace('.', ',');
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const isoWd = (d) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };
const addDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const HZ = { month: 'до конца месяца', half: 'до конца полугодия', year: 'до конца учебного года' };

/* ---------- сеть, уведомления, диалоги ---------- */
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && path !== '/login' && path !== '/me') { state.user = null; render(); throw new Error('Сессия истекла, войдите снова'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ошибка запроса');
  return data;
}
function toast(msg, bad = false) {
  const el = document.createElement('div');
  if (bad) el.className = 'bad';
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3500);
}
const run = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, true); } };

/** Универсальная форма в диалоге. fields: {name,label,type,options,value,required,hint} */
function openForm({ title, fields, submit = 'Сохранить', onSubmit }) {
  const dlg = $('#dlg');
  const fieldHtml = (f) => {
    const id = 'f_' + f.name, req = f.required ? 'req' : '';
    let input;
    if (f.type === 'select') {
      input = `<select id="${id}" name="${f.name}">${(f.options || []).map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    } else if (f.type === 'checks') {
      const sel = new Set((f.value || []).map(String));
      input = `<div class="checks">${(f.options || []).map((o) => `<label><input type="checkbox" name="${f.name}" value="${esc(o.value)}" ${sel.has(String(o.value)) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('')}</div>`;
    } else {
      input = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} ${f.step ? `step="${f.step}"` : ''} autocomplete="off">`;
    }
    return `<div class="field"><label class="${req}" for="${id}">${esc(f.label)}</label>${input}${f.hint ? `<span class="small muted">${esc(f.hint)}</span>` : ''}</div>`;
  };
  dlg.innerHTML = `<form method="dialog" novalidate><div class="dlg-body"><h2>${esc(title)}</h2>${fields.map(fieldHtml).join('')}<div class="err" id="dlgErr"></div></div>
    <div class="dlg-foot"><button type="button" id="dlgCancel">Отмена</button><button type="submit" class="primary" id="dlgOk">${esc(submit)}</button></div></form>`;
  const form = $('form', dlg);
  $('#dlgCancel', dlg).onclick = () => dlg.close();
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const values = {};
    for (const f of fields) {
      if (f.type === 'checks') values[f.name] = [...form.querySelectorAll(`input[name="${f.name}"]:checked`)].map((i) => i.value);
      else values[f.name] = form.elements[f.name].value;
      if (f.required && (values[f.name] === '' || (Array.isArray(values[f.name]) && !values[f.name].length))) { $('#dlgErr', dlg).textContent = `Заполните поле «${f.label}»`; return; }
    }
    $('#dlgOk', dlg).disabled = true;
    try { await onSubmit(values); dlg.close(); } catch (e) { $('#dlgErr', dlg).textContent = e.message; $('#dlgOk', dlg).disabled = false; }
  };
  dlg.showModal();
  const first = form.querySelector('input,select'); if (first) first.focus();
}
const confirmDo = (text, fn) => { if (window.confirm(text)) run(fn); };

/* ---------- справочные данные ---------- */
async function loadRefs() {
  const [teachers, programs, groups, rooms] = await Promise.all(['/teachers', '/programs', '/groups', '/rooms'].map((p) => api(p)));
  Object.assign(state.refs, { teachers, programs, groups, rooms });
}
const opt = (list, label = 'name', blank) => [...(blank ? [{ value: '', label: blank }] : []), ...list.map((x) => ({ value: x.id, label: x[label] }))];
const nameOf = (list, id, key = 'name') => ((list.find((x) => x.id === Number(id)) || {})[key] || '—');

/* ---------- каркас приложения ---------- */
const NAV = {
  admin: [['dashboard', 'Панель'], ['schedule', 'Расписание'], ['refs', 'Справочники'], ['absences', 'Отсутствия'], ['recs', 'Рекомендации'], ['reports', 'Отчёты'], ['settings', 'Настройки'], ['notes', 'Уведомления']],
  teacher: [['my', 'Моё расписание'], ['load', 'Моя нагрузка'], ['notes', 'Уведомления']],
};
const VIEWS = {};
const route = () => (location.hash.replace(/^#\//, '') || '').split('?')[0];

async function render() {
  state.charts.forEach((c) => c.destroy()); state.charts = [];
  const app = $('#app');
  if (!state.user) { renderLogin(app); return; }
  const items = NAV[state.user.role];
  let r = route();
  if (!items.some((i) => i[0] === r)) { r = items[0][0]; history.replaceState(null, '', '#/' + r); }
  let count = 0;
  try { count = (await api('/notifications')).filter((n) => n.level !== 'info').length; } catch (e) { /* не критично */ }
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand">ИАС «Нагрузка»<small>образовательная нагрузка</small></div>
    <nav>${items.map(([k, t]) => `<a href="#/${k}" class="${k === r ? 'active' : ''}">${esc(t)}${k === 'notes' && count ? `<span class="badge">${count}</span>` : ''}</a>`).join('')}</nav>
    <div class="userbox"><b>${esc(state.user.name)}</b><br><span class="muted">${state.user.role === 'admin' ? 'Администратор' : 'Педагог'}</span><br><span class="small muted">Сегодня: ${ru(state.meta.today)}</span>
    <button id="logout">Выйти</button></div></aside><main class="content" id="view"><p class="muted">Загрузка…</p></main></div>`;
  $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }); state.user = null; location.hash = ''; render(); };
  try { await VIEWS[r](); } catch (e) { $('#view').innerHTML = `<div class="card"><div class="note danger">${esc(e.message)}</div></div>`; }
}
window.addEventListener('hashchange', () => { if (state.user) render(); });

function renderLogin(app) {
  app.innerHTML = `<div class="login"><div class="card"><h1>ИАС «Нагрузка»</h1><p class="muted">Прогнозирование и оптимизация выполнения образовательной нагрузки</p>
    <form id="lf" novalidate><div class="field"><label class="req" for="lg">Логин</label><input id="lg" name="login" autocomplete="username"></div>
    <div class="field"><label class="req" for="pw">Пароль</label><input id="pw" name="password" type="password" autocomplete="current-password"></div>
    <div class="err" id="lerr"></div><button class="primary" style="width:100%">Войти</button></form></div></div>`;
  $('#lg').focus();
  $('#lf').onsubmit = async (ev) => {
    ev.preventDefault();
    const login = $('#lg').value.trim(), password = $('#pw').value;
    if (!login || !password) { $('#lerr').textContent = 'Введите логин и пароль'; return; }
    try {
      state.user = await api('/login', { method: 'POST', body: { login, password } });
      await start();
    } catch (e) { $('#lerr').textContent = e.message; }
  };
}
async function start() {
  state.meta = await api('/meta');
  await loadRefs();
  render();
}

/* ---------- общие виды ---------- */
const chip = (cls, text) => `<span class="chip ${cls}">${esc(text)}</span>`;
const bar = (pct, cls = '') => `<div class="bar ${cls}"><span style="width:${Math.max(0, Math.min(100, Number(pct) || 0))}%"></span></div>`;
const head = (title, sub, actions = '') => `<div class="head"><div><h1>${esc(title)}</h1>${sub ? `<div class="muted">${esc(sub)}</div>` : ''}</div><div class="bar-actions">${actions}</div></div>`;
const hzSelect = (id) => `<select id="${id}">${Object.entries(HZ).map(([k, t]) => `<option value="${k}" ${k === state.hz ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
function mkChart(canvas, cfg) { const c = new Chart(canvas, cfg); state.charts.push(c); return c; }

/* ---------- панель администратора ---------- */
VIEWS.dashboard = async () => {
  const d = await api('/analytics/overview?horizon=' + state.hz);
  const k = d.kpi;
  $('#view').innerHTML = head('Панель', `Прогноз ${HZ[d.horizon]} (по ${ru(d.until)}), порог риска ${d.threshold} %`, `<label class="small muted">Горизонт ${hzSelect('hz')}</label><a class="btn primary" href="#/recs">Рекомендации</a>`) +
    `<div class="grid g5" style="margin-bottom:16px">
      <div class="kpi ${k.risk_groups ? 'bad' : 'ok'}"><b>${k.risk_groups}</b>групп с риском из ${k.groups}</div>
      <div class="kpi ${k.deficit ? 'bad' : 'ok'}"><b>${k.deficit}</b>часов дефицита</div>
      <div class="kpi"><b>${fmtNum(k.avg_forecast)} %</b>средний прогноз</div>
      <div class="kpi ${k.overloaded ? 'bad' : ''}"><b>${k.overloaded}</b>педагогов перегружено</div>
      <div class="kpi"><b>${k.pending_recommendations}</b>групп ждут решения</div></div>
    <div class="card"><h2>План, проведено и прогноз по группам, ч</h2><div class="chart-box"><canvas id="ch1"></canvas></div></div>
    <div class="card"><h2>Группы</h2><div class="tablewrap"><table><thead><tr><th>Группа</th><th>Программа</th><th class="num">Цель, ч</th><th class="num">Проведено</th><th class="num">Прогноз</th><th>Прогноз, %</th><th class="num">Дефицит, ч</th><th>Состояние</th></tr></thead><tbody>
    ${d.groups.map((g) => `<tr class="${g.risk ? 'risk' : ''}"><td><b>${esc(g.group_name)}</b></td><td>${esc(g.program_name)}</td><td class="num">${g.target}</td><td class="num">${g.done}</td><td class="num">${g.expected}</td>
      <td style="min-width:130px">${fmtNum(g.percent_forecast)} % ${bar(g.percent_forecast, g.risk ? 'bad' : 'ok')}</td><td class="num">${g.deficit || '—'}</td>
      <td>${g.risk ? chip('bad', 'Риск') : chip('ok', 'В норме')}${g.unmarked_hours ? ' ' + chip('warn', `не отмечено ${g.unmarked_hours} ч.`) : ''}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2>Загрузка педагогов на текущей неделе (с ${ru(d.teachers[0] ? d.teachers[0].week_start : d.today)})</h2><div class="chart-box" style="height:260px"><canvas id="ch2"></canvas></div></div>`;
  $('#hz').onchange = (e) => { state.hz = e.target.value; render(); };
  mkChart($('#ch1'), {
    type: 'bar',
    data: { labels: d.groups.map((g) => g.group_name), datasets: [
      { label: 'Цель', data: d.groups.map((g) => g.target), backgroundColor: '#c9d4ee' },
      { label: 'Проведено', data: d.groups.map((g) => g.done), backgroundColor: '#2f6fed' },
      { label: 'Прогноз', data: d.groups.map((g) => g.expected), backgroundColor: d.groups.map((g) => (g.risk ? '#d64545' : '#1f9d55')) }] },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } },
  });
  mkChart($('#ch2'), {
    type: 'bar',
    data: { labels: d.teachers.map((t) => t.full_name), datasets: [{ label: 'Загрузка, %', data: d.teachers.map((t) => t.percent), backgroundColor: d.teachers.map((t) => (t.overload ? '#d64545' : '#2f6fed')) }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, suggestedMax: 110, title: { display: true, text: '% от максимума часов в неделю' } } } },
  });
};

/* ---------- расписание ---------- */
function lessonStatusChips(l) {
  let s = chip(l.status, l.status_ru);
  if (l.lost) s += ' ' + chip('warn', l.lost === 'absence' ? 'не состоится: отсутствие' : 'не состоится: нерабочий день');
  if (l.is_compensation) s += ' ' + chip('', 'компенсация');
  return s;
}
const lessonFields = (l = {}) => [
  { name: 'group_id', label: 'Группа', type: 'select', options: opt(state.refs.groups), value: l.group_id, required: true },
  { name: 'teacher_id', label: 'Педагог', type: 'select', options: opt(state.refs.teachers, 'full_name'), value: l.teacher_id, required: true },
  { name: 'room_id', label: 'Кабинет', type: 'select', options: opt(state.refs.rooms, 'name', '— не указан —'), value: l.room_id || '' },
  { name: 'lesson_date', label: 'Дата', type: 'date', value: l.lesson_date || state.meta.today, required: true },
  { name: 'start_time', label: 'Время начала', type: 'time', value: l.start_time || '15:00', required: true },
  { name: 'hours', label: 'Академических часов', type: 'number', value: l.hours || 2, min: 1, max: 4, required: true },
];
/* --- общие действия над занятием (список и календарь) --- */
const markLesson = (id, status) => run(async () => { await api(`/lessons/${id}/mark`, { method: 'POST', body: { status } }); render(); });
const deleteLesson = (id) => confirmDo('Удалить занятие?', async () => { await api('/lessons/' + id, { method: 'DELETE' }); render(); });
const editLesson = (l) => openForm({ title: 'Изменить занятие', fields: lessonFields(l), onSubmit: async (v) => { await api('/lessons/' + l.id, { method: 'PUT', body: { ...v, hours: Number(v.hours) } }); toast('Сохранено'); render(); } });
const addLesson = (preset = {}) => openForm({ title: 'Новое занятие', fields: lessonFields(preset), onSubmit: async (v) => { await api('/lessons', { method: 'POST', body: { ...v, hours: Number(v.hours) } }); toast('Занятие добавлено'); render(); } });
function openLessonDialog(l) {
  const dlg = $('#dlg'), t = state.meta.today, editable = l.status !== 'moved';
  const row = (k, v) => `<tr><th style="width:130px">${k}</th><td>${v}</td></tr>`;
  dlg.innerHTML = `<div class="dlg-body"><h2>${esc(l.group_name)}</h2><table><tbody>
    ${row('Дата', `${WD[isoWd(l.lesson_date) - 1]}, ${ru(l.lesson_date)}`)}${row('Время', `${l.start_time}, ${l.hours} акад. ч.`)}
    ${row('Педагог', esc(l.teacher_name) + (l.substitute_name ? `<br><span class="small">замена: <b>${esc(l.substitute_name)}</b></span>` : ''))}
    ${row('Кабинет', esc(l.room_name || '—'))}${row('Статус', lessonStatusChips(l))}</tbody></table></div>
    <div class="dlg-foot">${editable ? `${l.status !== 'done' && l.lesson_date <= t ? '<button id="lDone">Проведено</button>' : ''}${l.status !== 'cancelled' ? '<button id="lCancel">Отменить</button>' : '<button id="lRestore">Вернуть</button>'}
      <button id="lEdit">Изменить</button><button id="lDel" class="danger">Удалить</button>` : ''}<button id="lClose" class="primary">Закрыть</button></div>`;
  const on = (id, fn) => { const b = $(id, dlg); if (b) b.onclick = () => { dlg.close(); fn(); }; };
  $('#lClose', dlg).onclick = () => dlg.close();
  on('#lDone', () => markLesson(l.id, 'done')); on('#lCancel', () => markLesson(l.id, 'cancelled')); on('#lRestore', () => markLesson(l.id, 'planned'));
  on('#lEdit', () => editLesson(l)); on('#lDel', () => deleteLesson(l.id));
  dlg.showModal();
}

/* --- вспомогательные функции календаря --- */
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTHS_G = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const mondayOf = (d) => addDays(d, 1 - isoWd(d));
const endOfMonth = (d) => { const x = new Date(d + 'T00:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };
const startOfMonth = (d) => d.slice(0, 8) + '01';
const dParts = (d) => ({ y: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)) - 1, day: Number(d.slice(8, 10)) });
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function calRange(f) {
  if (f.scale === 'day') return { from: f.anchor, to: f.anchor };
  if (f.scale === 'week') { const m = mondayOf(f.anchor); return { from: m, to: addDays(m, 6) }; }
  const first = startOfMonth(f.anchor);
  return { from: mondayOf(first), to: addDays(mondayOf(endOfMonth(f.anchor)), 6) };
}
function calTitle(f) {
  const p = dParts(f.anchor);
  if (f.scale === 'month') return `${MONTHS[p.m]} ${p.y}`;
  if (f.scale === 'day') return `${WD_FULL[isoWd(f.anchor) - 1]}, ${p.day} ${MONTHS_G[p.m]} ${p.y}`;
  const a = dParts(mondayOf(f.anchor)), b = dParts(addDays(mondayOf(f.anchor), 6));
  return a.m === b.m ? `${a.day}–${b.day} ${MONTHS_G[b.m]} ${b.y}` : `${a.day} ${MONTHS_G[a.m]} – ${b.day} ${MONTHS_G[b.m]} ${b.y}`;
}
const evClass = (l) => `ev ${l.status}${l.lost ? ' lost' : ''}${l.is_compensation ? ' comp' : ''}`;
const evTip = (l) => `${l.start_time} ${l.group_name} — ${l.teacher_name}${l.substitute_name ? ` (замена: ${l.substitute_name})` : ''}${l.room_name ? `, ${l.room_name}` : ''} — ${l.status_ru}${l.lost ? ', не состоится' : ''}`;

/** Раскладка пересекающихся занятий по «дорожкам» внутри дня. */
function layoutDay(list) {
  const evs = list.map((l) => ({ l, s: toMin(l.start_time), e: toMin(l.start_time) + l.hours * 45 })).sort((a, b) => a.s - b.s || a.e - b.e);
  const out = []; let cluster = [], lanes = [], clusterEnd = -1;
  const flush = () => { cluster.forEach((c) => { c.n = lanes.length; }); out.push(...cluster); cluster = []; lanes = []; };
  for (const ev of evs) {
    if (cluster.length && ev.s >= clusterEnd) { flush(); clusterEnd = -1; }
    let lane = lanes.findIndex((end) => end <= ev.s);
    if (lane < 0) { lane = lanes.length; lanes.push(0); }
    lanes[lane] = ev.e; ev.lane = lane; cluster.push(ev); clusterEnd = Math.max(clusterEnd, ev.e);
  }
  flush();
  return out;
}

function monthGrid(f, byDate, hol, t) {
  const { from, to } = calRange(f);
  const curM = dParts(f.anchor).m;
  let cells = '';
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const list = byDate[d] || [], shown = list.slice(0, 3);
    const cls = ['cell', dParts(d).m !== curM ? 'out' : '', d === t ? 'today' : '', hol[d] !== undefined ? 'hol' : ''].join(' ');
    cells += `<div class="${cls}" data-date="${d}"><div class="dn"><span>${dParts(d).day}</span>${hol[d] !== undefined ? `<i title="${esc(hol[d])}">${esc(hol[d] || 'нерабочий')}</i>` : ''}</div>
      ${shown.map((l) => `<button class="${evClass(l)}" data-id="${l.id}" title="${esc(evTip(l))}"><b>${l.start_time}</b> ${esc(l.group_name)}</button>`).join('')}
      ${list.length > 3 ? `<button class="more" data-day="${d}">ещё ${list.length - 3}</button>` : ''}</div>`;
  }
  return `<div class="mgrid"><div class="mhead">${WD.map((n) => `<div>${n}</div>`).join('')}</div><div class="mbody">${cells}</div></div>`;
}

const TG = { start: 8 * 60, end: 21 * 60, k: 0.8 }; // шкала времени: 8:00–21:00, 0,8 px на минуту
function timeGrid(f, byDate, hol, t) {
  const { from, to } = calRange(f);
  const days = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const height = (TG.end - TG.start) * TG.k;
  const labels = []; for (let m = TG.start; m < TG.end; m += 60) labels.push(`<div style="top:${(m - TG.start) * TG.k}px">${fromMin(m)}</div>`);
  const heads = days.map((d) => `<div class="${d === t ? 'today' : ''} ${hol[d] !== undefined ? 'hol' : ''}"><b>${WD[isoWd(d) - 1]}</b> ${dParts(d).day} ${MONTHS_G[dParts(d).m].slice(0, 3)}${hol[d] !== undefined ? `<br><i>${esc(hol[d] || 'нерабочий')}</i>` : ''}</div>`).join('');
  const cols = days.map((d) => {
    const evs = layoutDay(byDate[d] || []).map(({ l, s, e, lane, n }) => {
      const top = Math.max(0, (s - TG.start) * TG.k), h = Math.max(26, (e - s) * TG.k - 2);
      const detail = f.scale === 'day';
      return `<button class="${evClass(l)}" data-id="${l.id}" title="${esc(evTip(l))}" style="top:${top}px;height:${h}px;left:calc(${(lane * 100) / n}% + 2px);width:calc(${100 / n}% - 4px)">
        <b>${l.start_time}</b> ${esc(l.group_name)}<span>${esc(l.teacher_name)}${l.substitute_name ? ` → ${esc(l.substitute_name)}` : ''}</span>${detail ? `<span>${esc(l.room_name || '')} · ${l.hours} ч. · ${esc(l.status_ru)}${l.lost ? ' · не состоится' : ''}</span>` : ''}</button>`;
    }).join('');
    return `<div class="tcol ${d === t ? 'today' : ''} ${hol[d] !== undefined ? 'hol' : ''}" data-date="${d}" style="height:${height}px">${evs}</div>`;
  }).join('');
  return `<div class="tgrid ${f.scale}"><div class="thead"><div class="corner"></div>${heads}</div><div class="tbody"><div class="ttimes" style="height:${height}px">${labels.join('')}</div>${cols}</div></div>`;
}

VIEWS.schedule = async () => {
  const t = state.meta.today;
  const f = (state.sch ||= {});
  Object.assign(f, { from: f.from || addDays(t, -7), to: f.to || addDays(t, 30), group_id: f.group_id || '', teacher_id: f.teacher_id || '', mode: f.mode || 'list', scale: f.scale || 'month', anchor: f.anchor || t });
  const cal = f.mode === 'cal';
  const range = cal ? calRange(f) : { from: f.from, to: f.to };
  const qs = new URLSearchParams({ from: range.from, to: range.to, ...(f.group_id ? { group_id: f.group_id } : {}), ...(f.teacher_id ? { teacher_id: f.teacher_id } : {}) });
  const [rows, days] = await Promise.all([api('/lessons?' + qs), cal ? api('/calendar') : Promise.resolve([])]);
  const hol = Object.fromEntries(days.map((d) => [d.day, d.title]));
  const byDate = {}; rows.forEach((l) => (byDate[l.lesson_date] ||= []).push(l));
  const sel = (id, label, list, key, cur) => `<label>${label}<select id="${id}">${list.map((o) => `<option value="${o.value}" ${String(o.value) === String(cur) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
  const filters = sel('fGroup', 'Группа', opt(state.refs.groups, 'name', 'Все'), 'group_id', f.group_id) + sel('fTeacher', 'Педагог', opt(state.refs.teachers, 'full_name', 'Все'), 'teacher_id', f.teacher_id);
  const seg = (items, cur, attr) => `<div class="seg">${items.map(([k, n]) => `<button data-${attr}="${k}" class="${k === cur ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  const toolbar = cal
    ? `<div class="filters">${seg([['month', 'Месяц'], ['week', 'Неделя'], ['day', 'День']], f.scale, 'scale')}
        <div class="seg"><button id="calPrev" title="Назад">‹</button><button id="calToday">Сегодня</button><button id="calNext" title="Вперёд">›</button></div>
        <h2 class="caltitle">${esc(calTitle(f))}</h2><span style="flex:1"></span>${filters}</div>`
    : `<div class="filters"><label>С<input type="date" id="fFrom" value="${f.from}"></label><label>По<input type="date" id="fTo" value="${f.to}"></label>${filters}<button id="fApply">Показать</button></div>`;

  let body;
  if (cal) {
    body = f.scale === 'month' ? monthGrid(f, byDate, hol, t) : timeGrid(f, byDate, hol, t);
    body += `<p class="small muted legend"><span class="chip planned">запланировано</span> <span class="chip done">проведено</span> <span class="chip cancelled">отменено</span> <span class="chip warn">пунктир — не состоится (отсутствие или нерабочий день)</span> · нажмите на занятие, чтобы открыть, на свободное место — чтобы добавить</p>`;
  } else {
    body = `<div class="tablewrap"><table><thead><tr><th>Дата</th><th>Время</th><th>Группа</th><th>Педагог</th><th>Кабинет</th><th class="num">Ч.</th><th>Статус</th><th></th></tr></thead><tbody>
    ${rows.map((l) => `<tr><td>${WD[isoWd(l.lesson_date) - 1]}, ${ru(l.lesson_date)}</td><td>${l.start_time}</td><td>${esc(l.group_name)}</td>
      <td>${esc(l.teacher_name)}${l.substitute_name ? `<br><span class="small">замена: <b>${esc(l.substitute_name)}</b></span>` : ''}</td><td>${esc(l.room_name || '—')}</td><td class="num">${l.hours}</td><td>${lessonStatusChips(l)}</td>
      <td style="white-space:nowrap">${l.status !== 'moved' ? `${l.status !== 'done' && l.lesson_date <= t ? `<button class="sm" data-mark="done" data-id="${l.id}">Проведено</button> ` : ''}${l.status !== 'cancelled' ? `<button class="sm" data-mark="cancelled" data-id="${l.id}">Отменить</button> ` : `<button class="sm" data-mark="planned" data-id="${l.id}">Вернуть</button> `}
        <button class="sm" data-edit="${l.id}">Изменить</button> <button class="sm danger" data-del="${l.id}">×</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Нет занятий за выбранный период</td></tr>'}
    </tbody></table></div>${rows.length >= 1000 ? '<p class="small muted">Показаны первые 1000 занятий — сузьте период.</p>' : ''}`;
  }

  $('#view').innerHTML = head('Расписание', 'Занятия, статусы, проверка конфликтов',
    `${seg([['list', 'Список'], ['cal', 'Календарь']], f.mode, 'mode')}<button id="addL" class="primary">Добавить занятие</button><button id="genL">Сформировать расписание</button>`) +
    `<div class="card">${toolbar}</div><div class="card ${cal ? 'calcard' : ''}">${body}</div>`;

  /* общие обработчики */
  $('#view').onclick = (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.mode) { f.mode = b.dataset.mode; render(); }
  };
  $('#fGroup').onchange = (e) => { f.group_id = e.target.value; render(); };
  $('#fTeacher').onchange = (e) => { f.teacher_id = e.target.value; render(); };
  $('#addL').onclick = () => addLesson({ lesson_date: cal ? f.anchor : t });
  $('#genL').onclick = () => openForm({
    title: 'Сформировать расписание группы', submit: 'Сформировать',
    fields: [
      { name: 'group_id', label: 'Группа', type: 'select', options: opt(state.refs.groups), required: true },
      { name: 'teacher_id', label: 'Педагог', type: 'select', options: opt(state.refs.teachers, 'full_name'), required: true },
      { name: 'room_id', label: 'Кабинет', type: 'select', options: opt(state.refs.rooms, 'name', '— не указан —') },
      { name: 'weekdays', label: 'Дни недели', type: 'checks', options: WD.slice(0, 6).map((n, i) => ({ value: i + 1, label: n })), value: [], required: true },
      { name: 'start_time', label: 'Время начала', type: 'time', value: '15:00', required: true },
      { name: 'hours', label: 'Академических часов в занятии', type: 'number', value: 2, min: 1, max: 4, required: true },
      { name: 'date_from', label: 'С даты', type: 'date', value: t, required: true },
      { name: 'date_to', label: 'По дату', type: 'date', value: addDays(t, 120), required: true, hint: 'Генерация остановится, когда будут набраны часы программы' },
    ],
    onSubmit: async (v) => {
      const r = await api('/lessons/generate', { method: 'POST', body: { ...v, weekdays: v.weekdays.map(Number), hours: Number(v.hours) } });
      toast(`Создано занятий: ${r.created} (${r.hours} ч.)${r.skipped.length ? `, пропущено: ${r.skipped.length}` : ''}${r.plan_reached ? '. План программы набран' : ''}`);
      render();
    },
  });

  if (!cal) {
    $('#fApply').onclick = () => { Object.assign(f, { from: $('#fFrom').value, to: $('#fTo').value }); render(); };
    $('tbody').onclick = (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      const id = Number(b.dataset.id || b.dataset.edit || b.dataset.del);
      if (b.dataset.mark) markLesson(id, b.dataset.mark);
      if (b.dataset.del) deleteLesson(id);
      if (b.dataset.edit) editLesson(rows.find((x) => x.id === id));
    };
    return;
  }

  /* календарь: переключение масштаба, навигация, клики */
  const step = (dir) => {
    if (f.scale === 'day') f.anchor = addDays(f.anchor, dir);
    else if (f.scale === 'week') f.anchor = addDays(f.anchor, 7 * dir);
    else { const p = dParts(f.anchor); f.anchor = new Date(Date.UTC(p.y, p.m + dir, 1)).toISOString().slice(0, 10); }
    render();
  };
  $('#calPrev').onclick = () => step(-1); $('#calNext').onclick = () => step(1);
  $('#calToday').onclick = () => { f.anchor = t; render(); };
  $('.filters').onclick = (ev) => { const b = ev.target.closest('button[data-scale]'); if (b) { f.scale = b.dataset.scale; render(); } };
  const byId = Object.fromEntries(rows.map((l) => [l.id, l]));
  $('.calcard').onclick = (ev) => {
    const evb = ev.target.closest('button.ev'), more = ev.target.closest('button.more');
    if (evb) { openLessonDialog(byId[evb.dataset.id]); return; }
    if (more) { f.scale = 'day'; f.anchor = more.dataset.day; render(); return; }
    const col = ev.target.closest('.tcol');
    if (col) {
      const y = ev.clientY - col.getBoundingClientRect().top;
      const m = Math.min(TG.end - 60, Math.max(TG.start, Math.round((TG.start + y / TG.k) / 60) * 60));
      addLesson({ lesson_date: col.dataset.date, start_time: fromMin(m) });
      return;
    }
    const cell = ev.target.closest('.cell');
    if (cell) addLesson({ lesson_date: cell.dataset.date });
  };
};

/* ---------- справочники ---------- */
const REF_TABS = [['teachers', 'Педагоги'], ['programs', 'Программы'], ['groups', 'Группы'], ['rooms', 'Кабинеты'], ['calendar', 'Календарь']];
VIEWS.refs = async () => {
  const tab = state.refTab;
  const tabs = `<div class="tabs">${REF_TABS.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  let body = '', add = null, handler = null;
  const R = state.refs;
  const actions = (id) => `<button class="sm" data-edit="${id}">Изменить</button> <button class="sm danger" data-del="${id}">Удалить</button>`;
  if (tab === 'teachers') {
    body = `<table><thead><tr><th>ФИО</th><th>Квалификация</th><th class="num">Макс. ч/нед</th><th>Допуск к программам</th><th>Логин</th><th></th></tr></thead><tbody>${R.teachers.map((t) => `<tr><td>${esc(t.full_name)}</td><td>${esc(t.qualification)}</td><td class="num">${t.max_hours_week}</td>
      <td>${t.program_ids.map((p) => chip('', nameOf(R.programs, p))).join(' ')}</td><td>${esc(t.login || '—')}</td><td style="white-space:nowrap">${actions(t.id)} <button class="sm" data-pass="${t.id}">Пароль</button></td></tr>`).join('')}</tbody></table>`;
    const tf = (t = {}) => [
      { name: 'full_name', label: 'ФИО', value: t.full_name, required: true },
      { name: 'qualification', label: 'Квалификация', value: t.qualification },
      { name: 'max_hours_week', label: 'Максимум академических часов в неделю', type: 'number', value: t.max_hours_week || 18, min: 1, max: 60, required: true },
      { name: 'program_ids', label: 'Допуск к программам', type: 'checks', options: opt(R.programs), value: t.program_ids || [] },
      ...(t.id ? [] : [{ name: 'login', label: 'Логин для входа (необязательно)', hint: 'Если указать, будет создан личный кабинет педагога' }, { name: 'password', label: 'Пароль (не менее 6 символов)', type: 'password' }]),
    ];
    add = () => openForm({ title: 'Новый педагог', fields: tf(), onSubmit: async (v) => { await api('/teachers', { method: 'POST', body: { ...v, max_hours_week: Number(v.max_hours_week) } }); await loadRefs(); render(); } });
    handler = (b) => {
      const id = Number(b.dataset.edit || b.dataset.del || b.dataset.pass); const t = R.teachers.find((x) => x.id === id);
      if (b.dataset.edit) openForm({ title: 'Изменить педагога', fields: tf(t), onSubmit: async (v) => { await api('/teachers/' + id, { method: 'PUT', body: { ...v, max_hours_week: Number(v.max_hours_week), id } }); await loadRefs(); render(); } });
      if (b.dataset.del) confirmDo('Удалить педагога?', async () => { await api('/teachers/' + id, { method: 'DELETE' }); await loadRefs(); render(); });
      if (b.dataset.pass) openForm({ title: 'Пароль для ' + t.full_name, fields: [...(t.login ? [] : [{ name: 'login', label: 'Логин', required: true }]), { name: 'password', label: 'Новый пароль (не менее 6 символов)', type: 'password', required: true }], onSubmit: async (v) => { await api(`/teachers/${id}/password`, { method: 'POST', body: v }); toast('Пароль сохранён'); await loadRefs(); render(); } });
    };
  } else if (tab === 'calendar') {
    const days = await api('/calendar');
    body = `<p class="muted">Нерабочие дни: занятия на эти даты не состоятся и не учитываются в прогнозе.</p><table><thead><tr><th>Дата</th><th>Название</th><th></th></tr></thead><tbody>${days.map((d) => `<tr><td>${WD[isoWd(d.day) - 1]}, ${ru(d.day)}</td><td>${esc(d.title)}</td><td><button class="sm danger" data-delday="${esc(d.day)}">Удалить</button></td></tr>`).join('') || '<tr><td colspan="3" class="muted">Нет данных</td></tr>'}</tbody></table>`;
    add = () => openForm({ title: 'Нерабочий день', fields: [{ name: 'day', label: 'Дата', type: 'date', required: true }, { name: 'title', label: 'Название' }], onSubmit: async (v) => { await api('/calendar', { method: 'POST', body: v }); render(); } });
    handler = (b) => { if (b.dataset.delday) confirmDo('Удалить дату из календаря?', async () => { await api('/calendar/' + b.dataset.delday, { method: 'DELETE' }); render(); }); };
  } else {
    const cfg = {
      programs: { title: 'программу', cols: [['Название', (x) => esc(x.name)], ['Всего часов', (x) => x.total_hours, 'num']], fields: (x = {}) => [{ name: 'name', label: 'Название', value: x.name, required: true }, { name: 'total_hours', label: 'Всего академических часов', type: 'number', value: x.total_hours || 144, min: 1, max: 2000, required: true }] },
      groups: { title: 'группу', cols: [['Название', (x) => esc(x.name)], ['Программа', (x) => esc(nameOf(R.programs, x.program_id))]], fields: (x = {}) => [{ name: 'name', label: 'Название', value: x.name, required: true }, { name: 'program_id', label: 'Образовательная программа', type: 'select', options: opt(R.programs), value: x.program_id, required: true }] },
      rooms: { title: 'кабинет', cols: [['Название', (x) => esc(x.name)]], fields: (x = {}) => [{ name: 'name', label: 'Название', value: x.name, required: true }] },
    }[tab];
    body = `<table><thead><tr>${cfg.cols.map((c) => `<th class="${c[2] || ''}">${c[0]}</th>`).join('')}<th></th></tr></thead><tbody>${R[tab].map((x) => `<tr>${cfg.cols.map((c) => `<td class="${c[2] || ''}">${c[1](x)}</td>`).join('')}<td style="white-space:nowrap">${actions(x.id)}</td></tr>`).join('')}</tbody></table>`;
    const prep = (v) => ({ ...v, ...(v.total_hours ? { total_hours: Number(v.total_hours) } : {}), ...(v.program_id ? { program_id: Number(v.program_id) } : {}) });
    add = () => openForm({ title: 'Новая ' + (tab === 'rooms' ? 'запись: кабинет' : cfg.title.replace('ю', 'я')), fields: cfg.fields(), onSubmit: async (v) => { await api('/' + tab, { method: 'POST', body: prep(v) }); await loadRefs(); render(); } });
    handler = (b) => {
      const id = Number(b.dataset.edit || b.dataset.del);
      if (b.dataset.edit) openForm({ title: 'Изменить', fields: cfg.fields(R[tab].find((x) => x.id === id)), onSubmit: async (v) => { await api(`/${tab}/${id}`, { method: 'PUT', body: prep(v) }); await loadRefs(); render(); } });
      if (b.dataset.del) confirmDo('Удалить запись?', async () => { await api(`/${tab}/${id}`, { method: 'DELETE' }); await loadRefs(); render(); });
    };
  }
  $('#view').innerHTML = head('Справочники', 'Педагоги, программы, группы, кабинеты, календарь', '<button id="addRef" class="primary">Добавить</button>') + tabs + `<div class="card"><div class="tablewrap">${body}</div></div>`;
  $('#addRef').onclick = add;
  $('.tabs').onclick = (ev) => { const b = ev.target.closest('button'); if (b) { state.refTab = b.dataset.tab; render(); } };
  $('.card').onclick = (ev) => { const b = ev.target.closest('button'); if (b) handler(b); };
};

/* ---------- отсутствия ---------- */
VIEWS.absences = async () => {
  const rows = await api('/absences');
  $('#view').innerHTML = head('Отсутствия педагогов', 'Больничные, отпуска, командировки и другие причины', '<button id="addA" class="primary">Зарегистрировать отсутствие</button>') +
    `<div class="card"><div class="tablewrap"><table><thead><tr><th>Педагог</th><th>Вид</th><th>С</th><th>По</th><th></th></tr></thead><tbody>${rows.map((a) => `<tr><td>${esc(a.teacher_name)}</td><td>${esc(a.kind)}</td><td>${ru(a.date_from)}</td><td>${ru(a.date_to)}</td><td><button class="sm danger" data-del="${a.id}">Удалить</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Отсутствий нет</td></tr>'}</tbody></table></div></div>`;
  $('#addA').onclick = () => openForm({
    title: 'Новое отсутствие', submit: 'Зарегистрировать',
    fields: [
      { name: 'teacher_id', label: 'Педагог', type: 'select', options: opt(state.refs.teachers, 'full_name'), required: true },
      { name: 'kind', label: 'Вид отсутствия', type: 'select', options: state.meta.absence_kinds.map((k) => ({ value: k, label: k })), required: true },
      { name: 'date_from', label: 'С даты', type: 'date', value: state.meta.today, required: true },
      { name: 'date_to', label: 'По дату', type: 'date', value: state.meta.today, required: true },
    ],
    onSubmit: async (v) => {
      const r = await api('/absences', { method: 'POST', body: { ...v, teacher_id: Number(v.teacher_id) } });
      toast(r.affected_lessons ? `Затронуто занятий: ${r.affected_lessons} (${r.affected_hours} ч.). Пересчитайте рекомендации.` : 'Отсутствие зарегистрировано, занятий не затронуто');
      render();
    },
  });
  $('tbody').onclick = (ev) => { const b = ev.target.closest('button[data-del]'); if (b) confirmDo('Удалить запись об отсутствии?', async () => { await api('/absences/' + b.dataset.del, { method: 'DELETE' }); render(); }); };
};

/* ---------- рекомендации ---------- */
async function openRecommendationPreview(id) {
  const dlg = $('#dlg');
  const data = await api('/recommendations/' + id + '/preview');
  if (route() !== 'recs' || state.user?.role !== 'admin' || dlg.open) return;
  const line = (l) => l ? esc(`${ru(l.date)} в ${l.start_time} · ${l.teacher_name} · ${l.hours} ч.${l.room_name ? ` · ${l.room_name}` : ''}`) : 'Не было занятия';
  const hours = (n) => esc(fmtNum(n));
  dlg.classList.add('recommendation-preview');
  dlg.setAttribute('aria-labelledby', 'previewTitle');
  dlg.addEventListener('close', () => {
    dlg.classList.remove('recommendation-preview');
    dlg.removeAttribute('aria-labelledby');
  }, { once: true });
  dlg.innerHTML = `<form method="dialog">
    <div class="dlg-body">
      <h2 id="previewTitle">Что изменится: ${esc(data.before.group_name)}</h2>
      <p class="muted">До ${esc(ru(data.after.until))} · цель ${hours(data.after.target)} ч. Расписание ещё не изменено.</p>
      <div class="preview-metrics">
        <div class="kpi"><small>Прогноз выполнения</small><b>${hours(data.before.expected)} → ${hours(data.after.expected)} ч.</b></div>
        <div class="kpi"><small>Будет закрыто</small><b>${hours(data.covered_hours)} ч.</b></div>
        <div class="kpi"><small>Остаток дефицита</small><b>${hours(data.before.deficit)} → ${hours(data.after.deficit)} ч.</b></div>
      </div>
      <h3>Занятия: было → станет</h3>
      <ul class="preview-changes">${data.changes.map((item) => `<li>
        <strong>${esc(item.label)}</strong><span>Было: ${line(item.before)}</span><span>Станет: ${line(item.after)}</span>
      </li>`).join('')}</ul>
      <h3>Нагрузка педагогов по неделям</h3>
      ${data.teacher_weeks.length ? `<div class="preview-table" tabindex="0" role="region" aria-label="Изменения недельной нагрузки"><table>
        <thead><tr><th>Педагог</th><th>Неделя с</th><th>Было → станет</th><th>Лимит</th></tr></thead>
        <tbody>${data.teacher_weeks.map((row) => `<tr><td>${esc(row.teacher_name)}</td><td>${esc(ru(row.week_start))}</td>
          <td>${hours(row.before)} → ${hours(row.after)} ч. (${row.delta > 0 ? '+' : ''}${hours(row.delta)})</td><td>${hours(row.max_hours)} ч.</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted">Суммарная нагрузка педагогов по неделям не изменится.</p>'}
      <p class="err" id="previewError" role="alert"></p>
    </div>
    <div class="dlg-foot"><button type="button" id="previewCancel" autofocus>Закрыть</button><button type="submit" class="primary" id="previewAccept">Применить к расписанию</button></div>
  </form>`;
  $('#previewCancel', dlg).onclick = () => dlg.close();
  $('form', dlg).onsubmit = async (event) => {
    event.preventDefault();
    $('#previewAccept', dlg).disabled = true;
    try {
      const result = await api('/recommendations/' + id + '/accept', { method: 'POST', body: { preview_version: data.version } });
      dlg.close();
      toast(`Расписание скорректировано. Прогноз группы: ${fmtNum(result.forecast.percent_forecast)} %`);
      render();
    } catch (error) {
      $('#previewError', dlg).textContent = error.message;
    }
  };
  dlg.showModal();
}

VIEWS.recs = async () => {
  const recs = await api('/recommendations');
  const byGroup = {};
  recs.forEach((r) => (byGroup[r.group_id] ||= []).push(r));
  $('#view').innerHTML = head('Рекомендации по компенсации дефицита', 'Система предлагает варианты, решение принимает администратор', `<label class="small muted">Горизонт ${hzSelect('hz')}</label><button id="calc" class="primary">Пересчитать рекомендации</button>`) +
    (Object.keys(byGroup).length ? Object.values(byGroup).map((list) => {
      const f = list[0].details.forecast;
      return `<div class="card"><h2>${esc(list[0].group_name)} <span class="muted small">— ${esc(f.program_name)}</span></h2>
        <p>Прогноз ${HZ[f.horizon]}: <b>${fmtNum(f.percent_forecast)} %</b> (${f.expected} из ${f.target} ч.), дефицит <b>${f.deficit} ч.</b></p>
        ${list.map((r, i) => { const v = r.details; return `<div class="variant ${i === 0 ? 'best' : ''}"><div class="head" style="margin:0"><div><b>${i === 0 ? '★ ' : ''}${esc(r.kind)}</b>
          <span class="muted small"> · компенсирует ${r.hours} из ${v.deficit} ч. · изменений расписания: ${v.changes} · дополнительных часов: ${v.extra_hours} · оценка ${fmtNum(r.score)}</span> ${v.covers_all ? chip('ok', 'покрывает весь дефицит') : chip('warn', 'покрывает частично')}</div>
          <div class="bar-actions"><button class="primary sm" data-preview="${r.id}">Предпросмотр</button><button class="sm" data-rej="${r.id}">Отклонить</button></div></div>
          <ul>${v.items.map((it) => `<li>${esc(it.text)}</li>`).join('')}</ul></div>`; }).join('')}</div>`;
    }).join('') : '<div class="card"><p class="muted">Нет активных рекомендаций. Нажмите «Пересчитать рекомендации», чтобы система проверила группы с риском невыполнения программы.</p></div>');
  $('#hz').onchange = (e) => { state.hz = e.target.value; };
  $('#calc').onclick = () => run(async () => { const r = await api('/recommendations/calc', { method: 'POST', body: { horizon: state.hz } }); toast(r.variants ? `Подготовлено вариантов: ${r.variants} (групп: ${r.groups})` : 'Групп с риском не найдено'); render(); });
  $('#view').onclick = (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.preview) run(async () => {
      b.disabled = true;
      try { await openRecommendationPreview(b.dataset.preview); }
      finally { b.disabled = false; }
    });
    if (b.dataset.rej) run(async () => { await api(`/recommendations/${b.dataset.rej}/reject`, { method: 'POST', body: {} }); render(); });
  };
};

/* ---------- отчёты и настройки ---------- */
VIEWS.reports = async () => {
  $('#view').innerHTML = head('Отчёты', 'Выгрузка в CSV (открывается в Excel)') +
    `<div class="card"><h2>Выполнение программ по группам</h2><p class="muted">Цель, проведено, ожидаемое выполнение, не состоявшиеся часы, дефицит и признак риска.</p>
      <div class="bar-actions"><label class="small muted">Горизонт ${hzSelect('hz')}</label><a class="btn primary" id="dl1" href="#">Скачать groups.csv</a></div></div>
    <div class="card"><h2>Загрузка педагогов</h2><p class="muted">Часы и загрузка каждого педагога на ближайшие 4 недели.</p><a class="btn primary" href="/api/reports/teachers.csv">Скачать teachers.csv</a></div>`;
  const upd = () => { $('#dl1').href = '/api/reports/groups.csv?horizon=' + $('#hz').value; };
  $('#hz').onchange = (e) => { state.hz = e.target.value; upd(); }; upd();
};
const SET_FIELDS = [
  ['risk_threshold', 'Порог риска, % прогнозного выполнения', 'number'], ['year_start', 'Начало учебного года', 'date'], ['year_end', 'Конец учебного года', 'date'], ['half_end', 'Конец полугодия', 'date'],
  ['day_start', 'Начало рабочего дня для занятий', 'time'], ['day_end', 'Окончание рабочего дня', 'time'], ['slot_step', 'Шаг подбора времени, мин (15, 30, 45, 60, 90)', 'number'],
  ['working_days', 'Рабочие дни недели (1 — понедельник … 7 — воскресенье)', 'text'], ['max_group_hours_day', 'Максимум часов группы в день', 'number'], ['search_days', 'Горизонт поиска свободного времени, дней', 'number'],
  ['w_compensation', 'Вес критерия «компенсированный дефицит» (0–1)', 'number'], ['w_changes', 'Вес критерия «число изменений» (0–1)', 'number'], ['w_extra', 'Вес критерия «дополнительная нагрузка» (0–1)', 'number'],
];
VIEWS.settings = async () => {
  const s = await api('/settings');
  $('#view').innerHTML = head('Настройки', 'Параметры расчёта прогноза и ранжирования вариантов') +
    `<div class="card"><form id="sf" novalidate class="grid g2">${SET_FIELDS.map(([k, t, ty]) => `<div class="field"><label for="s_${k}">${esc(t)}</label><input id="s_${k}" name="${k}" type="${ty}" step="any" value="${esc(s[k])}"></div>`).join('')}
    <div style="grid-column:1/-1"><div class="err" id="serr"></div><button class="primary">Сохранить</button></div></form></div>`;
  $('#sf').onsubmit = async (ev) => {
    ev.preventDefault();
    const body = Object.fromEntries(SET_FIELDS.map(([k]) => [k, $('#s_' + k).value]));
    try { await api('/settings', { method: 'PUT', body }); $('#serr').textContent = ''; toast('Настройки сохранены'); } catch (e) { $('#serr').textContent = e.message; }
  };
};

/* ---------- кабинет педагога ---------- */
VIEWS.my = async () => {
  const t = state.meta.today;
  const f = (state.mySch ||= { from: addDays(t, -7), to: addDays(t, 14) });
  const rows = await api(`/lessons?from=${f.from}&to=${f.to}`);
  $('#view').innerHTML = head('Моё расписание', 'Отмечайте проведённые занятия — это влияет на прогноз выполнения программ') +
    `<div class="card"><div class="filters"><label>С<input type="date" id="fFrom" value="${f.from}"></label><label>По<input type="date" id="fTo" value="${f.to}"></label><button id="fApply">Показать</button></div></div>
    <div class="card"><div class="tablewrap"><table><thead><tr><th>Дата</th><th>Время</th><th>Группа</th><th>Кабинет</th><th class="num">Ч.</th><th>Статус</th><th></th></tr></thead><tbody>
    ${rows.map((l) => {
      const mine = (l.substitute_id || l.teacher_id) === state.user.teacher_id;
      const note = l.substitute_id === state.user.teacher_id ? '<br><span class="small">вы ведёте замену</span>' : (l.substitute_id ? `<br><span class="small">заменяет: ${esc(l.substitute_name)}</span>` : '');
      return `<tr><td>${WD[isoWd(l.lesson_date) - 1]}, ${ru(l.lesson_date)}</td><td>${l.start_time}</td><td>${esc(l.group_name)}${note}</td><td>${esc(l.room_name || '—')}</td><td class="num">${l.hours}</td><td>${lessonStatusChips(l)}</td>
      <td style="white-space:nowrap">${mine && l.status !== 'moved' ? `${l.status !== 'done' && l.lesson_date <= t ? `<button class="sm primary" data-mark="done" data-id="${l.id}">Проведено</button> ` : ''}${l.status !== 'cancelled' ? `<button class="sm" data-mark="cancelled" data-id="${l.id}">Не состоялось</button>` : `<button class="sm" data-mark="planned" data-id="${l.id}">Вернуть</button>`}` : ''}</td></tr>`;
    }).join('') || '<tr><td colspan="7" class="muted">Занятий за период нет</td></tr>'}</tbody></table></div></div>`;
  $('#fApply').onclick = () => { Object.assign(f, { from: $('#fFrom').value, to: $('#fTo').value }); render(); };
  $('tbody').onclick = (ev) => { const b = ev.target.closest('button[data-mark]'); if (b) run(async () => { await api(`/lessons/${b.dataset.id}/mark`, { method: 'POST', body: { status: b.dataset.mark } }); render(); }); };
};
VIEWS.load = async () => {
  const d = await api('/analytics/teacher');
  const cur = d.weeks[2];
  $('#view').innerHTML = head('Моя нагрузка', 'Часы по неделям относительно вашего максимума') +
    `<div class="grid g5" style="margin-bottom:16px"><div class="kpi"><b>${cur.hours} / ${cur.max_hours}</b>часов на текущей неделе</div><div class="kpi ${cur.overload ? 'bad' : ''}"><b>${fmtNum(cur.percent)} %</b>загрузка недели</div><div class="kpi"><b>${d.done_hours}</b>часов проведено с начала года</div></div>
    <div class="card"><h2>Недельная нагрузка, ч</h2><div class="chart-box"><canvas id="ch1"></canvas></div></div>`;
  mkChart($('#ch1'), {
    type: 'bar',
    data: { labels: d.weeks.map((w) => ru(w.week_start)), datasets: [
      { label: 'Часов', data: d.weeks.map((w) => w.hours), backgroundColor: d.weeks.map((w) => (w.overload ? '#d64545' : '#2f6fed')) },
      { type: 'line', label: 'Максимум', data: d.weeks.map((w) => w.max_hours), borderColor: '#d98a00', borderDash: [6, 4], pointRadius: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true }, x: { title: { display: true, text: 'неделя с (понедельник)' } } } },
  });
};

/* ---------- уведомления ---------- */
VIEWS.notes = async () => {
  const list = await api('/notifications');
  $('#view').innerHTML = head('Уведомления', 'Риски невыполнения нагрузки, замены и изменения расписания') +
    (list.length ? list.map((n) => `<div class="note ${n.level === 'danger' ? 'danger' : n.level === 'warn' ? 'warn' : ''}">${esc(n.text)}</div>`).join('') : '<div class="card muted">Новых уведомлений нет</div>');
};

/* ---------- запуск ---------- */
(async () => {
  try { state.user = await api('/me'); await start(); } catch (e) { state.user = null; render(); }
})();
