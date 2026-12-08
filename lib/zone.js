'use strict';

const { say, lang } = require('./say');

const ZONES = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
const ok = (tz) => ZONES.includes(tz);

function offset(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

function toUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m || !ok(tz)) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ms = wall - offset(wall, tz);
  ms = wall - offset(ms, tz);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function toLocal(iso, tz) {
  const ms = Date.parse(iso || '');
  if (Number.isNaN(ms) || !ok(tz)) return '';
  return new Date(ms + offset(ms, tz)).toISOString().slice(0, 16);
}

const CLOCKS = ['24', '12'];

function timeText(iso, tz = 'UTC', clock = '24') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || !ok(tz)) return '';
  return d.toLocaleTimeString('en-GB', { hour: clock === '12' ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: clock === '12' ? 'h12' : 'h23', timeZone: tz }).replace(/\s*([ap])m$/i, (_, x) => ` ${x.toUpperCase()}M`);
}

function dateText(iso, tz = 'UTC') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || !ok(tz)) return '';
  if (lang() !== 'en') return new Intl.DateTimeFormat(lang(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).format(d);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`;
}

function dayText(iso, tz = 'UTC', clock = '24') {
  const date = dateText(iso, tz);
  return date && say('{date} at {time}', { date, time: timeText(iso, tz, clock) });
}

function fileStamp(iso, tz = 'UTC', seconds = false) {
  const ms = Date.parse(iso || '');
  if (Number.isNaN(ms)) return '';
  const wall = new Date(ms + (ok(tz) ? offset(ms, tz) : 0)).toISOString();
  return `${wall.slice(0, 10)}_${wall.slice(11, seconds ? 19 : 16).replace(/:/g, '-')}`;
}

module.exports = { ZONES, CLOCKS, ok, toUtc, toLocal, timeText, dateText, dayText, fileStamp };
