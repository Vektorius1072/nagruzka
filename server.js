'use strict';
const path = require('path');
const bcrypt = require('bcryptjs');
const { openDb } = require('./src/db');
const { createApp } = require('./src/app');

const file = process.env.DB_FILE || path.join(__dirname, 'data', 'nagruzka.db');
const db = openDb(file);

// При первом запуске создаётся учётная запись администратора.
if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
  const pass = process.env.ADMIN_PASSWORD || 'admin123';
  db.prepare("INSERT INTO users(login, password_hash, role) VALUES ('admin', ?, 'admin')").run(bcrypt.hashSync(pass, 10));
  console.log('Создана учётная запись администратора: admin /', process.env.ADMIN_PASSWORD ? '(пароль из ADMIN_PASSWORD)' : 'admin123 (смените пароль!)');
}

const port = Number(process.env.PORT) || 3000;
createApp(db).listen(port, () => console.log(`ИАС «Нагрузка» запущена: http://localhost:${port}`));
