'use strict';
const D = require('./dates');
const C = require('./calc');

const KIND_RU = { substitute: 'Замена педагога', reschedule: 'Перенос занятия', extra: 'Дополнительное занятие' };
const STRATEGIES = [
  { id: 'substitute_first', title: 'Сначала замены', order: ['substitute', 'reschedule'] },
  { id: 'reschedule_first', title: 'Сначала переносы', order: ['reschedule', 'substitute'] },
  { id: 'extra_only', title: 'Только дополнительные занятия', order: [] },
];

const teacherName = (ctx, id) => (ctx.teacherById[id] ? ctx.teacherById[id].full_name : '—');

/** Кандидаты времени начала в день date, ближайшие к preferred (в минутах). */
function startCandidates(ctx, preferred, minutesLen) {
  const s = ctx.settings;
  const from = D.toMin(s.day_start), to = D.toMin(s.day_end);
  const list = [];
  for (let t = from; t + minutesLen <= to; t += s.slot_step) list.push(t);
  list.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred) || a - b);
  return list;
}

function isWorkingDay(ctx, date) {
  return ctx.settings.working_days.includes(D.isoWeekday(date)) && !ctx.holidays.has(date);
}

function describe(ctx, it) {
  const g = ctx.groupById[it.group_id].name;
  const when = `${D.fmtRu(it.date)} ${it.start_time}`;
  const room = it.room_id ? `, ${ctx.roomById[it.room_id].name}` : '';
  if (it.type === 'substitute') {
    return `Замена: ${g}, ${when} — вместо ${teacherName(ctx, it.original_teacher_id)} проведёт ${teacherName(ctx, it.teacher_id)}`;
  }
  if (it.type === 'reschedule') {
    return `Перенос: ${g}, занятие ${D.fmtRu(it.from_date)} ${it.from_time} → ${when}${room}, ${teacherName(ctx, it.teacher_id)}`;
  }
  return `Дополнительное занятие: ${g}, ${when}${room}, ${teacherName(ctx, it.teacher_id)}, ${it.hours} ч.`;
}

/** Проверка одного варианта-элемента на конфликты в текущей занятости. */
function checkItem(ctx, occ, it, fromDate) {
  const probs = [];
  const group = ctx.groupById[it.group_id];
  const teacher = ctx.teacherById[it.teacher_id];
  if (!group || !teacher || (it.room_id && !ctx.roomById[it.room_id])) return ['группа, педагог или кабинет больше не доступны'];
  if (!ctx.admissions[teacher.id]?.has(group.program_id)) probs.push('педагог не допущен к программе');
  if (!isWorkingDay(ctx, it.date)) probs.push('нерабочий день');
  if (C.isAbsent(ctx, teacher.id, it.date)) probs.push('педагог отсутствует');
  if (it.date < fromDate) probs.push('дата в прошлом');
  const start = D.toMin(it.start_time);
  if (start < D.toMin(ctx.settings.day_start) || start + D.lessonMinutes(it.hours) > D.toMin(ctx.settings.day_end)) {
    probs.push('занятие за пределами рабочего дня');
  }
  probs.push(...C.conflictsFor(ctx, occ, {
    date: it.date, start, hours: it.hours, teacher: teacher.id, group: group.id, room: it.room_id,
  }));
  if (C.weekHours(occ, teacher.id, it.date) + it.hours > teacher.max_hours_week) {
    probs.push('превышена недельная нагрузка педагога');
  }
  return [...new Set(probs)];
}

/** Конструктор элементов-кандидатов. */
function trySubstitute(ctx, occ, l, group) {
  let best = null;
  for (const t of ctx.teachers) {
    if (t.id === C.effTeacher(l)) continue;
    const it = {
      type: 'substitute', group_id: group.id, lesson_id: l.id, date: l.lesson_date, start_time: l.start_time,
      hours: l.hours, teacher_id: t.id, original_teacher_id: C.effTeacher(l), room_id: l.room_id || null,
    };
    if (checkItem(ctx, occ, it, ctx.today).length) continue;
    const load = (C.weekHours(occ, t.id, l.lesson_date) + l.hours) / t.max_hours_week;
    if (!best || load < best.load) best = { it, load };
  }
  if (!best) return null;
  best.it.text = describe(ctx, best.it);
  return best.it;
}

function freeRoom(ctx, occ, date, start, hours, preferred) {
  const order = [preferred, ...ctx.rooms.map((r) => r.id)].filter((x, i, a) => x && a.indexOf(x) === i);
  const end = start + D.lessonMinutes(hours);
  for (const rid of order) {
    const busy = (occ.get(date) || []).some((e) => e.room === rid && !(e.end <= start || e.start >= end));
    if (!busy) return rid;
  }
  return null;
}

