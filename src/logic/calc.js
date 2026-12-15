'use strict';
const D = require('./dates');

/** Загружает настройки как объект с числами там, где это нужно. */
function loadSettings(db) {
  const o = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) o[r.key] = r.value;
  return {
    ...o,
    risk_threshold: Number(o.risk_threshold),
    slot_step: Number(o.slot_step),
    max_group_hours_day: Number(o.max_group_hours_day),
    search_days: Number(o.search_days),
    w_compensation: Number(o.w_compensation),
    w_changes: Number(o.w_changes),
    w_extra: Number(o.w_extra),
    working_days: String(o.working_days).split(',').map(Number).filter(Boolean),
  };
}

/** Собирает в память всё, что нужно для расчётов (данные небольшие). */
function buildContext(db, today = D.todayISO()) {
  const settings = loadSettings(db);
  const lessons = db.prepare('SELECT * FROM lessons').all();
  const lessonsByGroup = {};
  for (const l of lessons) (lessonsByGroup[l.group_id] ||= []).push(l);
  const teachers = db.prepare('SELECT * FROM teachers').all();
  const programs = db.prepare('SELECT * FROM programs').all();
  const rooms = db.prepare('SELECT * FROM rooms').all();
  const groups = db.prepare('SELECT * FROM groups').all();
  const admissions = {};
  for (const r of db.prepare('SELECT * FROM teacher_programs').all()) {
    (admissions[r.teacher_id] ||= new Set()).add(r.program_id);
  }
  return {
    today, settings, lessons, lessonsByGroup, teachers, programs, rooms, groups, admissions,
    absences: db.prepare('SELECT * FROM absences').all(),
    holidays: new Set(db.prepare('SELECT day FROM calendar_days').all().map((r) => r.day)),
    teacherById: Object.fromEntries(teachers.map((t) => [t.id, t])),
    programById: Object.fromEntries(programs.map((p) => [p.id, p])),
    roomById: Object.fromEntries(rooms.map((r) => [r.id, r])),
    groupById: Object.fromEntries(groups.map((g) => [g.id, g])),
  };
}

const effTeacher = (l) => l.substitute_id || l.teacher_id;

function isAbsent(ctx, teacherId, date) {
  return ctx.absences.some((a) => a.teacher_id === teacherId && a.date_from <= date && date <= a.date_to);
}

/** Причина, по которой запланированное занятие не состоится: 'holiday', 'absence' или null. */
function lostReason(ctx, l) {
  if (ctx.holidays.has(l.lesson_date)) return 'holiday';
  if (isAbsent(ctx, effTeacher(l), l.lesson_date)) return 'absence';
  return null;
}

function horizonDate(settings, horizon, today) {
  if (horizon === 'month') {
    const e = D.endOfMonth(today);
    return e < settings.year_end ? e : settings.year_end;
  }
  if (horizon === 'half') {
    return today <= settings.half_end ? settings.half_end : settings.year_end;
  }
  return settings.year_end;
}

/**
 * Прогноз выполнения программы группой к концу горизонта (month | half | year).
 * Ожидаемое выполнение = проведено + часы будущих занятий, которые состоятся.
 * Дефицит = цель − ожидаемое выполнение.
 */
function forecastGroup(ctx, group, horizon = 'year') {
  const s = ctx.settings;
  const until = horizonDate(s, horizon, ctx.today);
  const program = ctx.programById[group.program_id];
  const ls = ctx.lessonsByGroup[group.id] || [];
  let done = 0, future = 0, lost = 0, scheduled = 0, unmarked = 0;
  for (const l of ls) {
    if (!l.is_compensation && l.lesson_date <= until) scheduled += l.hours;
    if (l.status === 'done' && l.lesson_date <= until) done += l.hours;
    if (l.status !== 'planned') continue;
    if (l.lesson_date < ctx.today) { unmarked += l.hours; continue; }
    if (l.lesson_date > until) continue;
    if (lostReason(ctx, l)) lost += l.hours; else future += l.hours;
  }
  const target = horizon === 'year' ? program.total_hours : scheduled;
  const expected = done + future;
  const deficit = Math.max(0, target - expected);
  const pct = (x) => (target > 0 ? Math.round((x / target) * 1000) / 10 : 0);
  const percentForecast = pct(expected);
  return {
    group_id: group.id, group_name: group.name, program_id: program.id, program_name: program.name,
    horizon, until, target, done, expected, lost_hours: lost, unmarked_hours: unmarked, deficit,
    percent_done: pct(done), percent_forecast: percentForecast,
    risk: target > 0 && percentForecast < s.risk_threshold,
  };
}

