'use strict';
const { databaseFile } = require('../src/runtime-paths');
const { snapshot, verifyFile } = require('../src/db-snapshot');

async function main() {
  const [action, source, destination, ...extra] = process.argv.slice(2);
  if (extra.length || !source || !['backup', 'verify', 'restore'].includes(action) || (action === 'restore') !== Boolean(destination)) {
    throw new Error('Использование: npm run db -- backup <новый-файл> | verify <копия> | restore <копия> <новая-база>');
  }
  process.umask(0o077);
  if (action === 'verify') {
    verifyFile(source);
    console.log('Целостность, схема и связи проверены.');
  } else if (action === 'backup') {
    await snapshot(databaseFile(), source);
    console.log('Резервная копия создана и проверена.');
  } else {
    await snapshot(source, destination);
    console.log('Проверенная база создана с новым именем. Рабочая база не заменена.');
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
