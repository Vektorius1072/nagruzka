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
