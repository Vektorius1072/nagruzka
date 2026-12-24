'use strict';
const request = require('supertest');
const { makeWorld } = require('./helpers');
const { createApp } = require('../src/app');

function setup() {
  const w = makeWorld();
  const app = createApp(w.db, { today: w.today, secret: 'test', lockMs: 200 });
  return { ...w, app };
}
async function login(app, user, pass) {
  const agent = request.agent(app);
  const r = await agent.post('/api/login').send({ login: user, password: pass });
  return { agent, r };
}

describe('вход и роли', () => {
  test('неверный пароль и блокировка после трёх попыток', async () => {
    const { app } = setup();
    const a = request(app);
    let r = await a.post('/api/login').send({ login: 'admin', password: 'x' });
    expect(r.status).toBe(401); expect(r.body.error).toMatch(/Осталось попыток: 2/);
    await a.post('/api/login').send({ login: 'admin', password: 'x' });
    r = await a.post('/api/login').send({ login: 'admin', password: 'x' });
    expect(r.status).toBe(429);
    r = await a.post('/api/login').send({ login: 'admin', password: 'admin123' });
    expect(r.status).toBe(429); // даже верный пароль во время блокировки
    await new Promise((res) => setTimeout(res, 250));
    r = await a.post('/api/login').send({ login: 'admin', password: 'admin123' });
    expect(r.status).toBe(200);
  });

  test('SQL-инъекция в логине не даёт войти', async () => {
    const { app } = setup();
    const r = await request(app).post('/api/login').send({ login: "admin' OR '1'='1", password: "' OR '1'='1" });
    expect(r.status).toBe(401);
  });

  test('без входа API закрыт; педагог не имеет доступа к админским функциям', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/teachers')).status).toBe(401);
    const { agent } = await login(app, 'ivanova', 'teacher123');
    expect((await agent.post('/api/teachers').send({ full_name: 'X', max_hours_week: 10 })).status).toBe(403);
    expect((await agent.get('/api/analytics/overview')).status).toBe(403);
    expect((await agent.get('/api/recommendations')).status).toBe(403);
    expect((await agent.get('/api/settings')).status).toBe(403);
  });

  test('педагог видит только свои занятия и отмечает только свои', async () => {
    const { app, db, ids } = setup();
    const { agent } = await login(app, 'petrov', 'teacher123');
    const r = await agent.get('/api/lessons?from=2026-09-01&to=2027-06-30');
    expect(r.body).toHaveLength(0);
    const lesson = db.prepare("SELECT id FROM lessons WHERE status = 'done' LIMIT 1").get();
    const m = await agent.post(`/api/lessons/${lesson.id}/mark`).send({ status: 'cancelled' });
    expect(m.status).toBe(403);
  });
});

