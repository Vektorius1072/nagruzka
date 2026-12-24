'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const bcrypt = require('bcryptjs');
const { openDb } = require('../src/db');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nagruzka-test-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
function command(file, args, env = {}) {
  const values = { ...process.env };
  for (const key of ['ADMIN_PASSWORD', 'DB_FILE', 'DEMO_MODE', 'HOST', 'SESSION_SECRET']) delete values[key];
  return spawnSync(process.execPath, [file, ...args], { env: { ...values, ...env }, encoding: 'utf8', timeout: 5000 });
}

test('чистый обычный запуск без выбранного пароля завершается без создания администратора', () => {
  const file = path.join(dir, 'fresh.db');
  const r = command('server.js', ['--check-config'], { DB_FILE: file });
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/ADMIN_PASSWORD/);
  const db = openDb(file);
  expect(db.prepare('SELECT COUNT(*) AS n FROM users').get().n).toBe(0);
  db.close();
});

test('готовый администратор не перезаписывается при проверке запуска', () => {
  const file = path.join(dir, 'existing.db');
  const db = openDb(file);
  const strong = 'fixture-only-4jLqz-1024!';
  db.prepare("INSERT INTO users(login,password_hash,role) VALUES ('admin',?,'admin')").run(bcrypt.hashSync(strong, 4));
  const others = 'different-fixture-only-F5wP7!';
  const r = command('server.js', ['--check-config'], { DB_FILE: file, ADMIN_PASSWORD: others });
  expect(r.status).toBe(0);
  expect(r.stdout + r.stderr).not.toContain(others);
  expect(bcrypt.compareSync(strong, db.prepare("SELECT password_hash FROM users WHERE login='admin'").get().password_hash)).toBe(true);
  db.close();
});

test('обычный запуск отклоняет старый демонстрационный пароль; явный сброс требует новый', () => {
  const file = path.join(dir, 'legacy.db');
  const db = openDb(file);
  db.prepare("INSERT INTO users(login,password_hash,role) VALUES ('admin',?,'admin')").run(bcrypt.hashSync('admin123', 4));
  db.close();
  expect(command('server.js', ['--check-config'], { DB_FILE: file }).status).toBe(1);
  const fresh = 'fixture-only-new-FST-642!';
  expect(command('scripts/admin-reset.js', ['admin'], { DB_FILE: file, ADMIN_PASSWORD: fresh }).status).toBe(0);
  expect(command('server.js', ['--check-config'], { DB_FILE: file }).status).toBe(0);
});

test('деморежим не открывает произвольную рабочую базу', () => {
  const file = path.join(dir, 'work.db');
  const r = command('server.js', ['--demo', '--check-config'], { DB_FILE: file });
  expect(r.status).toBe(1);
  expect(fs.existsSync(file)).toBe(false);
  expect(command('scripts/seed.js', ['--demo', '--reset'], { DB_FILE: file }).status).toBe(1);
});

test('бэкап включает записи WAL, восстановление не перезаписывает существующие файлы', () => {
  const file = path.join(dir, 'live.db');
  const db = openDb(file);
  db.pragma('wal_autocheckpoint = 0');
  db.prepare("INSERT INTO programs(name,total_hours) VALUES ('Проверка WAL', 24)").run();
  expect(fs.statSync(file + '-wal').size).toBeGreaterThan(0);
  const backup = path.join(dir, 'backup.db'), restored = path.join(dir, 'restored.db');
  expect(command('scripts/db-snapshot.js', ['backup', backup], { DB_FILE: file }).status).toBe(0);
  expect(command('scripts/db-snapshot.js', ['verify', backup]).status).toBe(0);
  expect(command('scripts/db-snapshot.js', ['restore', backup, restored]).status).toBe(0);
  expect(command('scripts/db-snapshot.js', ['restore', backup, restored]).status).toBe(1);
  const copy = openDb(restored);
  expect(copy.prepare('SELECT name FROM programs').get().name).toBe('Проверка WAL');
  copy.close();
  db.close();
});

test('посторонний или битый файл не публикуется как восстановленная база', () => {
  const foreign = path.join(dir, 'foreign.db'), target = path.join(dir, 'target.db');
  fs.writeFileSync(foreign, 'not a sqlite database');
  expect(command('scripts/db-snapshot.js', ['verify', foreign]).status).toBe(1);
  expect(command('scripts/db-snapshot.js', ['restore', foreign, target]).status).toBe(1);
  expect(fs.existsSync(target)).toBe(false);
});

test('первичная настройка сохраняет только хеш, а известный пароль не принимает', () => {
  const { prepareUsers } = require('../src/admin');
  const db = openDb(':memory:');
  expect(() => prepareUsers(db, { password: 'admin123' })).toThrow(/ADMIN_PASSWORD/);
  const chosen = 'fixture-bootstrap-Ab5#x_26';
  expect(prepareUsers(db, { password: chosen })).toBe(true);
  const hash = db.prepare("SELECT password_hash FROM users WHERE login = 'admin'").get().password_hash;
  expect(hash).not.toContain(chosen);
  expect(bcrypt.compareSync(chosen, hash)).toBe(true);
  expect(prepareUsers(db, { password: 'fixture-other-29!passwd' })).toBe(false);
  db.close();
});
