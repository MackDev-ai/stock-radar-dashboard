"use strict";

const { firstEligibleOpen, isNyseTradingDate, previousNyseTradingDate, shiftDateKey } = require("./market-calendar");

const WINDOWS = [5, 20, 60];
const RULES = Object.freeze({ gapPct: 3, costBps: 10, trendSessions: 50, reviewPairs: 30, reviewDays: 15 });
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const round = n => Number.isFinite(n) ? +n.toFixed(5) : null;
const positive = n => Number.isFinite(n) && n > 0;
const open = bar => bar?.adjustedOpen ?? bar?.open;

function nextSession(date) {
  for (let n = 1; n <= 14; n++) {
    const day = shiftDateKey(date, n);
    if (isNyseTradingDate(day)) return day;
  }
  throw new Error("Cannot determine next NYSE session");
}

function beforeOpen(at, date) {
  return Boolean(firstEligibleOpen([{ date }], { createdAt: at, signalDate: previousNyseTradingDate(date) }, date));
}

function initialTrial(startedAt) {
  return { version: 1, startedAt, scannedAt: null, session: null, rules: { ...RULES }, entries: [] };
}

function marketAtSignal(spy, date) {
  const closes = [];
  for (let i = 0; i < RULES.trendSessions; i++) {
    const close = spy.get(date)?.close;
    if (!positive(close)) return null;
    closes.push(close);
    date = previousNyseTradingDate(date);
  }
  return { close: closes[0], average: round(mean(closes)), cap: closes[0] < mean(closes) ? 0.5 : 1 };
}

function fresh(row, session) {
  return row && !row.staleData && row.priceProvider !== "unresolved" &&
    row.metrics?.date === session && positive(row.metrics.price);
}

// A confirmation is a saved decision from a completed scan. Never infer one
// from today's verdict or from the absence of a subsequent reversal.
function recordIntent(entry, event, row, session, at) {
  if (entry.blocked) return;
  if (session === entry.signalDate && beforeOpen(at, entry.day)) {
    if (event?.status !== "OPEN") entry.blocked = "WITHDRAWN";
    else if (!fresh(row, session) || row.concreteVerdict?.action !== "INWESTUJ") entry.blocked = "STALE";
  }
  if (session !== entry.day || !beforeOpen(at, entry.nextDay)) return;
  if (event?.status !== "OPEN") entry.second = { status: "WITHDRAWN", at };
  else if (!fresh(row, session) || row.concreteVerdict?.action !== "INWESTUJ") entry.second = { status: "STALE", at };
  else entry.second = { status: "CONFIRMED", at, reference: row.metrics.price };
}

function checkGap(bar, reference, limit) {
  if (!positive(bar?.open) || !positive(reference)) return null;
  const gap = 100 * (bar.open - reference) / reference;
  return { gap: round(gap), rejected: Math.abs(gap) > limit + 1e-9 };
}

function evaluate(entry, bars, spy, session, rules) {
  if (entry.blocked || session < entry.day) return;
  entry.missing = null;
  // Freeze execution decisions once. Later price adjustments affect both arms
  // symmetrically at valuation, never the gap test on an order already filled.
  if (!entry.first) {
    const first = checkGap(bars.get(entry.day), entry.reference, rules.gapPct);
    if (!first) { entry.missing = entry.day; return; }
    entry.first = first;
    if (first.rejected) { entry.blocked = "GAP"; return; }
  }
  if (session < entry.nextDay) return;
  const second = entry.second;
  if (second.status === "WAIT") second.status = "NO_SCAN";
  if (second.status === "CONFIRMED") {
    const fill = checkGap(bars.get(entry.nextDay), second.reference, rules.gapPct);
    if (!fill) { entry.missing = entry.nextDay; return; }
    second.gap = fill.gap;
    second.status = fill.rejected ? "GAP" : "FILLED";
  }
  const hasSecond = second.status === "FILLED";
  const cap = entry.market.cap;
  const weight = cap * (hasSecond ? 1 : 0.5);
  const cost = rules.costBps / 100;
  const price0 = open(bars.get(entry.day));
  const price1 = open(bars.get(entry.nextDay));
  const spyOpen = open(spy.get(entry.day));
  if (!positive(price0) || !positive(spyOpen)) { entry.missing = entry.day; return; }
  if (hasSecond && !positive(price1)) { entry.missing = entry.nextDay; return; }
  const result = (last, secondExit) => {
    const one = (last / price0 - 1) * 100 - cost;
    const two = hasSecond ? (secondExit / price1 - 1) * 100 - cost : 0;
    return { base: round(one), trial: round(cap * (one + two) / 2), weight,
      split: round((one + two) / 2), marketOnly: round(one * cap) };
  };
  for (const n of WINDOWS) {
    if (entry.results[n] && (n !== 20 || entry.equalHold20)) continue;
    const end = entry.ends[n];
    if (end > session) continue;
    const close = bars.get(end)?.close;
    const spyClose = spy.get(end)?.close;
    if (!positive(close) || !positive(spyClose)) { entry.missing ||= end; continue; }
    entry.results[n] ||= { ...result(close, close), end, spy: round(100 * (spyClose / spyOpen - 1) - cost) };
    // Same 20 sessions per invested leg, common reporting cut-off at D+20.
    if (n === 20 && session >= entry.ends[21] && !entry.equalHold20) {
      const later = bars.get(entry.ends[21])?.close;
      if (hasSecond && !positive(later)) { entry.missing ||= entry.ends[21]; continue; }
      entry.equalHold20 = result(close, later);
    }
  }
}

