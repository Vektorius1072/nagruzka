'use strict';
/**
 * Демонстрационные данные: педагоги, программы, группы, расписание на учебный год,
 * несколько отмен и отсутствий, чтобы на панели сразу были риски и рекомендации.
 * Запуск: npm run seed -- --demo.
 */
const bcrypt = require('bcryptjs');
const { openDb } = require('../src/db');
const { databaseFile } = require('../src/runtime-paths');
const { DEMO_ADMIN_PASSWORD, DEMO_TEACHER_PASSWORD } = require('../src/admin');
const D = require('../src/logic/dates');

let file;
try {
  if (!process.argv.includes('--demo') || process.argv.includes('--reset')) {
    throw new Error('Запустите npm run seed -- --demo. Автоматический сброс существующей базы отключён.');
  }
  file = databaseFile({ demo: true });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
process.umask(0o077);
const db = openDb(file);
if (db.prepare('SELECT COUNT(*) AS n FROM teachers').get().n) {
  console.log('В демобазе уже есть данные. Ничего не изменено.');
  db.close();
  process.exit(0);
}
const today = D.todayISO();
const S = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));

const tx = db.transaction(() => {
  db.prepare("INSERT OR IGNORE INTO users(login, password_hash, role) VALUES ('admin', ?, 'admin')").run(bcrypt.hashSync(DEMO_ADMIN_PASSWORD, 10));

  const prog = {};
  for (const [key, name, hours] of [['py', 'Основы программирования на Python', 144], ['rb', 'Робототехника', 144], ['web', 'Веб-дизайн', 108], ['3d', '3D-моделирование', 72]]) {
    prog[key] = db.prepare('INSERT INTO programs(name, total_hours) VALUES (?, ?)').run(name, hours).lastInsertRowid;
  }
  const teachers = [
    ['Иванова Анна Сергеевна', 'Высшая категория', 18, ['py', 'web'], 'ivanova'],
    ['Петров Дмитрий Олегович', 'Первая категория', 20, ['py', '3d'], 'petrov'],
    ['Сидорова Елена Викторовна', 'Высшая категория', 18, ['rb', '3d'], 'sidorova'],
    ['Кузнецов Игорь Павлович', 'Первая категория', 16, ['rb', 'web'], 'kuznetsov'],
    ['Морозова Ольга Андреевна', 'Без категории', 20, ['py', 'rb'], 'morozova'],
    ['Волков Артём Игоревич', 'Первая категория', 14, ['web', '3d'], 'volkov'],
  ];
  const T = [];
  for (const [name, q, max, progs, login] of teachers) {
    const id = db.prepare('INSERT INTO teachers(full_name, qualification, max_hours_week) VALUES (?, ?, ?)').run(name, q, max).lastInsertRowid;
    for (const p of progs) db.prepare('INSERT INTO teacher_programs(teacher_id, program_id) VALUES (?, ?)').run(id, prog[p]);
    db.prepare("INSERT INTO users(login, password_hash, role, teacher_id) VALUES (?, ?, 'teacher', ?)").run(login, bcrypt.hashSync(DEMO_TEACHER_PASSWORD, 10), id);
    T.push(Number(id));
  }
  const R = ['Кабинет 101', 'Кабинет 102', 'Кабинет 103', 'Лаборатория'].map((n) => Number(db.prepare('INSERT INTO rooms(name) VALUES (?)').run(n).lastInsertRowid));

  const holidays = [['2026-11-04', 'День народного единства'], ['2027-02-23', 'День защитника Отечества'], ['2027-03-08', 'Международный женский день'],
    ['2027-05-03', 'Перенос праздничного дня'], ['2027-05-10', 'День Победы (перенос)']];
  for (let d = 1; d <= 8; d++) holidays.push([`2027-01-0${d}`, 'Новогодние каникулы']);
  holidays.push(['2027-05-01', 'Праздник Весны и Труда']);
  for (const [day, title] of holidays) db.prepare('INSERT INTO calendar_days(day, title) VALUES (?, ?)').run(day, title);
  const hol = new Set(holidays.map((h) => h[0]));

  // группа, программа, педагог, кабинет, дни недели, время начала
  const groups = [
    ['Python-1', 'py', 0, 0, [1, 3], '15:00'], ['Python-2', 'py', 1, 1, [1, 3], '15:00'],
    ['Робототехника-1', 'rb', 2, 2, [2, 4], '15:00'], ['Робототехника-2', 'rb', 3, 1, [2, 4], '15:00'],
    ['Веб-дизайн-1', 'web', 0, 2, [2, 4], '17:00'], ['Веб-дизайн-2', 'web', 5, 2, [1, 3], '17:00'],
    ['3D-моделирование-1', '3d', 1, 3, [1, 3], '17:00'], ['3D-моделирование-2', '3d', 5, 3, [2, 4], '17:00'],
  ];
  const insL = db.prepare(`INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status)
    VALUES (?, ?, ?, ?, ?, 2, ?)`);
  const total = Object.fromEntries(db.prepare('SELECT id, total_hours FROM programs').all().map((p) => [p.id, p.total_hours]));
  groups.forEach(([name, p, ti, ri, days, start], gi) => {
    const gid = db.prepare('INSERT INTO groups(name, program_id) VALUES (?, ?)').run(name, prog[p]).lastInsertRowid;
    let planned = 0, n = 0;
    for (let d = S.year_start; d <= S.year_end && planned + 2 <= total[prog[p]]; d = D.addDays(d, 1)) {
      if (!days.includes(D.isoWeekday(d)) || hol.has(d)) continue;
      n += 1;
      let status = d < today ? 'done' : 'planned';
      // несколько прошедших занятий отменены — это создаёт «живой» дефицит
      if (d < today && ((gi === 1 && n % 9 === 0) || (gi === 3 && n % 11 === 0))) status = 'cancelled';
      insL.run(gid, T[ti], R[ri], d, start, status);
      planned += 2;
    }
  });

  // отсутствия: командировка в ближайшие недели и больничный (часть занятий уже отменена)
  db.prepare('INSERT INTO absences(teacher_id, kind, date_from, date_to) VALUES (?, ?, ?, ?)').run(T[0], 'Командировка', D.addDays(today, 2), D.addDays(today, 29));
  db.prepare('INSERT INTO absences(teacher_id, kind, date_from, date_to) VALUES (?, ?, ?, ?)').run(T[5], 'Больничный', D.addDays(today, -6), D.addDays(today, 3));
  db.prepare("UPDATE lessons SET status = 'cancelled' WHERE teacher_id = ? AND lesson_date >= ? AND lesson_date < ? AND status = 'done'").run(T[5], D.addDays(today, -6), today);
});
tx();
console.log('Демонстрационные данные созданы.');
console.log('Запуск: npm run start:demo. Демонстрационные учётные записи описаны в README.');
db.close();
