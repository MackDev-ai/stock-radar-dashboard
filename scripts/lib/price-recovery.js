"use strict";

const { previousNyseTradingDate, shiftDateKey, isNyseTradingDate } = require("./market-calendar");

function validBar(row) {
  return [row.open, row.close, row.high, row.low].every(n => Number.isFinite(n) && n > 0) &&
    row.low <= Math.min(row.open, row.close) && row.high >= Math.max(row.open, row.close);
}

function fallbackSeries(symbol, expected, base, data) {
  if (!Array.isArray(data)) return null;
  const previous = previousNyseTradingDate(expected);
  const last = base.at(-1);
  const rows = data.filter(x => x?.symbol === symbol && x.date <= expected && isNyseTradingDate(x.date))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (rows.at(-1)?.date !== expected || rows.at(-2)?.date !== previous) return null;
  if (last?.date === previous && base.length >= 61) {
    // A single missing session may be appended only on a matching price basis.
    const overlap = rows.at(-2);
    const latest = rows.at(-1);
    if (!validBar(latest) || !validBar(overlap) || Math.abs(overlap.close / last.close - 1) > 0.005) return null;
    return [...base, { date: expected, open: latest.open, high: latest.high, low: latest.low,
      close: latest.close, volume: latest.volume ?? null }];
  }
  // With a larger gap use a complete dividend-adjusted history, never splice raw series.
  const adjusted = rows.map(x => ({
    date: x.date, open: x.adjOpen, high: x.adjHigh, low: x.adjLow, close: x.adjClose, volume: x.volume
  }));
  if (adjusted.length < 200 || !adjusted.every(validBar) || new Set(adjusted.map(b => b.date)).size !== adjusted.length) return null;
  return adjusted;
}

async function recoverPriceSeries(symbol, expected, { yahoo, fmp, wait }) {
  let best = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await wait(600);
    try {
      const prices = (await yahoo(symbol, attempt)).filter(x => x.date <= expected && Number.isFinite(x.close) && x.close > 0);
      if (prices.length && (!best.length || prices.at(-1).date > best.at(-1).date ||
          (prices.at(-1).date === best.at(-1).date && prices.length > best.length))) best = prices;
      if (best.at(-1)?.date === expected && best.length >= 2) {
        return { prices: best, provider: attempt ? "yahoo-retry" : "yahoo" };
      }
    } catch { /* Continue with the next source. */ }
  }
  if (fmp && /^[A-Z0-9-]+$/.test(symbol)) {
    const previous = previousNyseTradingDate(expected);
    const append = best.at(-1)?.date === previous && best.length >= 61;
    try {
      const data = await fmp("/stable/historical-price-eod/" + (append ? "full" : "dividend-adjusted"),
        { symbol, from: append ? previous : shiftDateKey(expected, -370), to: expected });
      const prices = fallbackSeries(symbol, expected, best, data);
      if (prices) return { prices, provider: append ? "yahoo+fmp" : "fmp-adjusted" };
    } catch { /* Retain the last observation for diagnostics only. */ }
  }
  return { prices: best, provider: "unresolved" };
}

function priceHealth(rows, expected, benchmarkDate, ledger) {
  const valid = new Set(rows.filter(r => !r.staleData && r.metrics?.date === expected &&
    r.priceProvider !== "unresolved" && Number.isFinite(r.metrics.price) && r.metrics.price > 0).map(r => r.ticker));
  const required = new Set();
  for (const portfolio of [ledger?.paperPortfolio, ledger?.shadowModel?.paperPortfolio]) {
    for (const item of [...(portfolio?.positions || []), ...(portfolio?.pendingOrders || [])]) required.add(item.ticker);
  }
  const missing = [...required].filter(ticker => !valid.has(ticker));
  if (benchmarkDate !== expected) missing.push("SPY");
  return { expected, fresh: valid.size, total: rows.length, benchmarkDate, missing,
    unresolved: rows.filter(r => !valid.has(r.ticker)).map(r => r.ticker),
    ready: rows.length > 0 && valid.size >= Math.ceil(rows.length * 0.95) && missing.length === 0 };
}

module.exports = { recoverPriceSeries, priceHealth };
