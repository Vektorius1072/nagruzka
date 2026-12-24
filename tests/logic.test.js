'use strict';
const { makeWorld } = require('./helpers');
const C = require('../src/logic/calc');
const O = require('../src/logic/optimizer');
const D = require('../src/logic/dates');

describe('прогноз выполнения', () => {
  test('контрольный пример из ТЗ: 72 ч. проведено, прогноз 120 ч., дефицит 24 ч.', () => {
    const { db, today, ids } = makeWorld();
    const ctx = C.buildContext(db, today);
    const f = C.forecastGroup(ctx, ctx.groupById[ids.g]);
    expect(f.target).toBe(144);
    expect(f.done).toBe(72);
    expect(f.percent_done).toBe(50);
    expect(f.expected).toBe(120);
    expect(f.percent_forecast).toBe(83.3);
    expect(f.deficit).toBe(24);
    expect(f.lost_hours).toBe(24);
    expect(f.risk).toBe(true);
  });

  test('без отсутствий дефицита нет', () => {
    const { db, today, ids } = makeWorld();
    db.prepare('DELETE FROM absences').run();
    const ctx = C.buildContext(db, today);
    const f = C.forecastGroup(ctx, ctx.groupById[ids.g]);
    expect(f.deficit).toBe(0);
    expect(f.percent_forecast).toBe(100);
    expect(f.risk).toBe(false);
  });

  test('замена педагога засчитывается группе и не считается нагрузкой отсутствующего', () => {
    const { db, today, ids } = makeWorld();
    db.prepare("UPDATE lessons SET substitute_id = ? WHERE status = 'planned'").run(ids.t2);
    const ctx = C.buildContext(db, today);
    expect(C.forecastGroup(ctx, ctx.groupById[ids.g]).deficit).toBe(0);
    const load = C.teacherWeekLoad(ctx, ctx.teacherById[ids.t1], D.mondayOf(today));
    expect(load.hours).toBe(0);
    expect(C.teacherWeekLoad(ctx, ctx.teacherById[ids.t2], D.mondayOf(today)).hours).toBe(4);
  });

  test('праздничный день сокращает прогноз', () => {
    const { db, today, ids } = makeWorld();
    db.prepare('DELETE FROM absences').run();
    db.prepare("INSERT INTO calendar_days(day, title) VALUES ('2027-03-10', 'Праздник')").run(); // среда
    const ctx = C.buildContext(db, today);
    expect(C.forecastGroup(ctx, ctx.groupById[ids.g]).deficit).toBe(2);
  });
});