/** Ищет свободное время для занятия группы у педагога (перенос или дополнительное). */
function findSlot(ctx, occ, { group, teacherId, hours, anchorDate, preferredStart, preferredRoom, sortMode, until }) {
  const s = ctx.settings;
  const tomorrow = D.addDays(ctx.today, 1);
  const first = tomorrow > s.year_start ? tomorrow : s.year_start;
  const stop = [D.addDays(tomorrow, s.search_days), until, s.year_end].sort()[0];
  const dates = [];
  for (let d = first; d <= stop; d = D.addDays(d, 1)) if (isWorkingDay(ctx, d)) dates.push(d);
  if (sortMode === 'near') {
    dates.sort((a, b) => Math.abs(D.diffDays(a, anchorDate)) - Math.abs(D.diffDays(b, anchorDate)) || (a < b ? 1 : -1));
  }
  for (const d of dates) {
    if (C.isAbsent(ctx, teacherId, d)) continue;
    for (const st of startCandidates(ctx, preferredStart, D.lessonMinutes(hours))) {
      const roomId = freeRoom(ctx, occ, d, st, hours, preferredRoom);
      if (ctx.rooms.length && !roomId) continue;
      const it = {
        group_id: group.id, date: d, start_time: D.fromMin(st), hours, teacher_id: teacherId, room_id: roomId,
      };
      if (!checkItem(ctx, occ, { ...it, type: 'extra' }, ctx.today).length) return it;
    }
  }
  return null;
}

function commit(ctx, occ, it) {
  const start = D.toMin(it.start_time);
  if (it.type === 'substitute') {
    // занятие снова состоится (его проведёт заменяющий педагог) — занимаем слот педагога, группы и кабинета
    C.add(occ, { id: `v-sub-${it.lesson_id}`, date: it.date, teacher: it.teacher_id, group: it.group_id, room: it.room_id, start, end: start + D.lessonMinutes(it.hours), hours: it.hours });
  } else {
    C.add(occ, { id: `v-${it.date}-${it.start_time}-${it.group_id}`, date: it.date, teacher: it.teacher_id, group: it.group_id, room: it.room_id, start, end: start + D.lessonMinutes(it.hours), hours: it.hours });
  }
}

/** Основной педагог группы — тот, кто чаще всего назначен на её занятия. */
function mainTeacher(ctx, group) {
  const cnt = {};
  for (const l of ctx.lessonsByGroup[group.id] || []) if (!l.is_compensation) cnt[l.teacher_id] = (cnt[l.teacher_id] || 0) + 1;
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  return top ? Number(top[0]) : null;
}
function typicalHours(ctx, group) {
  const cnt = {};
  for (const l of ctx.lessonsByGroup[group.id] || []) cnt[l.hours] = (cnt[l.hours] || 0) + 1;
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  return top ? Number(top[0]) : 2;
}

function addExtras(ctx, occ, group, deficit, covered, items, until) {
  const main = mainTeacher(ctx, group);
  const typ = typicalHours(ctx, group);
  const s = ctx.settings;
  const prog = group.program_id;
  let guard = 0;
  while (covered < deficit && guard++ < 60) {
    const hours = Math.min(typ, deficit - covered);
    const lastLesson = (ctx.lessonsByGroup[group.id] || []).slice().sort((a, b) => (a.lesson_date < b.lesson_date ? 1 : -1))[0];
    const pref = lastLesson ? D.toMin(lastLesson.start_time) : D.toMin(s.day_start);
    const candidates = [main, ...ctx.teachers.filter((t) => t.id !== main && ctx.admissions[t.id] && ctx.admissions[t.id].has(prog)).map((t) => t.id)].filter(Boolean);
    let slot = null;
    for (const tid of candidates) {
      slot = findSlot(ctx, occ, { group, teacherId: tid, hours, anchorDate: ctx.today, preferredStart: pref, preferredRoom: lastLesson && lastLesson.room_id, sortMode: 'asc', until });
      if (slot) break;
    }
    if (!slot) break;
    const it = { type: 'extra', ...slot };
    it.text = describe(ctx, it);
    commit(ctx, occ, it);
    items.push(it);
    covered += hours;
  }
  return covered;
}

