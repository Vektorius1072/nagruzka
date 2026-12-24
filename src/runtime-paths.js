'use strict';
const fs = require('fs');
const path = require('path');

const defaultDirectory = path.resolve(__dirname, '..', 'data');
const productionFile = () => path.resolve(process.env.DB_FILE || path.join(defaultDirectory, 'nagruzka.db'));

function databaseFile({ demo = false } = {}) {
  if (!demo) return productionFile();
  if (process.env.DB_FILE) throw new Error('В деморежиме DB_FILE не используется. Очистите переменную: демобаза хранится отдельно.');
  const demoFile = path.join(defaultDirectory, 'nagruzka-demo.db');
  const demoEntry = fs.lstatSync(demoFile, { throwIfNoEntry: false });
  if (demoEntry?.isSymbolicLink() || (demoEntry && (!demoEntry.isFile() || demoEntry.nlink !== 1))) {
    throw new Error('Демобаза должна быть отдельным обычным файлом, не ссылкой.');
  }
  return demoFile;
}

module.exports = { databaseFile };
