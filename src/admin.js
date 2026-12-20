'use strict';
const bcrypt = require('bcryptjs');

const DEMO_ADMIN_PASSWORD = 'admin123';
const DEMO_TEACHER_PASSWORD = 'teacher123';
const DEMO_TEACHERS = new Set(['ivanova', 'petrov', 'sidorova', 'kuznetsov', 'morozova', 'volkov']);

function validateNewPassword(password) {
  if (typeof password !== 'string' || Array.from(password.trim()).length < 12 ||
      Buffer.byteLength(password, 'utf8') > 72 ||
      [DEMO_ADMIN_PASSWORD, DEMO_TEACHER_PASSWORD].includes(password.trim().toLowerCase())) {
    throw new Error('Задайте ADMIN_PASSWORD: не менее 12 символов, не более 72 байт UTF-8, не демонстрационный пароль.');
  }
  return password;
}

function prepareUsers(db, { demo = false, initialize = true, password } = {}) {
  const check = () => {
    const users = db.prepare('SELECT login, role, password_hash FROM users').all();
    const admins = users.filter((u) => u.role === 'admin');
    if (!demo) {
      const knownDemo = users.some((u) =>
        (u.role === 'admin' && bcrypt.compareSync(DEMO_ADMIN_PASSWORD, u.password_hash)) ||
        (u.role === 'teacher' && DEMO_TEACHERS.has(u.login) && bcrypt.compareSync(DEMO_TEACHER_PASSWORD, u.password_hash)));
      if (knownDemo) {
        throw new Error('В базе остались демонстрационные пароли. Смените их командой npm run password:reset -- <логин>.');
      }
    }
    if (admins.length) return false;
    if (users.some((u) => u.login === 'admin')) {
      throw new Error('Логин admin уже занят: существующая учётная запись не будет перезаписана.');
    }
    const selected = demo ? DEMO_ADMIN_PASSWORD : validateNewPassword(password);
    if (!initialize) return false;
    db.prepare("INSERT INTO users(login, password_hash, role) VALUES ('admin', ?, 'admin')").run(bcrypt.hashSync(selected, 10));
    return true;
  };
  return initialize ? db.transaction(check).immediate() : check();
}

function resetPassword(db, login, password) {
  const chosen = validateNewPassword(password);
  const update = db.prepare('UPDATE users SET password_hash = ? WHERE login = ?').run(bcrypt.hashSync(chosen, 10), login);
  if (!update.changes) throw new Error('Учётная запись не найдена. Новый пользователь не создавался.');
}

module.exports = { prepareUsers, resetPassword, DEMO_ADMIN_PASSWORD, DEMO_TEACHER_PASSWORD };