describe('расписание', () => {
  test('конфликт расписания возвращает 409, корректное занятие создаётся', async () => {
    const { app, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    // у Петрова нет занятий, но допуск к программе есть; кабинет r1 занят в 15:00 в среду 2027-03-10
    const body = { group_id: ids.g, teacher_id: ids.t2, room_id: ids.r1, lesson_date: '2027-03-10', start_time: '15:00', hours: 2 };
    let r = await agent.post('/api/lessons').send(body);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Конфликт/);
    r = await agent.post('/api/lessons').send({ ...body, lesson_date: '2027-03-11', start_time: '17:00' }); // четверг
    expect(r.status).toBe(200);
    r = await agent.post('/api/lessons').send({ ...body, lesson_date: '2027-03-11', start_time: '25:00' });
    expect(r.status).toBe(400);
  });

  test('генерация не превышает часы программы и пропускает нерабочие дни', async () => {
    const { app, db, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const g2 = db.prepare("INSERT INTO groups(name, program_id) VALUES ('Python-2', ?)").run(ids.prog).lastInsertRowid;
    await agent.post('/api/calendar').send({ day: '2027-03-15', title: 'Тестовый праздник' }); // понедельник
    const r = await agent.post('/api/lessons/generate').send({
      group_id: g2, teacher_id: ids.t2, room_id: null, weekdays: [1], start_time: '10:00', hours: 2,
      date_from: '2027-03-01', date_to: '2027-03-31',
    });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(4); // понедельников 5 (1, 8, 15, 22, 29), 15-е — праздник
    expect(r.body.skipped.join()).toMatch(/нерабочий день/);
  });

  test('педагог с отсутствием не получает занятие', async () => {
    const { app, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const r = await agent.post('/api/lessons').send({ group_id: ids.g, teacher_id: ids.t1, lesson_date: '2027-01-12', start_time: '09:00', hours: 2 });
    expect(r.status).toBe(409); expect(r.body.error).toMatch(/отсутствует/);
  });
});

describe('аналитика и рекомендации', () => {
  test('панель показывает риск, рекомендации применяются, дефицит исчезает', async () => {
    const { app, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    let r = await agent.get('/api/analytics/overview?horizon=year');
    expect(r.status).toBe(200);
    expect(r.body.groups[0].deficit).toBe(24);
    expect(r.body.kpi.risk_groups).toBe(1);
    r = await agent.post('/api/recommendations/calc').send({ horizon: 'year' });
    expect(r.body.variants).toBeGreaterThan(0);
    r = await agent.get('/api/recommendations');
    expect(r.body[0].details.items.length).toBeGreaterThan(0);
    const id = r.body[0].id;
    r = await agent.post(`/api/recommendations/${id}/accept`).send({});
    expect(r.status).toBe(200);
    expect(r.body.forecast.deficit).toBe(0);
    r = await agent.post(`/api/recommendations/${id}/accept`).send({});
    expect(r.status).toBe(404); // повторно применить нельзя
  });

  test('регистрация отсутствия сообщает о затронутых занятиях', async () => {
    const { app, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const r = await agent.post('/api/absences').send({ teacher_id: ids.t1, kind: 'Больничный', date_from: '2027-03-01', date_to: '2027-03-07' });
    expect(r.status).toBe(200);
    expect(r.body.affected_lessons).toBe(2);
    expect((await agent.post('/api/absences').send({ teacher_id: ids.t1, kind: 'Отпуск', date_from: '2027-03-08', date_to: '2027-03-01' })).status).toBe(400);
  });

  test('уведомления педагога о замене и экспорт CSV', async () => {
    const { app, db, ids } = setup();
    db.prepare("UPDATE lessons SET substitute_id = ? WHERE lesson_date = '2027-01-08'").run(ids.t2);
    const { agent } = await login(app, 'petrov', 'teacher123');
    const n = await agent.get('/api/notifications');
    expect(n.body.some((x) => /замена/i.test(x.text))).toBe(true);
    const admin = (await login(app, 'admin', 'admin123')).agent;
    const csv = await admin.get('/api/reports/groups.csv?horizon=year');
    expect(csv.status).toBe(200);
    expect(csv.text).toMatch(/"Группа";"Программа"/);
    expect(csv.text).toMatch(/Python-1/);
  });
});

describe('согласованность расписания', () => {
  test('некорректная календарная дата получает понятный ответ 400', async () => {
    const { app } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const r = await agent.post('/api/calendar').send({ day: '2027-99-99', title: 'Пробный день' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Дата/);
  });

  test('согласованные настройки записываются вместе, а неверные не сохраняются частично', async () => {
    const { app } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const before = (await agent.get('/api/settings')).body;
    expect((await agent.put('/api/settings').send({ risk_threshold: 85, day_start: '20:00' })).status).toBe(400);
    expect((await agent.put('/api/settings').send({ year_start: '2027-01-01' })).status).toBe(400);
    expect((await agent.get('/api/settings')).body).toEqual(before);
    expect((await agent.put('/api/settings').send({ day_start: '20:00', day_end: '22:00' })).status).toBe(200);
  });

  test('отменённое занятие нельзя вернуть в занятый слот', async () => {
    const { app, db, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const data = { group_id: ids.g, teacher_id: ids.t2, room_id: ids.r1, lesson_date: '2027-03-11', start_time: '10:00', hours: 2 };
    const created = await agent.post('/api/lessons').send(data);
    expect(created.status).toBe(200);
    const id = created.body.id;
    expect((await agent.post('/api/lessons/' + id + '/mark').send({ status: 'cancelled' })).status).toBe(200);
    const overlapping = await agent.post('/api/lessons').send(data);
    expect(overlapping.status).toBe(200);
    expect((await agent.post('/api/lessons/' + id + '/mark').send({ status: 'planned' })).status).toBe(409);
    expect(db.prepare('SELECT status FROM lessons WHERE id = ?').get(id).status).toBe('cancelled');
    expect((await agent.delete('/api/lessons/' + overlapping.body.id)).status).toBe(200);
    expect((await agent.post('/api/lessons/' + id + '/mark').send({ status: 'planned' })).status).toBe(200);
  });

  test('редактирование проверяет фактического педагога и сохраняет признак компенсации', async () => {
    const { app, db, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const lesson = db.prepare("SELECT id FROM lessons WHERE lesson_date = '2027-01-06'").get();
    db.prepare('UPDATE lessons SET substitute_id = ? WHERE id = ?').run(ids.t2, lesson.id);
    const r = await agent.put('/api/lessons/' + lesson.id).send({ start_time: '10:00', is_compensation: true });
    expect(r.status).toBe(200);
    expect(db.prepare('SELECT start_time, is_compensation, substitute_id FROM lessons WHERE id = ?').get(lesson.id))
      .toEqual({ start_time: '10:00', is_compensation: 1, substitute_id: ids.t2 });
    const g2 = db.prepare("INSERT INTO groups(name, program_id) VALUES ('Python-2', ?)").run(ids.prog).lastInsertRowid;
    db.prepare("INSERT INTO lessons(group_id, teacher_id, lesson_date, start_time, hours, status) VALUES (?, ?, '2027-03-11', '10:00', 2, 'planned')").run(g2, ids.t2);
    expect((await agent.put('/api/lessons/' + lesson.id).send({ lesson_date: '2027-03-11' })).status).toBe(409);
    expect((await agent.put('/api/lessons/' + lesson.id).send({ teacher_id: ids.t3 })).status).toBe(200);
    expect(db.prepare('SELECT teacher_id, substitute_id FROM lessons WHERE id = ?').get(lesson.id))
      .toEqual({ teacher_id: ids.t3, substitute_id: null });
  });

  test('повторная генерация после переноса не добавляет часы сверх плана', async () => {
    const { app, db, ids } = setup();
    const { agent } = await login(app, 'admin', 'admin123');
    const existing = db.prepare("SELECT id FROM lessons WHERE lesson_date = '2027-01-06'").get();
    db.prepare("UPDATE lessons SET status = 'moved' WHERE id = ?").run(existing.id);
    db.prepare("INSERT INTO lessons(group_id, teacher_id, lesson_date, start_time, hours, status, is_compensation) VALUES (?, ?, '2027-01-07', '10:00', 2, 'planned', 1)").run(ids.g, ids.t2);
    const r = await agent.post('/api/lessons/generate').send({
      group_id: ids.g, teacher_id: ids.t2, weekdays: [4], start_time: '12:00', hours: 2,
      date_from: '2027-04-01', date_to: '2027-04-01',
    });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(0);
    expect(r.body.plan_reached).toBe(true);
  });
});

describe('предпросмотр рекомендации', () => {
  async function getSavedRecommendation(app, db, ids) {
    const { agent } = await login(app, 'admin', 'admin123');
    await agent.post('/api/recommendations/calc').send({ group_id: ids.g, horizon: 'year' }).expect(200);
    const list = (await agent.get('/api/recommendations').expect(200)).body;
    const rec = list.find((item) => item.details.items.some((x) => x.type === 'substitute'));
    expect(rec).toBeDefined();
    return { agent, rec };
  }

  test('предпросмотр ничего не записывает, показывает последствия и совпадает с применением', async () => {
    const { app, db, ids } = setup();
    const { agent, rec } = await getSavedRecommendation(app, db, ids);
    const before = db.prepare('SELECT * FROM lessons ORDER BY id').all();
    const url = '/api/recommendations/' + rec.id;
    const preview = (await agent.get(url + '/preview').expect(200)).body;
    expect(preview.before.deficit).toBe(24);
    expect(preview.covered_hours).toBe(preview.before.deficit - preview.after.deficit);
    expect(preview.after.deficit).toBeLessThan(24);
    expect(preview.changes.some((x) => x.before && x.after.teacher_name !== x.before.teacher_name)).toBe(true);
    expect(preview.teacher_weeks.some((x) => x.delta > 0 && x.after <= x.max_hours)).toBe(true);
    expect(db.prepare('SELECT * FROM lessons ORDER BY id').all()).toEqual(before);
    expect(db.prepare('SELECT status FROM recommendations WHERE id=?').get(rec.id).status).toBe('new');
    const result = await agent.post(url + '/accept').send({ preview_version: preview.version }).expect(200);
    expect(result.body.forecast).toEqual(preview.after);
  });

  test('изменённая нагрузка требует заново посмотреть последствия', async () => {
    const { app, db, ids } = setup();
    const { agent, rec } = await getSavedRecommendation(app, db, ids);
    const url = '/api/recommendations/' + rec.id;
    const preview = (await agent.get(url + '/preview').expect(200)).body;
    const teacher = preview.teacher_weeks[0];
    db.prepare('UPDATE teachers SET max_hours_week = max_hours_week + 1 WHERE id = ?').run(teacher.teacher_id);
    const before = db.prepare('SELECT * FROM lessons ORDER BY id').all();
    await agent.post(url + '/accept').send({ preview_version: preview.version }).expect(409);
    expect(db.prepare('SELECT * FROM lessons ORDER BY id').all()).toEqual(before);
    const updated = (await agent.get(url + '/preview').expect(200)).body;
    expect(updated.version).not.toBe(preview.version);
  });

  test('устаревший вариант не обещает компенсацию, а преподавателю предпросмотр недоступен', async () => {
    const { app, db, ids } = setup();
    const { agent, rec } = await getSavedRecommendation(app, db, ids);
    const path = '/api/recommendations/' + rec.id + '/preview';
    const teacher = (await login(app, 'petrov', 'teacher123')).agent;
    await teacher.get(path).expect(403);
    db.prepare('DELETE FROM absences').run();
    await agent.get(path).expect(409);
    expect(db.prepare('SELECT status FROM recommendations WHERE id=?').get(rec.id).status).toBe('new');
  });
});
