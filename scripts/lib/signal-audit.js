"use strict";

const { firstEligibleOpen } = require("./market-calendar");

// Measure a fixed horizon from the first tradable open, using the same sessions for SPY.
function auditSignals(events, seriesByTicker, benchmark, session) {
  const entries = events.filter(e => e.action === "INWESTUJ" && /^[A-Z0-9-]+$/.test(e.ticker));
  const results = [];
  let late = 0;
  let unmatched = 0;
  const benchmarkIndex = new Map(benchmark.map((bar, index) => [bar.date, index]));
  for (const event of entries) {
    if (!benchmark.length || event.entryDate < benchmark[0].date) { unmatched++; continue; }
    const order = { createdAt: event.openedAt, signalDate: event.entryDate };
    const start = firstEligibleOpen(benchmark, order, session);
    if (!start) continue;
    const i = benchmarkIndex.get(start.date);
    if (i > 0 && benchmark[i - 1].date > order.signalDate) late++;
    const prices = seriesByTicker.get(event.ticker) || [];
    const stock = new Map(prices.map(b => [b.date, b]));
    const opening = stock.get(start.date)?.adjustedOpen ?? stock.get(start.date)?.open;
    const benchmarkOpen = start.adjustedOpen ?? start.open;
    if (!(opening > 0 && benchmarkOpen > 0)) { unmatched++; continue; }
    for (const window of [5, 20, 60]) {
      const end = benchmark[i + window - 1];
      if (!end || end.date > session) continue;
      const closing = stock.get(end.date)?.close;
      if (!(closing > 0 && end.close > 0)) continue;
      const gain = (closing / opening - 1) * 100;
      const excess = gain - (end.close / benchmarkOpen - 1) * 100;
      results.push({ window, ticker: event.ticker, day: start.date, gain, excess });
    }
  }
  const windows = [5, 20, 60].map(window => {
    const sample = results.filter(r => r.window === window);
    const mean = f => sample.length ? Number((sample.reduce((s, r) => s + f(r), 0) / sample.length).toFixed(3)) : null;
    return { window, count: sample.length, tickers: new Set(sample.map(r => r.ticker)).size,
      entryDays: new Set(sample.map(r => r.day)).size, avgReturn: mean(r => r.gain),
      avgExcess: mean(r => r.excess), hitRate: mean(r => r.gain > 0 && r.excess > 0 ? 100 : 0) };
  });
  return { session, method: "US signals, first eligible open to close of session N, same SPY dates, gross",
    signals: entries.length, late, unmatched, windows };
}

module.exports = { auditSignals };
