'use strict';
const bcrypt = require('bcryptjs');
const { openDb } = require('../src/db');
const D = require('../src/logic/dates');

/**
 * Контрольный пример из ТЗ: программа на 144 ч., проведено 72 ч. (50 %),
 * из оставшихся 72 ч. 24 ч. выпадают из-за командировки педагога -> прогноз 120 ч. (83,3 %), дефицит 24 ч.
 */
function makeWorld() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users(login, password_hash, role) VALUES ('admin', ?, 'admin')").run(bcrypt.hashSync('admin123', 4));
  const prog = db.prepare('INSERT INTO programs(name, total_hours) VALUES (?, 144)').run('Python').lastInsertRowid;
  const mk = (name, max) => db.prepare('INSERT INTO teachers(full_name, qualification, max_hours_week) VALUES (?, ?, ?)').run(name, '', max).lastInsertRowid;
  const t1 = mk('Иванова А.С.', 18), t2 = mk('Петров Д.О.', 18), t3 = mk('Сидорова Е.В.', 4);
  for (const t of [t1, t2, t3]) db.prepare('INSERT INTO teacher_programs(teacher_id, program_id) VALUES (?, ?)').run(t, prog);
  db.prepare("INSERT INTO users(login, password_hash, role, teacher_id) VALUES ('ivanova', ?, 'teacher', ?)").run(bcrypt.hashSync('teacher123', 4), t1);
  db.prepare("INSERT INTO users(login, password_hash, role, teacher_id) VALUES ('petrov', ?, 'teacher', ?)").run(bcrypt.hashSync('teacher123', 4), t2);
  const r1 = db.prepare("INSERT INTO rooms(name) VALUES ('Кабинет 1')").run().lastInsertRowid;
  db.prepare("INSERT INTO rooms(name) VALUES ('Кабинет 2')").run();
  const g = db.prepare('INSERT INTO groups(name, program_id) VALUES (?, ?)').run('Python-1', prog).lastInsertRowid;
  const today = '2027-01-06';
  const ins = db.prepare("INSERT INTO lessons(group_id, teacher_id, room_id, lesson_date, start_time, hours, status) VALUES (?, ?, ?, ?, '15:00', 2, ?)");
  for (let i = 0; i < 72; i++) {
    const d = D.addDays('2026-09-02', (i >> 1) * 7 + (i % 2) * 2); // среда и пятница
    ins.run(g, t1, r1, d, d < today ? 'done' : 'planned');
  }
  db.prepare("INSERT INTO absences(teacher_id, kind, date_from, date_to) VALUES (?, 'Командировка', '2027-01-06', '2027-02-13')").run(t1);
  return { db, today, ids: { prog, t1, t2, t3, r1, g } };
}
module.exports = { makeWorld };
