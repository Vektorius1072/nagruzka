'use strict';
const { openDb } = require('./src/db');
const { createApp } = require('./src/app');
const { prepareUsers } = require('./src/admin');
const { databaseFile } = require('./src/runtime-paths');

function main() {
  const demo = process.argv.includes('--demo');
  const checkOnly = process.argv.includes('--check-config');
  const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!loopback && Buffer.byteLength(process.env.SESSION_SECRET || '', 'utf8') < 32) {
    throw new Error('Для сетевого доступа задайте SESSION_SECRET длиной не менее 32 байт и настройте HTTPS перед публикацией.');
  }
  process.umask(0o077);
  const db = openDb(databaseFile({ demo }));
  try {
    const created = prepareUsers(db, { demo, initialize: !checkOnly, password: process.env.ADMIN_PASSWORD });
    if (checkOnly) { console.log('Настройки запуска проверены. Сервер не запущен.'); db.close(); return; }
    if (created) console.log('Создана учётная запись администратора: admin.');
    const port = Number(process.env.PORT) || 3000;
    createApp(db).listen(port, host, () => {
      const address = host.includes(':') ? '[' + host + ']' : host;
      console.log('ИАС «Нагрузка» запущена: http://' + address + ':' + port + (demo ? ' (деморежим)' : ''));
    });
  } catch (error) {
    db.close();
    throw error;
  }
}

try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
