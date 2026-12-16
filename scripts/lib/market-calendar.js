"use strict";

function dateKeyFromUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function shiftDateKey(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return dateKeyFromUtcDate(date);
}

function weekdayForDateKey(dateKey) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  return Number.isFinite(date.getTime()) ? date.getUTCDay() : null;
}

function nthWeekdayDateKey(year, month, weekday, occurrence) {
  const first = new Date(Date.UTC(year, month, 1, 12));
  const day = 1 + ((weekday - first.getUTCDay() + 7) % 7) + (occurrence - 1) * 7;
  return dateKeyFromUtcDate(new Date(Date.UTC(year, month, day, 12)));
}

function lastWeekdayDateKey(year, month, weekday) {
  const last = new Date(Date.UTC(year, month + 1, 0, 12));
  const day = last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
  return dateKeyFromUtcDate(new Date(Date.UTC(year, month, day, 12)));
}

function observedFixedHolidayDateKey(year, month, day) {
  const date = new Date(Date.UTC(year, month, day, 12));
  if (date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (date.getUTCDay() === 0) date.setUTCDate(date.getUTCDate() + 1);
  return dateKeyFromUtcDate(date);
}

function easterSundayDateKey(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateKeyFromUtcDate(new Date(Date.UTC(year, month, day, 12)));
}

function nyseHolidayDateKeys(year) {
  return new Set([
    weekdayForDateKey(`${year}-01-01`) === 6 ? null : observedFixedHolidayDateKey(year, 0, 1),
    nthWeekdayDateKey(year, 0, 1, 3),
    nthWeekdayDateKey(year, 1, 1, 3),
    shiftDateKey(easterSundayDateKey(year), -2),
    lastWeekdayDateKey(year, 4, 1),
    observedFixedHolidayDateKey(year, 5, 19),
    observedFixedHolidayDateKey(year, 6, 4),
    nthWeekdayDateKey(year, 8, 1, 1),
    nthWeekdayDateKey(year, 10, 4, 4),
    observedFixedHolidayDateKey(year, 11, 25)
  ]);
}

function isNyseTradingDate(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ""))) return false;
  const weekday = weekdayForDateKey(dateKey);
  if (weekday === 0 || weekday === 6 || weekday === null) return false;
  const year = Number(dateKey.slice(0, 4));
  return ![year - 1, year, year + 1].some((candidateYear) => nyseHolidayDateKeys(candidateYear).has(dateKey));
}

function previousNyseTradingDate(dateKey) {
  let candidate = shiftDateKey(dateKey, -1);
  for (let attempts = 0; candidate && attempts < 14; attempts += 1) {
    if (isNyseTradingDate(candidate)) return candidate;
    candidate = shiftDateKey(candidate, -1);
  }
  return null;
}

function latestCompletedNyseSession(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(nyClock.formatToParts(date).map((part) => [part.type, part.value]));
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const earlyClose = dateKey.endsWith("-12-24") || dateKey.endsWith("-07-03") ||
    dateKey === shiftDateKey(nthWeekdayDateKey(Number(parts.year), 10, 4, 4), 1);
  if (isNyseTradingDate(dateKey) && minutes >= (earlyClose ? 13 : 16) * 60 + 15) return dateKey;
  return previousNyseTradingDate(dateKey);
}

function tradingSessionLag(priceDate, expectedDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(priceDate || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(expectedDate || ""))) return null;
  if (priceDate === expectedDate) return 0;
  if (priceDate > expectedDate) return -1;
  let lag = 0;
  let candidate = shiftDateKey(priceDate, 1);
  for (let attempts = 0; candidate && candidate <= expectedDate && attempts < 370; attempts += 1) {
    if (isNyseTradingDate(candidate)) lag += 1;
    candidate = shiftDateKey(candidate, 1);
  }
  return candidate <= expectedDate ? null : lag;
}

const nyClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

function firstEligibleOpen(series, order, asOf) {
  const created = new Date(order.createdAt);
  if (!order.createdAt || !Number.isFinite(created.getTime()) || !order.signalDate) return null;
  const local = Object.fromEntries(nyClock.formatToParts(created).map(({ type, value }) => [type, value]));
  const day = [local.year, local.month, local.day].join("-");
  const beforeOpen = Number(local.hour) * 60 + Number(local.minute) < 570;
  return series.find(bar => bar.date > order.signalDate && bar.date <= asOf &&
    (bar.date > day || (bar.date === day && beforeOpen)) && isNyseTradingDate(bar.date)) || null;
}

module.exports = { firstEligibleOpen, isNyseTradingDate, latestCompletedNyseSession, tradingSessionLag, previousNyseTradingDate, shiftDateKey };
