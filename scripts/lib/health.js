"use strict";

const { latestCompletedNyseSession } = require("./market-calendar");

function makeHealth(snapshot, filing) {
  const { priceHealth, quality, generatedAt } = snapshot;
  return {
    version: 1, generatedAt, session: quality.expectedPriceDate,
    ...(snapshot.entryTrial ? { entryTrial: {
      startedAt: snapshot.entryTrial.startedAt, scannedAt: snapshot.entryTrial.scannedAt,
      signals: snapshot.entryTrial.total, pairs20: snapshot.entryTrial.windows[20].count,
      status: snapshot.entryTrial.status
    } } : {}),
    total: snapshot.rows.length, fresh: priceHealth?.fresh ?? quality.rows - quality.staleRows,
    ready: priceHealth?.ready === true && quality.status !== "FAIL",
    benchmark: priceHealth?.benchmarkDate || null,
    delayed: priceHealth?.unresolved || [],
    filingAt: filing?.generatedAt || null,
    filingErrors: filing?.errors?.length ?? null
  };
}

function checkHealth(health, now = Date.now()) {
  // Allow the nightly scan to finish. A Friday close remains due over the weekend.
  const due = latestCompletedNyseSession(new Date(now - 9 * 3600000));
  const latest = latestCompletedNyseSession(new Date(now));
  const sessionValid = health?.session === due || health?.session === latest;
  const scanTime = Date.parse(health?.generatedAt);
  const pricesReady = Boolean(health?.version === 1 && health.ready === true && sessionValid &&
    health.benchmark === health.session && health.total >= 200 && health.fresh <= health.total &&
    health.fresh >= Math.ceil(health.total * 0.95) && scanTime <= now + 60000 &&
    latestCompletedNyseSession(scanTime) === health.session);
  const problems = [];
  if (!pricesReady) problems.push("PRICES");
  // Allow weekend pauses in SEC scans without masking a missing Monday update.
  const weekday = new Date(now).getUTCDay();
  const secLimit = (weekday === 0 || weekday === 6 || (weekday === 1 && new Date(now).getUTCHours() < 15)) ? 90 : 30;
  const filingAge = (now - Date.parse(health?.filingAt)) / 3600000;
  if (!(filingAge >= -0.02 && filingAge <= secLimit) || health?.filingErrors > health?.total * 0.25) problems.push("SEC");
  return { due, latest, pricesReady, problems, ok: problems.length === 0 };
}

module.exports = { makeHealth, checkHealth };
