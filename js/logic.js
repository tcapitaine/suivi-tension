// Calculs et formats d'export. Aucune dépendance à la page : testable seul.

export const PERIODS = { matin: 'Matin', soir: 'Soir' };
export const MAX_PER_SESSION = 3;
export const LIMITS = { sys: [50, 260], dia: [30, 180], pulse: [30, 220] };

const pad = (n) => String(n).padStart(2, '0');
export const toDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const frDate = (iso) => iso.split('-').reverse().join('/');
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return toDate(new Date(y, m - 1, d + n));
}

/** Renvoie un message d'erreur, ou null si le relevé est valide. */
export function validate(r) {
  if (!r || typeof r !== 'object') return 'Relevé illisible.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || addDays(r.date, 0) !== r.date) return 'Date invalide.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return 'Heure invalide.';
  if (!Object.hasOwn(PERIODS, r.period)) return 'Choisissez matin ou soir.';
  const names = { sys: 'Systolique', dia: 'Diastolique', pulse: 'Pouls' };
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const v = r[key];
    if (key === 'pulse' && v === null) continue;
    if (!Number.isInteger(v) || v < min || v > max) return `${names[key]} : entre ${min} et ${max}.`;
  }
  if (r.dia >= r.sys) return 'La diastolique doit être inférieure à la systolique.';
  return null;
}

export const sortReadings = (list) =>
  [...list].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

export function average(list) {
  if (!list.length) return null;
  const mean = (values) =>
    values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null;
  return {
    sys: mean(list.map((r) => r.sys)),
    dia: mean(list.map((r) => r.dia)),
    pulse: mean(list.filter((r) => r.pulse !== null).map((r) => r.pulse)),
    n: list.length,
  };
}

export const session = (list, date, period) =>
  list.filter((r) => r.date === date && r.period === period);

/** Une ligne par jour, du plus ancien au plus récent. */
export function byDay(list) {
  const days = new Map();
  for (const r of sortReadings(list)) {
    if (!days.has(r.date)) days.set(r.date, []);
    days.get(r.date).push(r);
  }
  return [...days].map(([date, readings]) => ({
    date,
    readings,
    all: average(readings),
    matin: average(readings.filter((r) => r.period === 'matin')),
    soir: average(readings.filter((r) => r.period === 'soir')),
  }));
}

/** Les `days` derniers jours, aujourd'hui compris. */
export function lastDays(list, days, today) {
  const from = addDays(today, 1 - days);
  return list.filter((r) => r.date >= from && r.date <= today);
}

/** Règle des 3 : 3 jours consécutifs se terminant au dernier jour mesuré. */
export function ruleOfThree(list, today) {
  const past = list.filter((r) => r.date <= today);
  if (!past.length) return null;
  const end = sortReadings(past).at(-1).date;
  const from = addDays(end, -2);
  const kept = [];
  for (const date of [from, addDays(from, 1), end]) {
    for (const period of Object.keys(PERIODS)) {
      kept.push(...session(past, date, period).slice(0, MAX_PER_SESSION));
    }
  }
  return { from, to: end, count: kept.length, expected: 18, average: average(kept) };
}

export function level(avg, thresholds) {
  if (avg.sys >= 180 || avg.dia >= 110) return 'urgent';
  if (avg.sys >= thresholds.sys || avg.dia >= thresholds.dia) return 'high';
  return 'ok';
}

export function toCsv(list) {
  const rows = [['Date', 'Heure', 'Moment', 'Systolique', 'Diastolique', 'Pouls']];
  for (const r of sortReadings(list)) {
    rows.push([frDate(r.date), r.time, PERIODS[r.period], r.sys, r.dia, r.pulse ?? '']);
  }
  // Point-virgule et BOM : ouverture directe dans Excel en français.
  return '﻿' + rows.map((row) => row.join(';')).join('\r\n') + '\r\n';
}

/** Événement quotidien à heure locale, avec alarme. `times` : { matin:'08:00', soir:'20:00' } */
export function toIcs(times, today, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Suivi tension//FR', 'CALSCALE:GREGORIAN'];
  for (const [period, time] of Object.entries(times)) {
    const title = reminderTitle(period);
    lines.push(
      'BEGIN:VEVENT',
      `UID:tension-${period}-${now.getTime()}@suivi-tension`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${calendarStamp(today, time)}`,
      'DURATION:PT10M',
      'RRULE:FREQ=DAILY',
      `SUMMARY:${title}`,
      'DESCRIPTION:3 mesures à 1 minute d\'intervalle.',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${title}`,
      'TRIGGER:PT0M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export const reminderTitle = (period) => `Tension : mesures du ${PERIODS[period].toLowerCase()}`;
const calendarStamp = (date, time) => `${date.replaceAll('-', '')}T${time.replace(':', '')}00`;

export function googleCalendarUrl(period, time, today, timeZone) {
  const [h, m] = time.split(':').map(Number);
  const [y, mo, d] = today.split('-').map(Number);
  const end = new Date(y, mo - 1, d, h, m + 10);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: reminderTitle(period),
    details: '3 mesures à 1 minute d\'intervalle.',
    dates: `${calendarStamp(today, time)}/${calendarStamp(toDate(end), toTime(end))}`,
    recur: 'RRULE:FREQ=DAILY',
    ctz: timeZone,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}