function buildStrategy(ctx, baseOcc, group, forecast, affected, strategy) {
  const occ = C.cloneOccupancy(baseOcc);
  const items = [];
  let covered = 0;
  const deficit = forecast.deficit;
  for (const l of affected) {
    if (covered >= deficit) break;
    for (const method of strategy.order) {
      if (covered >= deficit) break;
      if (method === 'substitute' && l.reason === 'absence') {
        const it = trySubstitute(ctx, occ, l, group);
        if (it) { commit(ctx, occ, it); items.push(it); covered += it.hours; break; }
      }
      if (method === 'reschedule') {
        const slot = findSlot(ctx, occ, {
          group, teacherId: l.teacher_id, hours: l.hours, anchorDate: l.lesson_date,
          preferredStart: D.toMin(l.start_time), preferredRoom: l.room_id, sortMode: 'near', until: forecast.until,
        });
        if (slot) {
          const it = { type: 'reschedule', ...slot, lesson_id: l.id, from_date: l.lesson_date, from_time: l.start_time };
          it.text = describe(ctx, it);
          commit(ctx, occ, it); items.push(it); covered += it.hours; break;
        }
      }
    }
  }
  covered = addExtras(ctx, occ, group, deficit, covered, items, forecast.until);
  return { strategy, items, covered };
}

/**
 * Формирует ранжированные варианты компенсации дефицита группы.
 * Ограничения: допуск педагога к программе, недельная нагрузка, занятость педагогов, групп и кабинетов,
 * дневной лимит часов группы, рабочие дни и время, отсутствия педагогов.
 */
function buildVariants(ctx, group, horizon = 'year') {
  const forecast = C.forecastGroup(ctx, group, horizon);
  if (forecast.deficit <= 0) return { forecast, variants: [] };
  const base = C.buildOccupancy(ctx, D.addDays(ctx.today, -7));
  const affected = (ctx.lessonsByGroup[group.id] || [])
    .filter((l) => l.status === 'planned' && l.lesson_date >= ctx.today && l.lesson_date <= forecast.until)
    .map((l) => ({ ...l, reason: C.lostReason(ctx, l) }))
    .filter((l) => l.reason)
    .sort((a, b) => (a.lesson_date < b.lesson_date ? -1 : 1));
  const s = ctx.settings;
  const wsum = s.w_compensation + s.w_changes + s.w_extra || 1;
  const seen = new Set();
  const variants = [];
  for (const st of STRATEGIES) {
    const v = buildStrategy(ctx, base, group, forecast, affected, st);
    if (!v.items.length) continue;
    const sig = v.items.map((i) => `${i.type}:${i.date}:${i.start_time}:${i.teacher_id}`).sort().join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    const hours = v.items.reduce((a, i) => a + i.hours, 0);
    const changes = v.items.filter((i) => i.type !== 'extra').length;
    const extraHours = v.items.filter((i) => i.type === 'extra').reduce((a, i) => a + i.hours, 0);
    const comp = Math.min(1, hours / forecast.deficit);
    const score = 100 * (s.w_compensation * comp - s.w_changes * Math.min(1, changes / 10) - s.w_extra * Math.min(1, extraHours / 12)) / wsum;
    variants.push({
      kind: st.title, strategy: st.id, hours, deficit: forecast.deficit, until: forecast.until, changes, extra_hours: extraHours,
      covers_all: hours >= forecast.deficit, score: Math.round(score * 10) / 10, items: v.items,
    });
  }
  variants.sort((a, b) => b.score - a.score);
  return { forecast, variants };
}


function stale(message) {
  const err = new Error('Расписание изменилось, вариант больше не подходит (' + message + '). Пересчитайте рекомендации.');
  err.status = 409;
  return err;
}

