'use strict';
// Все даты хранятся строками YYYY-MM-DD, время — строками HH:MM.
const MS = 86400000;
const parse = (s) => new Date(s + 'T00:00:00Z');
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => fmt(new Date(parse(s).getTime() + n * MS));
const weekday = (s) => parse(s).getUTCDay(); // 0 = воскресенье
const isoWeekday = (s) => { const w = weekday(s); return w === 0 ? 7 : w; }; // 1..7
const mondayOf = (s) => addDays(s, 1 - isoWeekday(s));
const diffDays = (a, b) => Math.round((parse(a) - parse(b)) / MS);
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const lessonMinutes = (hours) => hours * 45; // академический час = 45 минут
const endOfMonth = (s) => {
  const d = parse(s);
  return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
};
const isDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const parsed = parse(s);
  return Number.isFinite(parsed.getTime()) && fmt(parsed) === s;
};
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const fmtRu = (s) => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };

module.exports = {
  parse, fmt, addDays, weekday, isoWeekday, mondayOf, diffDays, todayISO,
  toMin, fromMin, lessonMinutes, endOfMonth, isDate, isTime, fmtRu,
};
