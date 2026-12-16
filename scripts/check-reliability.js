"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { sendMessage, deliverChunks } = require("./lib/telegram");
const { recoverPriceSeries, priceHealth } = require("./lib/price-recovery");
const { auditSignals } = require("./lib/signal-audit");
const { checkHealth, makeHealth } = require("./lib/health");
const { latestCompletedNyseSession, shiftDateKey, isNyseTradingDate } = require("./lib/market-calendar");

async function check() {
  const { nextState } = await import("../watchdog/incident.mjs");
  const failure = { ok: false, problems: ["DASHBOARD"] };
  const first = nextState(null, failure, 1);
  assert.equal(first.message, null);
  const alarm = nextState(first.saved, failure, 2);
  assert.match(alarm.message, /Alarm/);
  const continued = nextState(alarm.saved, failure, 3);
  assert.equal(continued.message, null);
  const restored = nextState(continued.saved, { ok: true, session: "2026-12-15", fresh: 224, total: 225 }, 4);
  assert.match(restored.message, /224\/225/);
  assert.equal(nextState(restored.saved, { ok: true }, 5).message, null);
  const date = "2026-12-15";
  const bar = day => ({ symbol: "ABC", date: day, open: 100, close: 101, high: 102, low: 99 });
  const base = Array.from({ length: 120 }, (_, i) => shiftDateKey(date, i - 120)).filter(isNyseTradingDate).map(bar);
  const fresh = [...base, bar(date)];
  const audit = auditSignals([{ ticker: "ABC", action: "INWESTUJ", openedAt: "2026-12-09T15:00:00Z", entryDate: "2026-12-08" }],
    new Map([["ABC", fresh]]), fresh, date);
  assert.equal(audit.late, 1);
  assert.equal(audit.windows[0].count, 0, "only four tradable sessions available");
  const adjustedBars = fresh.map(b => ({ ...b, adjustedOpen: 101 }));
  const adjustedAudit = auditSignals([{ ticker: "ABC", action: "INWESTUJ", openedAt: "2026-12-09T12:00:00Z", entryDate: "2026-12-08" }],
    new Map([["ABC", adjustedBars]]), fresh, date);
  assert.equal(adjustedAudit.windows[0].avgReturn, 0);
  assert.equal(adjustedAudit.windows[0].avgExcess, -1);
  let retries = 0;
  let backup = 0;
  const wait = async () => {};
  const load = yahoo => recoverPriceSeries("ABC", date, {
    yahoo, wait, fmp: async () => { backup++; return [bar("2026-12-16"), bar(date), base.at(-1)]; }
  });
  assert.equal((await load(() => fresh)).provider, "yahoo");
  assert.equal((await load(() => retries++ ? fresh : base)).provider, "yahoo-retry");
  assert.equal(backup, 0);
  const result = await load(() => base);
  assert.equal(result.provider, "yahoo+fmp");
  assert.equal(result.prices.at(-1).date, date);
  assert.equal(backup, 1);
  for (const bad of [{ symbol: "ADR" }, { high: 92 }, { open: null }, { date: "2026-12-16" }]) {
    const recovered = await recoverPriceSeries("ABC", date, { wait, yahoo: () => base, fmp: () => [{ ...bar(date), ...bad }, base.at(-1)] });
    assert.equal(recovered.provider, "unresolved");
  }
  const mismatch = await recoverPriceSeries("ABC", date, { wait, yahoo: () => base,
    fmp: () => [bar(date), { ...base.at(-1), close: 100 }] });
  assert.equal(mismatch.provider, "unresolved");
  const unavailable = await recoverPriceSeries("SU.PA", date, { wait, yahoo: () => { throw Error("offline"); }, fmp: () => { backup++; } });
  assert.equal(backup, 1);
  assert.equal(unavailable.provider, "unresolved");
  const rows = Array.from({ length: 225 }, (_, i) => ({ ticker: "T" + i, metrics: { date, price: 100 } }));
  rows[0].staleData = true;
  const health = priceHealth(rows, date, date);
  assert.equal(health.fresh, 224);
  assert(health.ready);
  for (const key of ["positions", "pendingOrders"]) {
    const portfolio = { [key]: [{ ticker: "T0" }] };
    assert(!priceHealth(rows, date, date, { paperPortfolio: portfolio }).ready);
    assert(!priceHealth(rows, date, date, { shadowModel: { paperPortfolio: portfolio } }).ready);
  }
  assert(!priceHealth(rows, date, null).ready);
  assert(!priceHealth(rows.map(x => ({ ...x, staleData: true })), date, date).ready);
  const now = Date.parse("2026-12-16T08:30:00Z");
  const generatedAt = "2026-12-16T03:00:00Z";
  const status = makeHealth({ generatedAt, quality: { expectedPriceDate: date }, rows, priceHealth: health }, { generatedAt });
  assert(checkHealth(status, now).ok);
  assert(!checkHealth(null, now).ok);
  assert(!checkHealth({ ...status, fresh: 4 }, now).ok);
  assert(!checkHealth({ ...status, session: "2026-12-14" }, now).ok);
  assert(!checkHealth({ ...status, filingAt: null }, now).ok);
  assert.equal(latestCompletedNyseSession("2026-12-14T13:30:00Z"), "2026-12-11");
  const delays = [];
  const replies = [new Response(JSON.stringify({ parameters: { retry_after: 5 } }), { status: 429 }),
    new Response("timeout", { status: 504 }), null, new Response('{"ok":true}')];
  await sendMessage("test", "test", "test", {
    request: async () => { const r = replies.shift(); if (!r) throw Error("network"); return r; },
    wait: async ms => delays.push(ms)
  });
  assert.deepEqual(delays, [5000, 2000, 4000]);
  await assert.rejects(sendMessage("test", "test", "test", {
    request: async () => new Response("{}", { status: 400 }), wait
  }), /400, attempt 1/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-test-"));
  const file = path.join(dir, "receipts.json");
  try {
    const messages = ["Aktualizacja: 1\nA", "B"];
    await assert.rejects(deliverChunks(messages, async x => x !== "B", file, "SEC"));
    const sent = [];
    await deliverChunks(["Aktualizacja: 2\nA", "B"], async x => sent.push(x), file, "SEC");
    assert.deepEqual(sent, ["B"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("Price recovery, position coverage, monitor and Telegram checks OK");
}

check().catch(error => { console.error(error); process.exitCode = 1; });