function updateEntryTrial({ previous, events, rows, series, benchmark, session, generatedAt }) {
  const state = previous ? structuredClone(previous) : initialTrial(generatedAt);
  if (state.version !== 1 || JSON.stringify(state.rules) !== JSON.stringify(RULES) ||
      !Array.isArray(state.entries) || generatedAt < (state.scannedAt || state.startedAt) ||
      (state.session && session < state.session)) throw new Error("Invalid or regressing entry trial");
  const spy = new Map(benchmark.filter(x => x.date <= session).map(x => [x.date, x]));
  const byId = new Map(events.map(x => [x.id, x]));
  const byTicker = new Map(rows.map(x => [x.ticker, x]));
  const known = new Set(state.entries.map(x => x.id));
  for (const event of events) {
    if (event.action !== "INWESTUJ" || event.openedAt !== generatedAt || event.recoveredFromHistory ||
        known.has(event.id) || !/^[A-Z0-9-]+$/.test(event.ticker)) continue;
    known.add(event.id);
    const row = byTicker.get(event.ticker);
    const day = nextSession(session);
    const market = marketAtSignal(spy, session);
    const blocked = !fresh(row, session) || event.entryDate !== session ? "STALE" :
      !beforeOpen(generatedAt, day) ? "LATE" : !market ? "NO_TREND" : null;
    const ends = {};
    let cursor = day;
    for (let i = 1; i <= 60; i++) {
      if (WINDOWS.includes(i) || i === 21) ends[i] = cursor;
      cursor = nextSession(cursor);
    }
    state.entries.push({ id: event.id, ticker: event.ticker, openedAt: event.openedAt, signalDate: session,
      reference: row?.metrics?.price ?? null, day, nextDay: nextSession(day), market, blocked,
      first: null, second: { status: "WAIT" }, ends, results: {} });
  }
  for (const item of state.entries) {
    if (item.blocked || (item.results[60] && item.equalHold20 && item.results[5])) continue;
    recordIntent(item, byId.get(item.id), byTicker.get(item.ticker), session, generatedAt);
    const bars = new Map((series.get(item.ticker) || []).filter(b => b.date <= session).map(b => [b.date, b]));
    evaluate(item, bars, spy, session, state.rules);
  }
  state.scannedAt = generatedAt;
  state.session = session;
  return state;
}