/** Нагрузка педагога за неделю, начинающуюся с monday (часы, которые состоятся). */
function teacherWeekLoad(ctx, teacher, monday) {
  const to = D.addDays(monday, 6);
  let hours = 0;
  for (const l of ctx.lessons) {
    if (l.lesson_date < monday || l.lesson_date > to) continue;
    if (l.status !== 'planned' && l.status !== 'done') continue;
    if (effTeacher(l) !== teacher.id) continue;
    if (l.status === 'planned' && lostReason(ctx, l)) continue;
    hours += l.hours;
  }
  return {
    teacher_id: teacher.id, full_name: teacher.full_name, week_start: monday, hours,
    max_hours: teacher.max_hours_week, percent: Math.round((hours / teacher.max_hours_week) * 1000) / 10,
    overload: hours > teacher.max_hours_week,
  };
}

/** Занятость: для каждой даты — список занятий, которые реально состоятся. */
function buildOccupancy(ctx, fromDate) {
  const byDate = new Map();
  for (const l of ctx.lessons) {
    if (l.lesson_date < fromDate) continue;
    if (l.status !== 'planned' && l.status !== 'done') continue;
    if (l.status === 'planned' && lostReason(ctx, l)) continue;
    add(byDate, entryOf(l));
  }
  return byDate;
}
function entryOf(l) {
  const start = D.toMin(l.start_time);
  return {
    id: l.id, date: l.lesson_date, teacher: effTeacher(l), group: l.group_id, room: l.room_id || null,
    start, end: start + D.lessonMinutes(l.hours), hours: l.hours,
  };
}
function add(byDate, e) {
  if (!byDate.has(e.date)) byDate.set(e.date, []);
  byDate.get(e.date).push(e);
}
function cloneOccupancy(occ) {
  const c = new Map();
  for (const [k, v] of occ) c.set(k, v.slice());
  return c;
}

/** Причины конфликта для кандидата {date, start, hours, teacher, group, room}. */
function conflictsFor(ctx, occ, c, ignoreId = null) {
  const out = [];
  const start = c.start, end = c.start + D.lessonMinutes(c.hours);
  let groupHours = 0;
  for (const e of occ.get(c.date) || []) {
    if (ignoreId && e.id === ignoreId) continue;
    if (e.group === c.group) groupHours += e.hours;
    if (e.end <= start || e.start >= end) continue;
    if (e.teacher === c.teacher) out.push('педагог занят в это время');
    if (e.group === c.group) out.push('у группы уже есть занятие в это время');
    if (c.room && e.room === c.room) out.push('кабинет занят');
  }
  if (groupHours + c.hours > ctx.settings.max_group_hours_day) out.push('превышен дневной лимит часов группы');
  return [...new Set(out)];
}

/** Сумма часов педагога в неделе даты date (по занятости). */
function weekHours(occ, teacherId, date, ignoreId = null) {
  const monday = D.mondayOf(date);
  let h = 0;
  for (let i = 0; i < 7; i++) {
    for (const e of occ.get(D.addDays(monday, i)) || []) {
      if (e.teacher === teacherId && e.id !== ignoreId) h += e.hours;
    }
  }
  return h;
}

module.exports = {
  loadSettings, buildContext, effTeacher, isAbsent, lostReason, horizonDate, forecastGroup,
  teacherWeekLoad, buildOccupancy, entryOf, add, cloneOccupancy, conflictsFor, weekHours,
};
