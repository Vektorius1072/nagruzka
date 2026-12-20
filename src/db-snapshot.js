'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const required = ['users', 'teachers', 'teacher_programs', 'programs', 'groups', 'rooms',
  'lessons', 'absences', 'recommendations', 'calendar_days', 'settings'];

function verifyConnection(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all());
  if (!required.every((table) => tables.has(table))) throw new Error('Файл не содержит схему базы ИАС «Нагрузка».');
  const integrity = db.pragma('integrity_check');
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('Проверка целостности SQLite не пройдена.');
  if (db.pragma('foreign_key_check').length) throw new Error('В базе нарушены внешние ключи.');
}

function verifyFile(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try { verifyConnection(db); }
  finally { db.close(); }
}

function ensureNewFile(destination) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (fs.lstatSync(destination + suffix, { throwIfNoEntry: false })) {
      throw new Error('Файл назначения или его журнал уже существует. Выберите новый путь.');
    }
  }
}

async function snapshot(source, destination) {
  destination = path.resolve(destination);
  ensureNewFile(destination);
  const directory = fs.mkdtempSync(path.join(path.dirname(destination), '.nagruzka-copy-'));
  const staged = path.join(directory, 'stage.db');
  try {
    const db = new Database(source, { readonly: true, fileMustExist: true });
    try {
      verifyConnection(db);
      await db.backup(staged);
    } finally { db.close(); }

    // Make the copy self-contained without changing the source database.
    const copy = new Database(staged, { fileMustExist: true });
    try {
      if (copy.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') {
        throw new Error('Не удалось подготовить копию без отдельного журнала.');
      }
      verifyConnection(copy);
    } finally { copy.close(); }
    fs.chmodSync(staged, 0o600);
    ensureNewFile(destination);
    // Atomic, non-overwriting publication on the same filesystem.
    fs.linkSync(staged, destination);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

module.exports = { snapshot, verifyFile };