/** Pure schedule simulation. Both preview and apply use precisely these checks. */
function planVariant(ctx, group, variant) {
  const horizon = variant.horizon || 'year';
  const before = C.forecastGroup(ctx, group, horizon);
  if (before.deficit <= 0) throw stale('дефицит уже устранён');
  if (!Array.isArray(variant.items) || !variant.items.length) throw stale('нет изменений');
  const occ = C.buildOccupancy(ctx, D.addDays(ctx.today, -7));
  const until = [variant.until || variant.forecast?.until || before.until, before.until].sort()[0];
  const originals = new Map(ctx.lessons.map((lesson) => [lesson.id, lesson]));
  const updated = new Map();
  const added = [];
  const changes = [];
  for (const it of variant.items) {
    if (!['substitute', 'reschedule', 'extra'].includes(it.type)) throw stale('неизвестный тип изменения');
    if (!D.isDate(it.date) || !D.isTime(it.start_time) || !Number.isInteger(it.hours) || it.hours <= 0) {
      throw stale('некорректная дата, время или длительность');
    }
    const probs = checkItem(ctx, occ, it, ctx.today);
    if (it.group_id !== group.id) probs.push('группа изменилась');
    if (it.date > until) probs.push('дата за пределами периода прогноза');
    const original = it.type === 'extra' ? null : originals.get(it.lesson_id);
    const substitution = it.type === 'substitute';
    if (it.type !== 'extra') {
      const date = substitution ? it.date : it.from_date;
      const time = substitution ? it.start_time : it.from_time;
      if (!original || updated.has(it.lesson_id) || original.status !== 'planned' || original.group_id !== group.id ||
          original.lesson_date !== date || original.start_time !== time || original.hours !== it.hours ||
          !C.lostReason(ctx, original) ||
          (substitution && ((original.room_id || null) !== (it.room_id || null) ||
            C.effTeacher(original) !== it.original_teacher_id))) {
        probs.push('исходное занятие изменено или больше не выпадает');
      }
    }
    if (probs.length) throw stale([it.text, probs.join(', ')].filter(Boolean).join(': '));
    commit(ctx, occ, it);
    let next;
    if (substitution) {
      next = { ...original, substitute_id: it.teacher_id };
      updated.set(original.id, next);
    } else {
      if (original) updated.set(original.id, { ...original, status: 'moved' });
      next = {
        id: -(added.length + 1), group_id: it.group_id, teacher_id: it.teacher_id,
        substitute_id: null, room_id: it.room_id, lesson_date: it.date,
        start_time: it.start_time, hours: it.hours, status: 'planned', is_compensation: 1,
      };
      added.push(next);
    }
    changes.push({ item: it, original, next });
  }
  const lessons = ctx.lessons.map((lesson) => updated.get(lesson.id) || lesson).concat(added);
  const lessonsByGroup = {};
  for (const lesson of lessons) (lessonsByGroup[lesson.group_id] ||= []).push(lesson);
  return { before, context: { ...ctx, lessons, lessonsByGroup }, changes };
}

function previewVariant(ctx, group, variant) {
  const plan = planVariant(ctx, group, variant);
  const after = C.forecastGroup(plan.context, group, variant.horizon || 'year');
  const touched = new Map();
  function view(lesson) {
    if (!lesson) return null;
    const id = C.effTeacher(lesson), monday = D.mondayOf(lesson.lesson_date);
    if (ctx.teacherById[id]) touched.set(id + ':' + monday, { id, monday });
    return {
      date: lesson.lesson_date, start_time: lesson.start_time, hours: lesson.hours,
      teacher_name: teacherName(ctx, id), room_name: ctx.roomById[lesson.room_id]?.name || null,
    };
  }
  const changes = plan.changes.map(({ item, original, next }) => ({
    type: item.type, label: KIND_RU[item.type], before: view(original), after: view(next),
  }));
  const teacherWeeks = [...touched.values()].map(({ id, monday }) => {
    const teacher = ctx.teacherById[id];
    const before = C.teacherWeekLoad(ctx, teacher, monday).hours;
    const after = C.teacherWeekLoad(plan.context, teacher, monday).hours;
    return {
      teacher_id: id, teacher_name: teacher.full_name, week_start: monday,
      before, after, delta: after - before, max_hours: teacher.max_hours_week,
    };
  }).filter((row) => row.delta !== 0).sort((a, b) => a.week_start.localeCompare(b.week_start) || a.teacher_id - b.teacher_id);
  return {
    before: plan.before, after, covered_hours: Math.max(0, plan.before.deficit - after.deficit),
    changes, teacher_weeks: teacherWeeks,
  };
}

function applyVariant(db, ctx, group, variant) {
  db.transaction(() => {
    const plan = planVariant(ctx, group, variant);
    const upd = db.prepare('UPDATE lessons SET substitute_id = ? WHERE id = ?');
    const mv = db.prepare("UPDATE lessons SET status = 'moved' WHERE id = ?");
    const ins = db.prepare("INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status, is_compensation) VALUES (?, ?, ?, ?, ?, ?, 'planned', 1)");
    for (const { item: it } of plan.changes) {
      if (it.type === 'substitute') upd.run(it.teacher_id, it.lesson_id);
      else {
        if (it.type === 'reschedule') mv.run(it.lesson_id);
        ins.run(it.group_id, it.teacher_id, it.room_id, it.date, it.start_time, it.hours);
      }
    }
  })();
}

module.exports = { buildVariants, applyVariant, previewVariant, checkItem, KIND_RU, STRATEGIES };