describe('оптимизация', () => {
  test('варианты покрывают дефицит и не нарушают ограничения', () => {
    const { db, today, ids } = makeWorld();
    const ctx = C.buildContext(db, today);
    const res = O.buildVariants(ctx, ctx.groupById[ids.g]);
    expect(res.forecast.deficit).toBe(24);
    expect(res.variants.length).toBeGreaterThan(0);
    const best = res.variants[0];
    expect(best.covers_all).toBe(true);
    for (const v of res.variants) {
      expect(v.score).toBeLessThanOrEqual(100);
      for (const it of v.items) {
        expect(it.date >= D.addDays(today, 0)).toBe(true);
        expect(ctx.admissions[it.teacher_id].has(ctx.groupById[ids.g].program_id)).toBe(true); // допуск к программе
        expect(C.isAbsent(ctx, it.teacher_id, it.date)).toBe(false);                           // педагог не отсутствует
      }
    }
    // варианты отсортированы по убыванию оценки
    const scores = res.variants.map((v) => v.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  test('педагог с малым лимитом часов не получает замены сверх нагрузки', () => {
    const { db, today, ids } = makeWorld();
    const ctx = C.buildContext(db, today);
    const res = O.buildVariants(ctx, ctx.groupById[ids.g]);
    const perWeek = {};
    for (const v of res.variants) {
      const week = {};
      for (const it of v.items) if (it.teacher_id === ids.t3) { const w = D.mondayOf(it.date); week[w] = (week[w] || 0) + it.hours; }
      for (const h of Object.values(week)) expect(h).toBeLessThanOrEqual(4);
      Object.assign(perWeek, week);
    }
  });

  test('после применения лучшего варианта дефицит исчезает', () => {
    const { db, today, ids } = makeWorld();
    let ctx = C.buildContext(db, today);
    const res = O.buildVariants(ctx, ctx.groupById[ids.g]);
    O.applyVariant(db, ctx, ctx.groupById[ids.g], res.variants[0]);
    ctx = C.buildContext(db, today);
    const f = C.forecastGroup(ctx, ctx.groupById[ids.g]);
    expect(f.deficit).toBe(0);
    expect(f.percent_forecast).toBeGreaterThanOrEqual(100);
  });

  test('вариант, ставший неактуальным, не применяется', () => {
    const { db, today, ids } = makeWorld();
    let ctx = C.buildContext(db, today);
    const res = O.buildVariants(ctx, ctx.groupById[ids.g]);
    const v = res.variants[0];
    // у заменяющего педагога появляется другое занятие в то же время
    const it = v.items[0];
    const g2 = db.prepare("INSERT INTO groups(name, program_id) VALUES ('Python-2', ?)").run(ctx.groupById[ids.g].program_id).lastInsertRowid;
    const [h, m] = it.start_time.split(':');
    db.prepare("INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status) VALUES (?, ?, NULL, ?, ?, 2, 'planned')")
      .run(g2, it.teacher_id, it.date, `${h}:${m}`);
    ctx = C.buildContext(db, today);
    expect(() => O.applyVariant(db, ctx, ctx.groupById[ids.g], v)).toThrow(/Расписание изменилось/);
  });
});

describe('границы календаря', () => {
  test('некорректная дата отвергается без исключения', () => {
    expect(D.isDate('2026-99-99')).toBe(false);
    expect(D.isDate('2027-02-29')).toBe(false);
    expect(D.isDate('2028-02-29')).toBe(true);
  });

  test('варианты за месяц не считают занятия следующего месяца', () => {
    const { db, ids } = makeWorld();
    db.prepare('DELETE FROM lessons').run();
    const day = '2027-03-31';
    db.prepare('INSERT INTO calendar_days(day, title) VALUES (?, ?)').run(day, 'Нерабочий день');
    db.prepare("INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status) VALUES (?, ?, ?, ?, '15:00', 2, 'planned')").run(ids.g, ids.t1, ids.r1, day);
    const ctx = C.buildContext(db, day);
    const res = O.buildVariants(ctx, ctx.groupById[ids.g], 'month');
    expect(res.forecast.deficit).toBe(2);
    expect(res.variants).toEqual([]);
  });

  test('нельзя назначить допзанятие педагогу без допуска', () => {
    const { db, today, ids } = makeWorld();
    db.prepare('DELETE FROM teacher_programs').run();
    const ctx = C.buildContext(db, today);
    expect(O.buildVariants(ctx, ctx.groupById[ids.g]).variants).toEqual([]);
  });

  test('замена не занимает уже используемый кабинет', () => {
    const { db, today, ids } = makeWorld();
    const g2 = db.prepare("INSERT INTO groups(name, program_id) VALUES ('Python-2', ?)").run(ids.prog).lastInsertRowid;
    db.prepare("INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status) VALUES (?, ?, ?, ?, '15:00', 2, 'planned')").run(g2, ids.t3, ids.r1, today);
    const ctx = C.buildContext(db, today);
    const source = ctx.lessons.find((l) => l.group_id === ids.g && l.lesson_date === today);
    const problems = O.checkItem(ctx, C.buildOccupancy(ctx, today), {
      type: 'substitute', lesson_id: source.id, date: today, start_time: '15:00',
      teacher_id: ids.t2, group_id: ids.g, room_id: ids.r1, hours: 2,
    }, today);
    expect(problems).toContain('кабинет занят');
  });

  test('устаревший перенос не меняет уже проведённое занятие и не добавляет новое', () => {
    const { db, today, ids } = makeWorld();
    let ctx = C.buildContext(db, today);
    const variant = O.buildVariants(ctx, ctx.groupById[ids.g]).variants.find((v) => v.items.some((i) => i.type === 'reschedule'));
    const item = variant.items.find((i) => i.type === 'reschedule');
    db.prepare("UPDATE lessons SET status = 'done' WHERE id = ?").run(item.lesson_id);
    const before = db.prepare('SELECT * FROM lessons ORDER BY id').all();
    ctx = C.buildContext(db, today);
    expect(() => O.applyVariant(db, ctx, ctx.groupById[ids.g], variant)).toThrow(/Расписание изменилось/);
    expect(db.prepare('SELECT * FROM lessons ORDER BY id').all()).toEqual(before);
  });
});