function summarizeEntryTrial(state) {
  const { entries, rules } = state;
  function compare(getResult) {
    const sample = entries.filter(e => getResult(e));
    const pairs = sample.map(getResult);
    const avg = key => mean(pairs.map(r => r[key]));
    const count = pairs.length;
    const days = new Set(sample.map(e => e.day)).size;
    const base = avg("base");
    const trial = avg("trial");
    const control = count ? base * avg("weight") : null;
    const winRate = key => count ? round(100 * pairs.filter(p => p[key] > 0 && p[key] > p.spy).length / count) : null;
    return {
      count, days, tickers: new Set(sample.map(e => e.ticker)).size,
      base: round(base), trial: round(trial), delta: count ? round(trial - base) : null,
      allocation: count ? round(avg("weight") * 100) : null, control: round(control),
      vsControl: count ? round(trial - control) : null,
      split: round(avg("split")), marketOnly: round(avg("marketOnly")),
      wins: pairs.filter(p => p.trial > p.base).length,
      baseLosses: pairs.filter(p => p.base < 0).length,
      trialLosses: pairs.filter(p => p.trial < 0).length,
      ...(pairs[0]?.spy != null ? { spy: round(avg("spy")), baseHit: winRate("base"), trialHit: winRate("trial") } : {})
    };
  }
  const windows = Object.fromEntries(WINDOWS.map(n => [n, compare(e => e.results[n])]));
  const focus = windows[20];
  const missing = entries.filter(e => e.missing).length;
  const eligible = entries.filter(e => !e.blocked);
  return {
    version: state.version, rules, startedAt: state.startedAt, scannedAt: state.scannedAt, session: state.session,
    total: entries.length, blocked: entries.length - eligible.length, missing,
    opened: eligible.filter(e => e.first).length,
    confirmed: eligible.filter(e => e.second.status === "FILLED").length,
    gaps: entries.filter(e => e.blocked === "GAP" || e.second.status === "GAP").length,
    noScan: eligible.filter(e => e.second.status === "NO_SCAN").length,
    withdrawn: eligible.filter(e => e.second.status === "WITHDRAWN").length,
    weak: eligible.filter(e => e.first && e.market.cap < 1).length,
    status: missing ? "DATA_GAP" : focus.count >= rules.reviewPairs && focus.days >= rules.reviewDays ? "REVIEW" : "COLLECTING",
    windows, equalHold20: compare(e => e.equalHold20),
    recent: entries.slice(-12).reverse().map(e => ({
      ticker: e.ticker, day: e.day, signal: e.signalDate, marketCap: e.market?.cap ?? null,
      stage: e.blocked || (e.missing ? "MISSING" : !e.first ? "PENDING" : e.second.status),
      invested: e.first && !e.blocked ? e.market.cap * (e.second.status === "FILLED" ? 100 : 50) : null,
      result: e.results[20] || null
    }))
  };
}

function trialReport(s) {
  if (!s) return [];
  const fmt = n => Number.isFinite(n) ? n.toFixed(2).replace(".", ",") : "—";
  const line = (name, p) => "| " + [name, p.count, p.days, fmt(p.base), fmt(p.trial), fmt(p.delta),
    fmt(p.control), fmt(p.vsControl), fmt(p.spy), fmt(p.allocation)].join(" | ") + " |";
  return [
    "## Test wejść USA · INWESTUJ", "",
    "Start " + s.startedAt.slice(0, 10) + ". Nowe sygnały " + s.total + ", otwarte " + s.opened +
      ", obie części " + s.confirmed + ", wykluczone " + s.blocked + ", braki cen " + s.missing + ".",
    s.total ? "Pierwszy przegląd po " + s.rules.reviewPairs + " parach z " + s.rules.reviewDays +
      " różnych dni dla 20 sesji. Bez automatycznej zmiany modelu." : "Czekamy na pierwszy nowy sygnał. Brak wyniku oznaczono kreską.",
    "", "| Okno | Pary | Dni wejścia | Obecny % | Nowy % | Zmiana p.p. | Kontrola % | Do kontroli p.p. | SPY % | Wykorzystano % |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...WINDOWS.map(n => line(n + " sesji", s.windows[n])), line("20 na część", s.equalHold20), "",
    "Obecny wariant kupuje całość na otwarciu. Nowy kupuje połowę, resztę po świeżym INWESTUJ na następnym otwarciu. Poniżej średniej SPY z 50 sesji limit spada o połowę. Luka powyżej " +
      s.rules.gapPct + "% w dowolnym kierunku blokuje zakup. Koszt w obie strony " + s.rules.costBps + " pb od zainwestowanej kwoty.",
    "Każdy sygnał ma tę samą wagę. Kontrola od razu inwestuje średni udział wykorzystany przez nowy wariant. Ten sam dzień sprzedaży dla obu modeli, dodatkowo osobne 20 sesji na część. Bez stopów i limitów portfela. [Szczegóły w dashboardzie](./#entryView).", ""
  ];
}

module.exports = { RULES, initialTrial, updateEntryTrial, summarizeEntryTrial, trialReport };
