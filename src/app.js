'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const D = require('./logic/dates');
const C = require('./logic/calc');
const O = require('./logic/optimizer');

const STATUS_RU = { planned: 'Запланировано', done: 'Проведено', cancelled: 'Отменено', moved: 'Перенесено' };
const KINDS_ABSENCE = ['Больничный', 'Отпуск', 'Командировка', 'Повышение квалификации', 'Соревнования, конкурсы', 'Другое'];

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);

function createApp(db, options = {}) {
  const app = express();
  const today = () => options.today || D.todayISO();
  app.use(express.json({ limit: '1mb' }));
  app.use(session({
    secret: options.secret || process.env.SESSION_SECRET || crypto.randomBytes(24).toString('hex'),
    resave: false, saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 8 * 3600 * 1000 },
  }));

  // ---------- вспомогательные ----------
  const ctx = () => C.buildContext(db, today());
  const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res, next); if (r !== undefined) res.json(r); } catch (e) { next(e); } };
  const auth = (req, res, next) => (req.session.user ? next() : next(new HttpError(401, 'Требуется вход в систему')));
  const admin = (req, res, next) => (req.session.user && req.session.user.role === 'admin' ? next() : next(new HttpError(403, 'Недостаточно прав')));
  const int = (v, name) => { const n = Number(v); if (!Number.isInteger(n)) throw bad(`Некорректное значение поля «${name}»`); return n; };
  const str = (v, name, max = 200) => {
    if (typeof v !== 'string' || !v.trim()) throw bad(`Поле «${name}» обязательно`);
    if (v.length > max) throw bad(`Поле «${name}» слишком длинное`);
    return v.trim();
  };
  const date = (v, name) => { if (!D.isDate(v)) throw bad(`Поле «${name}»: ожидается дата ГГГГ-ММ-ДД`); return v; };
  const time = (v, name) => { if (!D.isTime(v)) throw bad(`Поле «${name}»: ожидается время ЧЧ:ММ`); return v; };
  const exists = (table, id, label) => { if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw bad(`${label} не найден(а)`); };
  const me = (req) => req.session.user;

  // ---------- вход ----------
  const attempts = new Map(); // login -> { n, until }
  app.post('/api/login', wrap((req, res) => {
    const login = String((req.body || {}).login || '').trim();
    const password = String((req.body || {}).password || '');
    if (!login || !password) throw bad('Введите логин и пароль');
    const a = attempts.get(login) || { n: 0, until: 0 };
    const now = Date.now();
    if (a.until > now) throw new HttpError(429, `Слишком много попыток. Повторите через ${Math.ceil((a.until - now) / 1000)} с.`);
    const u = db.prepare('SELECT * FROM users WHERE login = ?').get(login);
    if (!u || !bcrypt.compareSync(password, u.password_hash)) {
      a.n += 1;
      if (a.n >= 3) { a.n = 0; a.until = now + (options.lockMs ?? 30000); attempts.set(login, a); throw new HttpError(429, 'Три неверные попытки. Вход заблокирован на 30 секунд.'); }
      attempts.set(login, a);
      throw new HttpError(401, `Неверный логин или пароль. Осталось попыток: ${3 - a.n}`);
    }
    attempts.delete(login);
    const teacher = u.teacher_id ? db.prepare('SELECT full_name FROM teachers WHERE id = ?').get(u.teacher_id) : null;
    req.session.user = { id: u.id, login: u.login, role: u.role, teacher_id: u.teacher_id, name: teacher ? teacher.full_name : 'Администратор' };
    return req.session.user;
  }));
  app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
  app.get('/api/me', wrap((req) => { if (!req.session.user) throw new HttpError(401, 'Не выполнен вход'); return req.session.user; }));
  app.get('/api/meta', auth, wrap(() => ({ status_ru: STATUS_RU, absence_kinds: KINDS_ABSENCE, today: today() })));

  // ---------- справочники ----------
  const api = express.Router();
  api.use(auth);

  api.get('/teachers', wrap(() => {
    const rows = db.prepare('SELECT * FROM teachers ORDER BY full_name').all();
    const adm = db.prepare('SELECT program_id FROM teacher_programs WHERE teacher_id = ?');
    const usr = db.prepare('SELECT login FROM users WHERE teacher_id = ?');
    return rows.map((t) => ({ ...t, program_ids: adm.all(t.id).map((r) => r.program_id), login: (usr.get(t.id) || {}).login || null }));
  }));
  const saveTeacher = (id, b) => {
    const row = { full_name: str(b.full_name, 'ФИО'), qualification: String(b.qualification || '').slice(0, 200), max_hours_week: int(b.max_hours_week, 'Максимум часов в неделю') };
    if (row.max_hours_week < 1 || row.max_hours_week > 60) throw bad('Максимум часов в неделю: от 1 до 60');
    const programIds = Array.isArray(b.program_ids) ? b.program_ids.map((x) => int(x, 'Программа')) : [];
    programIds.forEach((p) => exists('programs', p, 'Программа'));
    db.transaction(() => {
      if (id) db.prepare('UPDATE teachers SET full_name=@full_name, qualification=@qualification, max_hours_week=@max_hours_week WHERE id=@id').run({ ...row, id });
      else id = db.prepare('INSERT INTO teachers(full_name, qualification, max_hours_week) VALUES (@full_name, @qualification, @max_hours_week)').run(row).lastInsertRowid;
      db.prepare('DELETE FROM teacher_programs WHERE teacher_id = ?').run(id);
      for (const p of programIds) db.prepare('INSERT INTO teacher_programs(teacher_id, program_id) VALUES (?, ?)').run(id, p);
      if (!b.id && b.login) {
        const login = str(b.login, 'Логин', 50);
        const pass = str(b.password || '', 'Пароль', 100);
        if (pass.length < 6) throw bad('Пароль должен содержать не менее 6 символов');
        db.prepare("INSERT INTO users(login, password_hash, role, teacher_id) VALUES (?, ?, 'teacher', ?)").run(login, bcrypt.hashSync(pass, 10), id);
      }
    })();
    return { id: Number(id) };
  };
  api.post('/teachers', admin, wrap((req) => saveTeacher(null, req.body || {})));
  api.put('/teachers/:id', admin, wrap((req) => saveTeacher(int(req.params.id, 'id'), req.body || {})));
  api.delete('/teachers/:id', admin, wrap((req) => {
    const id = int(req.params.id, 'id');
    if (db.prepare('SELECT 1 FROM lessons WHERE teacher_id = ? OR substitute_id = ?').get(id, id)) throw bad('У педагога есть занятия — удалить нельзя');
    db.prepare('DELETE FROM teachers WHERE id = ?').run(id); return { ok: true };
  }));
  api.post('/teachers/:id/password', admin, wrap((req) => {
    const id = int(req.params.id, 'id');
    const pass = str((req.body || {}).password, 'Пароль', 100);
    if (pass.length < 6) throw bad('Пароль должен содержать не менее 6 символов');
    const r = db.prepare("UPDATE users SET password_hash = ? WHERE teacher_id = ?").run(bcrypt.hashSync(pass, 10), id);
    if (!r.changes) {
      const login = str((req.body || {}).login, 'Логин', 50);
      db.prepare("INSERT INTO users(login, password_hash, role, teacher_id) VALUES (?, ?, 'teacher', ?)").run(login, bcrypt.hashSync(pass, 10), id);
    }
    return { ok: true };
  }));

  const simple = (table, label, fields) => {
    api.get(`/${table}`, wrap(() => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
    const read = (b) => Object.fromEntries(fields.map(([k, name, kind]) => [k, kind === 'int' ? int(b[k], name) : str(b[k], name)]));
    api.post(`/${table}`, admin, wrap((req) => {
      const row = read(req.body || {}); check(row);
      const r = db.prepare(`INSERT INTO ${table}(${fields.map((f) => f[0]).join(',')}) VALUES (${fields.map((f) => '@' + f[0]).join(',')})`).run(row);
      return { id: Number(r.lastInsertRowid) };
    }));
    api.put(`/${table}/:id`, admin, wrap((req) => {
      const row = read(req.body || {}); check(row);
      const r = db.prepare(`UPDATE ${table} SET ${fields.map((f) => `${f[0]}=@${f[0]}`).join(',')} WHERE id=@id`).run({ ...row, id: int(req.params.id, 'id') });
      if (!r.changes) throw new HttpError(404, `${label} не найден(а)`); return { ok: true };
    }));
    api.delete(`/${table}/:id`, admin, wrap((req) => {
      try { db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(int(req.params.id, 'id')); } catch (e) { throw bad(`${label}: удалить нельзя, есть связанные данные`); }
      return { ok: true };
    }));
    function check(row) {
      if (row.total_hours !== undefined && (row.total_hours < 1 || row.total_hours > 2000)) throw bad('Часы программы: от 1 до 2000');
      if (row.program_id !== undefined) exists('programs', row.program_id, 'Программа');
    }
  };
  simple('programs', 'Программа', [['name', 'Название'], ['total_hours', 'Всего часов', 'int']]);
  simple('groups', 'Группа', [['name', 'Название'], ['program_id', 'Программа', 'int']]);
  simple('rooms', 'Кабинет', [['name', 'Название']]);

  api.get('/calendar', wrap(() => db.prepare('SELECT * FROM calendar_days ORDER BY day').all()));
  api.post('/calendar', admin, wrap((req) => {
    const b = req.body || {};
    db.prepare('INSERT OR REPLACE INTO calendar_days(day, title) VALUES (?, ?)').run(date(b.day, 'Дата'), String(b.title || '').slice(0, 100));
    return { ok: true };
  }));
  api.delete('/calendar/:day', admin, wrap((req) => { db.prepare('DELETE FROM calendar_days WHERE day = ?').run(req.params.day); return { ok: true }; }));

  // ---------- настройки ----------
  api.get('/settings', admin, wrap(() => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]))));
  api.put('/settings', admin, wrap((req) => {
    const b = req.body || {};
    const rules = {
      risk_threshold: (v) => v >= 1 && v <= 100, slot_step: (v) => [15, 30, 45, 60, 90].includes(v),
      max_group_hours_day: (v) => v >= 1 && v <= 12, search_days: (v) => v >= 7 && v <= 365,
      w_compensation: (v) => v >= 0 && v <= 1, w_changes: (v) => v >= 0 && v <= 1, w_extra: (v) => v >= 0 && v <= 1,
    };
    const upd = db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)');
    db.transaction(() => {
      for (const [k, v] of Object.entries(b)) {
        if (Object.hasOwn(rules, k)) { const n = Number(v); if (!Number.isFinite(n) || !rules[k](n)) throw bad(`Недопустимое значение параметра ${k}`); upd.run(k, String(n)); }
        else if (['year_start', 'year_end', 'half_end'].includes(k)) upd.run(k, date(v, k));
        else if (['day_start', 'day_end'].includes(k)) upd.run(k, time(v, k));
        else if (k === 'working_days') {
          const list = String(v).split(',').map(Number);
          if (!list.length || list.some((x) => !Number.isInteger(x) || x < 1 || x > 7)) throw bad('Рабочие дни: числа от 1 до 7 через запятую');
          upd.run(k, list.join(','));
        }
      }
      const settings = C.loadSettings(db);
      if (settings.day_start >= settings.day_end) throw bad('Начало рабочего дня должно быть раньше окончания');
      if (settings.year_start > settings.half_end || settings.half_end > settings.year_end) {
        throw bad('Конец первого полугодия должен быть в пределах учебного года');
      }
    })();
    return { ok: true };
  }));

  // ---------- расписание и занятия ----------
  const lessonView = (c, l) => ({
    ...l,
    group_name: (c.groupById[l.group_id] || {}).name,
    teacher_name: (c.teacherById[l.teacher_id] || {}).full_name,
    substitute_name: l.substitute_id ? (c.teacherById[l.substitute_id] || {}).full_name : null,
    room_name: l.room_id ? (c.roomById[l.room_id] || {}).name : null,
    status_ru: STATUS_RU[l.status],
    lost: l.status === 'planned' ? C.lostReason(c, l) : null,
  });

  api.get('/lessons', wrap((req) => {
    const c = ctx();
    const q = req.query;
    const from = q.from && D.isDate(q.from) ? q.from : D.addDays(c.today, -7);
    const to = q.to && D.isDate(q.to) ? q.to : D.addDays(c.today, 30);
    let rows = c.lessons.filter((l) => l.lesson_date >= from && l.lesson_date <= to);
    const u = me(req);
    if (u.role === 'teacher') rows = rows.filter((l) => l.teacher_id === u.teacher_id || l.substitute_id === u.teacher_id);
    else {
      if (q.group_id) rows = rows.filter((l) => l.group_id === Number(q.group_id));
      if (q.teacher_id) rows = rows.filter((l) => C.effTeacher(l) === Number(q.teacher_id) || l.teacher_id === Number(q.teacher_id));
    }
    rows.sort((a, b) => (a.lesson_date + a.start_time < b.lesson_date + b.start_time ? -1 : 1));
    return rows.slice(0, 1000).map((l) => lessonView(c, l));
  }));

  function validateLesson(c, b, ignoreId, previous = null) {
    const l = {
      group_id: int(b.group_id, 'Группа'), teacher_id: int(b.teacher_id, 'Педагог'),
      room_id: b.room_id ? int(b.room_id, 'Кабинет') : null, lesson_date: date(b.lesson_date, 'Дата'),
      start_time: time(b.start_time, 'Время начала'), hours: int(b.hours, 'Часы'),
      is_compensation: b.is_compensation ? 1 : 0,
    };
    if (l.hours < 1 || l.hours > 4) throw bad('Продолжительность: от 1 до 4 академических часов');
    if (!c.groupById[l.group_id]) throw bad('Группа не найдена');
    l.substitute_id = previous?.teacher_id === l.teacher_id ? previous.substitute_id : null;
    const effectiveTeacher = C.effTeacher(l);
    if (!c.teacherById[l.teacher_id] || !c.teacherById[effectiveTeacher]) throw bad('Педагог не найден');
    if (l.room_id && !c.roomById[l.room_id]) throw bad('Кабинет не найден');
    if (!c.admissions[effectiveTeacher]?.has(c.groupById[l.group_id].program_id)) throw bad('Педагог не допущен к программе этой группы');
    const s = c.settings;
    const st = D.toMin(l.start_time);
    if (st < D.toMin(s.day_start) || st + D.lessonMinutes(l.hours) > D.toMin(s.day_end)) throw bad(`Занятие должно проходить в интервале ${s.day_start}–${s.day_end}`);
    const occ = C.buildOccupancy(c, D.addDays(l.lesson_date, -1));
    const probs = C.conflictsFor(c, occ, { date: l.lesson_date, start: st, hours: l.hours, teacher: effectiveTeacher, group: l.group_id, room: l.room_id }, ignoreId);
    if (C.isAbsent(c, effectiveTeacher, l.lesson_date)) probs.push('педагог отсутствует в этот день');
    if (c.holidays.has(l.lesson_date) || !s.working_days.includes(D.isoWeekday(l.lesson_date))) {
      probs.push('нерабочий день по календарю');
    }
    if (probs.length) throw new HttpError(409, `Конфликт расписания: ${[...new Set(probs)].join('; ')}`);
    return l;
  }
  api.post('/lessons', admin, wrap((req) => {
    const { substitute_id, ...l } = validateLesson(ctx(), req.body || {}, null);
    const r = db.prepare(`INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status, is_compensation)
      VALUES (@group_id, @teacher_id, @room_id, @lesson_date, @start_time, @hours, 'planned', @is_compensation)`).run(l);
    return { id: Number(r.lastInsertRowid) };
  }));
  api.put('/lessons/:id', admin, wrap((req) => {
    const id = int(req.params.id, 'id');
    const old = db.prepare('SELECT * FROM lessons WHERE id = ?').get(id);
    if (!old) throw new HttpError(404, 'Занятие не найдено');
    if (old.status === 'moved') throw new HttpError(409, 'Перенесённое занятие нельзя редактировать');
    const l = validateLesson(ctx(), { ...old, ...(req.body || {}) }, id, old);
    db.prepare(`UPDATE lessons SET group_id=@group_id, teacher_id=@teacher_id, room_id=@room_id, lesson_date=@lesson_date,
      start_time=@start_time, hours=@hours, substitute_id=@substitute_id, is_compensation=@is_compensation WHERE id=@id`).run({ ...l, id });
    return { ok: true };
  }));
  api.delete('/lessons/:id', admin, wrap((req) => { db.prepare('DELETE FROM lessons WHERE id = ?').run(int(req.params.id, 'id')); return { ok: true }; }));
  api.post('/lessons/:id/mark', wrap((req) => {
    const id = int(req.params.id, 'id');
    const status = (req.body || {}).status;
    if (!['done', 'cancelled', 'planned'].includes(status)) throw bad('Недопустимый статус занятия');
    const l = db.prepare('SELECT * FROM lessons WHERE id = ?').get(id);
    if (!l) throw new HttpError(404, 'Занятие не найдено');
    const u = me(req);
    if (u.role === 'teacher' && C.effTeacher(l) !== u.teacher_id) throw new HttpError(403, 'Можно отмечать только свои занятия');
    if (l.status === 'moved') throw bad('Занятие перенесено — отметить нельзя');
    if (status === 'done' && l.lesson_date > today()) throw bad('Нельзя отметить проведённым занятие, которое ещё не наступило');
    if (status === 'planned' && l.status !== 'planned') validateLesson(ctx(), l, id, l);
    db.prepare('UPDATE lessons SET status = ? WHERE id = ?').run(status, id);
    return { ok: true };
  }));
  api.post('/lessons/generate', admin, wrap((req) => {
    const b = req.body || {};
    const c = ctx();
    const groupId = int(b.group_id, 'Группа'), teacherId = int(b.teacher_id, 'Педагог');
    const group = c.groupById[groupId];
    if (!group) throw bad('Группа не найдена');
    if (!c.teacherById[teacherId]) throw bad('Педагог не найден');
    const weekdays = (Array.isArray(b.weekdays) ? b.weekdays : []).map(Number);
    if (!weekdays.length || weekdays.some((w) => !(w >= 1 && w <= 7))) throw bad('Выберите дни недели');
    const from = date(b.date_from, 'Начало'), to = date(b.date_to, 'Окончание');
    if (to < from) throw bad('Дата окончания раньше даты начала');
    const hours = int(b.hours, 'Часы');
    const start = time(b.start_time, 'Время начала');
    const roomId = b.room_id ? int(b.room_id, 'Кабинет') : null;
    const program = c.programById[group.program_id];
    // Перенесённое исходное занятие уже входит в план; компенсирующая запись
    // не должна ни добавлять к плану часы, ни открывать место для повторной генерации.
    let planned = (c.lessonsByGroup[groupId] || []).filter((l) => !l.is_compensation).reduce((a, l) => a + l.hours, 0);
    const created = [], skipped = [];
    const ins = db.prepare(`INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status, is_compensation)
      VALUES (?, ?, ?, ?, ?, ?, 'planned', 0)`);
    db.transaction(() => {
      for (let d = from; d <= to; d = D.addDays(d, 1)) {
        if (!weekdays.includes(D.isoWeekday(d))) continue;
        if (planned + hours > program.total_hours) break;
        if (c.holidays.has(d)) { skipped.push(`${D.fmtRu(d)}: нерабочий день`); continue; }
        try {
          validateLesson(C.buildContext(db, today()), { group_id: groupId, teacher_id: teacherId, room_id: roomId, lesson_date: d, start_time: start, hours }, null);
        } catch (e) { if (e instanceof HttpError && e.status === 409) { skipped.push(`${D.fmtRu(d)}: ${e.message.replace('Конфликт расписания: ', '')}`); continue; } throw e; }
        ins.run(groupId, teacherId, roomId, d, start, hours);
        created.push(d); planned += hours;
      }
    })();
    return { created: created.length, hours: created.length * hours, skipped, plan_reached: planned >= program.total_hours };
  }));

  // ---------- отсутствия ----------
  api.get('/absences', wrap((req) => {
    const u = me(req);
    const rows = db.prepare('SELECT a.*, t.full_name AS teacher_name FROM absences a JOIN teachers t ON t.id = a.teacher_id ORDER BY date_from DESC').all();
    return u.role === 'admin' ? rows : rows.filter((r) => r.teacher_id === u.teacher_id);
  }));
  api.post('/absences', admin, wrap((req) => {
    const b = req.body || {};
    const teacherId = int(b.teacher_id, 'Педагог'); exists('teachers', teacherId, 'Педагог');
    const kind = str(b.kind, 'Вид отсутствия', 60);
    const from = date(b.date_from, 'Начало'), to = date(b.date_to, 'Окончание');
    if (to < from) throw bad('Дата окончания раньше даты начала');
    const r = db.prepare('INSERT INTO absences(teacher_id, kind, date_from, date_to) VALUES (?, ?, ?, ?)').run(teacherId, kind, from, to);
    const c = ctx();
    const affected = c.lessons.filter((l) => l.status === 'planned' && l.lesson_date >= from && l.lesson_date <= to && C.effTeacher(l) === teacherId);
    return { id: Number(r.lastInsertRowid), affected_lessons: affected.length, affected_hours: affected.reduce((a, l) => a + l.hours, 0) };
  }));
  api.delete('/absences/:id', admin, wrap((req) => { db.prepare('DELETE FROM absences WHERE id = ?').run(int(req.params.id, 'id')); return { ok: true }; }));

  // ---------- аналитика ----------
  const horizonOf = (q) => (['month', 'half', 'year'].includes(q.horizon) ? q.horizon : 'year');
  api.get('/analytics/overview', admin, wrap((req) => {
    const c = ctx(), h = horizonOf(req.query);
    const groups = c.groups.map((g) => C.forecastGroup(c, g, h));
    const monday = D.mondayOf(c.today);
    const teachers = c.teachers.map((t) => C.teacherWeekLoad(c, t, monday));
    const pending = db.prepare("SELECT COUNT(DISTINCT group_id) AS n FROM recommendations WHERE status = 'new'").get().n;
    const target = groups.reduce((a, g) => a + g.target, 0), expected = groups.reduce((a, g) => a + g.expected, 0);
    return {
      today: c.today, horizon: h, until: C.horizonDate(c.settings, h, c.today), threshold: c.settings.risk_threshold,
      kpi: {
        groups: groups.length, risk_groups: groups.filter((g) => g.risk).length, deficit: groups.reduce((a, g) => a + g.deficit, 0),
        avg_forecast: target ? Math.round((expected / target) * 1000) / 10 : 0, pending_recommendations: pending,
        overloaded: teachers.filter((t) => t.overload).length,
      },
      groups, teachers,
    };
  }));
  api.get('/analytics/teacher', wrap((req) => {
    const u = me(req);
    const tid = u.role === 'teacher' ? u.teacher_id : int(req.query.teacher_id, 'Педагог');
    const c = ctx();
    const t = c.teacherById[tid];
    if (!t) throw new HttpError(404, 'Педагог не найден');
    const base = D.mondayOf(c.today);
    const weeks = [];
    for (let i = -2; i <= 5; i++) weeks.push(C.teacherWeekLoad(c, t, D.addDays(base, i * 7)));
    const mine = c.lessons.filter((l) => C.effTeacher(l) === tid && l.status === 'done' && l.lesson_date >= c.settings.year_start).reduce((a, l) => a + l.hours, 0);
    return { teacher: t, weeks, done_hours: mine };
  }));

  // ---------- рекомендации ----------
  const recView = (r) => ({ ...r, details: JSON.parse(r.details) });
  api.get('/recommendations', admin, wrap(() => {
    const c = ctx();
    return db.prepare("SELECT * FROM recommendations WHERE status = 'new' ORDER BY group_id, score DESC").all().map(recView)
      .map((r) => ({ ...r, group_name: (c.groupById[r.group_id] || {}).name }));
  }));
  api.post('/recommendations/calc', admin, wrap((req) => {
    const c = ctx(), h = horizonOf(req.body || {});
    const only = (req.body || {}).group_id ? int(req.body.group_id, 'Группа') : null;
    const clear = db.prepare("UPDATE recommendations SET status = 'obsolete' WHERE group_id = ? AND status = 'new'");
    const ins = db.prepare('INSERT INTO recommendations(group_id, kind, hours, score, details) VALUES (?, ?, ?, ?, ?)');
    let groupsWith = 0, variants = 0;
    db.transaction(() => {
      for (const g of c.groups) {
        if (only && g.id !== only) continue;
        const f = C.forecastGroup(c, g, h);
        if (!f.risk && f.deficit <= 0) { clear.run(g.id); continue; }
        if (!only && !f.risk) { clear.run(g.id); continue; }
        const res = O.buildVariants(c, g, h);
        clear.run(g.id);
        if (res.variants.length) groupsWith += 1;
        for (const v of res.variants) {
          ins.run(g.id, v.kind, v.hours, v.score, JSON.stringify({ ...v, horizon: h, deficit: res.forecast.deficit, forecast: res.forecast }));
          variants += 1;
        }
      }
    })();
    return { groups: groupsWith, variants };
  }));
  function findRecommendation(req) {
    const id = int(req.params.id, 'id');
    const rec = db.prepare('SELECT * FROM recommendations WHERE id = ?').get(id);
    if (!rec || rec.status !== 'new') throw new HttpError(404, 'Рекомендация не найдена или уже обработана');
    const c = ctx();
    const group = c.groupById[rec.group_id];
    if (!group) throw new HttpError(409, 'Группа больше не найдена. Пересчитайте рекомендации.');
    return { id, rec, c, group, variant: JSON.parse(rec.details) };
  }
  function recommendationPreview({ id, c, group, variant }) {
    const result = O.previewVariant(c, group, variant);
    const version = crypto.createHash('sha256').update(JSON.stringify([id, result])).digest('hex');
    return { ...result, version };
  }
  api.get('/recommendations/:id/preview', admin, wrap((req, res) => {
    res.set('Cache-Control', 'no-store');
    return db.transaction(() => recommendationPreview(findRecommendation(req)))();
  }));
  api.post('/recommendations/:id/accept', admin, wrap((req) => db.transaction(() => {
    const found = findRecommendation(req);
    const { id, rec, c, group, variant } = found;
    const version = req.body?.preview_version;
    if (version !== undefined && version !== recommendationPreview(found).version) {
      throw new HttpError(409, 'Последствия изменились. Откройте предпросмотр заново.');
    }
    O.applyVariant(db, c, group, variant);
    db.prepare("UPDATE recommendations SET status = 'accepted' WHERE id = ?").run(id);
    db.prepare("UPDATE recommendations SET status = 'obsolete' WHERE group_id = ? AND status = 'new'").run(rec.group_id);
    return { ok: true, forecast: C.forecastGroup(ctx(), group, variant.horizon || 'year') };
  }).immediate()));
  api.post('/recommendations/:id/reject', admin, wrap((req) => {
    const r = db.prepare("UPDATE recommendations SET status = 'rejected' WHERE id = ? AND status = 'new'").run(int(req.params.id, 'id'));
    if (!r.changes) throw new HttpError(404, 'Рекомендация не найдена');
    return { ok: true };
  }));

  // ---------- уведомления ----------
  api.get('/notifications', wrap((req) => {
    const c = ctx(), u = me(req), out = [];
    const soon = D.addDays(c.today, 14);
    if (u.role === 'admin') {
      const horizon = 'year';
      for (const g of c.groups) {
        const f = C.forecastGroup(c, g, horizon);
        if (f.risk) out.push({ level: 'danger', text: `Группа «${g.name}»: прогноз выполнения ${f.percent_forecast} %, дефицит ${f.deficit} ч.` });
        if (f.unmarked_hours > 0) out.push({ level: 'warn', text: `Группа «${g.name}»: не отмечено занятий на ${f.unmarked_hours} ч.` });
      }
      for (const t of c.teachers) {
        const w = C.teacherWeekLoad(c, t, D.mondayOf(c.today));
        if (w.overload) out.push({ level: 'warn', text: `${t.full_name}: перегрузка на текущей неделе (${w.hours} из ${w.max_hours} ч.)` });
      }
      const n = db.prepare("SELECT COUNT(DISTINCT group_id) AS n FROM recommendations WHERE status = 'new'").get().n;
      if (n) out.push({ level: 'info', text: `Есть неразобранные рекомендации по группам: ${n}` });
    } else {
      const tid = u.teacher_id;
      for (const l of c.lessons) {
        if (l.lesson_date < c.today || l.lesson_date > soon) continue;
        const g = (c.groupById[l.group_id] || {}).name;
        if (l.substitute_id === tid) out.push({ level: 'info', text: `Вам назначена замена: ${g}, ${D.fmtRu(l.lesson_date)} ${l.start_time}` });
        if (l.teacher_id === tid && l.substitute_id && l.status === 'planned') out.push({ level: 'info', text: `Вас заменит ${(c.teacherById[l.substitute_id] || {}).full_name}: ${g}, ${D.fmtRu(l.lesson_date)} ${l.start_time}` });
        if (l.teacher_id === tid && l.status === 'moved') out.push({ level: 'warn', text: `Занятие перенесено: ${g}, было ${D.fmtRu(l.lesson_date)} ${l.start_time}` });
        if (l.is_compensation && l.teacher_id === tid && l.status === 'planned') out.push({ level: 'info', text: `Добавлено занятие: ${g}, ${D.fmtRu(l.lesson_date)} ${l.start_time}` });
        if (l.teacher_id === tid && l.status === 'planned' && !l.substitute_id && C.lostReason(c, l) === 'absence') out.push({ level: 'warn', text: `Занятие не состоится из-за отсутствия: ${g}, ${D.fmtRu(l.lesson_date)} ${l.start_time}` });
      }
      const unmarked = c.lessons.filter((l) => l.status === 'planned' && l.lesson_date < c.today && C.effTeacher(l) === tid && l.lesson_date >= D.addDays(c.today, -30));
      if (unmarked.length) out.push({ level: 'warn', text: `Не отмечено занятий за последние 30 дней: ${unmarked.length}` });
    }
    return out;
  }));

  // ---------- отчёты (CSV) ----------
  const csv = (rows) => '\ufeff' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  api.get('/reports/groups.csv', admin, (req, res, next) => {
    try {
      const c = ctx(), h = horizonOf(req.query);
      const rows = [['Группа', 'Программа', 'Горизонт до', 'Цель, ч', 'Проведено, ч', 'Ожидается, ч', 'Не состоится, ч', 'Дефицит, ч', 'Прогноз, %', 'Риск']];
      for (const g of c.groups) { const f = C.forecastGroup(c, g, h); rows.push([f.group_name, f.program_name, f.until, f.target, f.done, f.expected, f.lost_hours, f.deficit, String(f.percent_forecast).replace('.', ','), f.risk ? 'да' : 'нет']); }
      res.set('Content-Disposition', 'attachment; filename="groups.csv"').send(csv(rows));
    } catch (e) { next(e); }
  });
  api.get('/reports/teachers.csv', admin, (req, res, next) => {
    try {
      const c = ctx();
      const rows = [['Педагог', 'Неделя с', 'Часов', 'Максимум', 'Загрузка, %']];
      for (const t of c.teachers) for (let i = 0; i < 4; i++) { const w = C.teacherWeekLoad(c, t, D.addDays(D.mondayOf(c.today), i * 7)); rows.push([t.full_name, w.week_start, w.hours, w.max_hours, String(w.percent).replace('.', ',')]); }
      res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="teachers.csv"').send(csv(rows));
    } catch (e) { next(e); }
  });

  app.use('/api', api);
  app.use('/vendor', express.static(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist')));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Не найдено' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Некорректный JSON' });
    const status = err.status || 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Внутренняя ошибка сервера' : err.message });
  });
  return app;
}

module.exports = { createApp, STATUS_RU };
