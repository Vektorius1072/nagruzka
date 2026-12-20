'use strict';
const Database = require('better-sqlite3');
const { resetPassword } = require('../src/admin');
const { databaseFile } = require('../src/runtime-paths');

function main() {
  const login = process.argv[2];
  if (!login || process.argv.length !== 3) throw new Error('Использование: npm run password:reset -- <логин>');
  const db = new Database(databaseFile(), { fileMustExist: true });
  try { resetPassword(db, login, process.env.ADMIN_PASSWORD); }
  finally { db.close(); }
  console.log('Пароль изменён.');
}

try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
