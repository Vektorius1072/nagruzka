'use strict';
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  risk_threshold: '90',        // порог риска, % прогнозного выполнения
  year_start: '2026-09-01',    // начало учебного года
  year_end: '2027-05-31',      // конец учебного года
  half_end: '2026-12-31',      // конец первого полугодия
  day_start: '09:00',          // начало рабочего дня для занятий
  day_end: '20:00',            // конец рабочего дня для занятий
  slot_step: '60',             // шаг подбора времени начала, минут
  working_days: '1,2,3,4,5,6', // допустимые дни недели (1 = понедельник ... 6 = суббота)
  max_group_hours_day: '4',    // максимум академических часов в день у группы
  search_days: '60',           // на сколько дней вперёд искать свободное время
  w_compensation: '0.6',       // вес: компенсированный дефицит
  w_changes: '0.2',            // вес: число изменений расписания
  w_extra: '0.2',              // вес: дополнительная нагрузка
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  qualification TEXT NOT NULL DEFAULT '',
  max_hours_week INTEGER NOT NULL DEFAULT 18 CHECK (max_hours_week > 0)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  total_hours INTEGER NOT NULL CHECK (total_hours > 0)
);
CREATE TABLE IF NOT EXISTS teacher_programs (
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  PRIMARY KEY (teacher_id, program_id)
);
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  program_id INTEGER NOT NULL REFERENCES programs(id)
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  substitute_id INTEGER REFERENCES teachers(id),
  room_id INTEGER REFERENCES rooms(id),
  lesson_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  hours INTEGER NOT NULL DEFAULT 2 CHECK (hours > 0),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','cancelled','moved')),
  is_compensation INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_lessons_date ON lessons(lesson_date);
CREATE INDEX IF NOT EXISTS idx_lessons_group ON lessons(group_id);
CREATE TABLE IF NOT EXISTS absences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  hours INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','rejected','obsolete')),
  score REAL NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS calendar_days (
  day TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  const ins = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
  return db;
}

module.exports = { openDb, DEFAULT_SETTINGS };
