const assert = require("node:assert/strict");
const {
  buildSnapshotQuality,
  buildCanonicalDataQuality,
  buildCanonicalEntrySetup,
  buildConcreteVerdict,
  buildPackageExecutionPlan,
  completedDailyPrices,
  firstNumber,
  latestCompletedNyseSession,
  tradingSessionLag
} = require("./update-monitoring");

assert.equal(firstNumber(null, "", undefined), null, "empty API values must not become zero");
assert.equal(firstNumber(null, "1.5"), 1.5, "first valid numeric API value should be used");

function fixture(overrides = {}) {
  const today = latestCompletedNyseSession(new Date());
  const row = {
    ticker: "TEST",
    name: "Test Company",
    metrics: {
      date: today,
      price: 100,
      high52w: 110,
      drawdown52w: -9.1,
      return5d: 2,
      return20d: 5,
      return60d: 8,
      volatility60dAnnualized: 30,
      volume: 200000
    },
    fundamentals: {
      averageVolume: 100000,
      revenueGrowthYoY: 0.1,
      operatingMarginTTM: 0.2,
      freeCashFlowTTM: 1000000,
      netDebtToEbitdaTTM: 1,
      peTTM: 20
    },
    researchScore: { total: 90, positives: ["rentowny biznes"] },
    investmentVerdict: { blockers: [], reasons: ["dodatni cash flow"] },
    decisionEngine: { category: "ROZWAZ_WEJSCIE", blockers: [] },
    decisionBrief: { briefVerdict: "KANDYDAT", confidenceScore: 80, briefReason: "mocny kandydat" },
    signal: { action: "MONITOR", alerts: [] },
    sec: { filings: [] },
    catalystAssessment: null,
    postEarnings: null
  };
  for (const [key, value] of Object.entries(overrides)) {
    row[key] = value && typeof value === "object" && !Array.isArray(value)
      ? { ...(row[key] || {}), ...value }
      : value;
  }
  return row;
}

const ready = fixture();
assert.equal(buildCanonicalDataQuality(ready).status, "COMPLETE");
assert.equal(buildCanonicalEntrySetup(ready).status, "MET");
const readyVerdict = buildConcreteVerdict(ready);
assert.equal(readyVerdict.action, "INWESTUJ");
assert.equal(readyVerdict.label, "WEJSCIE TERAZ");
assert.equal(readyVerdict.entrySetup.status, "MET");
const executionPlan = buildPackageExecutionPlan(ready, readyVerdict);
assert.equal(executionPlan.status, "READY_NEXT_SESSION");
assert.equal(executionPlan.referencePrice, 100);
assert.equal(executionPlan.maximumEntryPrice, 103);
assert(executionPlan.invalidationPrice < executionPlan.referencePrice);
assert.equal(executionPlan.maxPositionPct, 10);

const noOrderPlan = buildPackageExecutionPlan(ready, { action: "CZEKAJ" });
assert.equal(noOrderPlan.status, "NO_ORDER");
assert.equal(noOrderPlan.maximumEntryPrice, null);

const waiting = fixture({ metrics: { return5d: -2, return20d: -5, volume: 80000 } });
const waitingVerdict = buildConcreteVerdict(waiting);
assert.equal(waitingVerdict.action, "CZEKAJ");
assert.equal(waitingVerdict.label, "CZEKAJ");
assert.notEqual(waitingVerdict.entrySetup.status, "MET");

const missingData = fixture({ fundamentals: { freeCashFlowTTM: null } });
const missingVerdict = buildConcreteVerdict(missingData);
assert.equal(missingVerdict.action, "CZEKAJ");
assert.equal(missingVerdict.label, "BRAK WYSTARCZAJACYCH DANYCH");
assert.equal(missingVerdict.dataQuality.status, "INSUFFICIENT");
assert(missingVerdict.confidenceScore <= 49);

const rejected = fixture({
  investmentVerdict: { blockers: ["going concern"], reasons: [] },
  decisionEngine: { category: "ODRZUC_TERAZ", blockers: ["going concern"] },
  decisionBrief: { briefVerdict: "ODRZUC", confidenceScore: 90, briefReason: "going concern" }
});
const rejectedVerdict = buildConcreteVerdict(rejected);
assert.equal(rejectedVerdict.action, "ODRZUC");
assert.equal(rejectedVerdict.label, "ODRZUC");

const limited = fixture({
  fundamentals: {
    freeCashFlowTTM: null,
    cashFlowFallback: { freeCashFlow: 1000000, basis: "FY" }
  }
});
const limitedVerdict = buildConcreteVerdict(limited);
assert.equal(limitedVerdict.dataQuality.status, "LIMITED");
assert(limitedVerdict.confidenceScore <= 74);

const inconsistent = fixture({
  fundamentals: {
    operatingMarginTTM: -0.2,
    freeCashFlowTTM: null,
    cashFlowFallback: { freeCashFlow: 1000000, basis: "FY" }
  }
});
const inconsistentVerdict = buildConcreteVerdict(inconsistent);
assert.equal(inconsistentVerdict.entrySetup.status, "MET");
assert.equal(inconsistentVerdict.decisionGate.readyForDecision, false);
assert.equal(inconsistentVerdict.action, "CZEKAJ");
assert.notEqual(inconsistentVerdict.label, "WEJSCIE TERAZ");

const staleGeneratedAt = "2026-09-22T00:59:36Z";
assert.equal(latestCompletedNyseSession(staleGeneratedAt), "2026-09-21");
assert.equal(latestCompletedNyseSession("2026-09-07T22:00:00Z"), "2026-09-04", "Labor Day must not be treated as a session");
assert.equal(tradingSessionLag("2026-09-18", "2026-09-21"), 1);
assert.deepEqual(
  completedDailyPrices(
    [
      { date: "2026-09-21", close: 100 },
      { date: "2026-09-22", close: 105 }
    ],
    "2026-09-22T17:34:00Z"
  ).map((row) => row.date),
  ["2026-09-21"],
  "an unfinished current NYSE session must not enter daily indicators"
);
const staleQuality = buildSnapshotQuality(
  [{ ticker: "TEST", metrics: { date: "2026-09-18", price: 100 } }],
  1,
  staleGeneratedAt
);
assert.equal(staleQuality.status, "FAIL");
assert.equal(latestCompletedNyseSession("2026-12-24T18:16:00Z"), "2026-12-24");
assert.equal(latestCompletedNyseSession("2026-12-25T22:16:00Z"), "2026-12-24");
assert.equal(latestCompletedNyseSession("2027-12-31T22:16:00Z"), "2027-12-31");
assert.equal(staleQuality.staleRows, 1);
assert.equal(staleQuality.maxPriceSessionLag, 1);
assert.equal(staleQuality.expectedPriceDate, "2026-09-21");
const severelyStaleQuality = buildSnapshotQuality(
  [{ ticker: "TEST", metrics: { date: "2026-09-17", price: 100 } }],
  1,
  staleGeneratedAt
);
assert.equal(severelyStaleQuality.status, "FAIL");

console.log("Canonical decision check OK: trigger, shared quality gate, price freshness and reject gates verified");
