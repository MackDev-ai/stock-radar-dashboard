"use strict";

const assert = require("node:assert/strict");
const { initialTrial, updateEntryTrial, summarizeEntryTrial, trialReport } = require("./lib/entry-trial");
const { isNyseTradingDate, shiftDateKey } = require("./lib/market-calendar");
const { buildVerdictLedger } = require("./lib/verdict-performance");

const dates = Array.from({ length: 240 }, (_, n) => shiftDateKey("2026-09-01", n)).filter(isNyseTradingDate);
const i = dates.indexOf("2026-12-24");
const day = offset => dates[i + offset];
const evening = offset => day(offset) + "T23:00:00.000Z";
const stock = dates.map((date, n) => ({
  date, open: 100, close: n === i + 21 ? 120 : n >= i + 5 ? 110 : 100
}));
const spy = dates.map(date => ({ date, open: 200, close: 200 }));
const start = initialTrial("2026-12-17T15:00:00.000Z");
const evt = { ticker: "T", id: "T-1", action: "INWESTUJ", openedAt: evening(0), entryDate: day(0), status: "OPEN" };
function inputs(previous, n, opts = {}) {
  const event = opts.closed ? { ...evt, status: "CLOSED" } : evt;
  const row = { ticker: "T", staleData: opts.stale || false,
    concreteVerdict: { action: opts.closed ? "CZEKAJ" : "INWESTUJ" },
    metrics: { date: day(n), price: stock[i + n].close } };
  return { previous, session: day(n), generatedAt: opts.time || evening(n),
    events: opts.events || [event], rows: [row], series: new Map([["T", opts.stock || stock]]),
    benchmark: opts.spy || spy };
}
const step = (...args) => updateEntryTrial(inputs(...args));
const entry = state => state.entries[0];
const quote = (n, changes) => stock.map((bar, k) => k === i + n ? { ...bar, ...changes } : bar);
const first = step(start, 0, { events: [evt, evt, { ...evt, id: "old", recoveredFromHistory: true },
  { ...evt, id: "f", ticker: "SU.PA" }, { ...evt, id: "history", openedAt: evening(-1) }] });
assert.equal(start.entries.length, 0);
assert.deepEqual(first, step(first, 0));
assert.equal(first.entries.length, 1);
assert.equal(entry(first).day, "2026-12-28");
assert.equal(entry(first).market.cap, 1);
assert.equal(entry(first).first, null);
assert.equal(summarizeEntryTrial(first).windows[20].delta, null);
assert.match(trialReport(summarizeEntryTrial(start)).join("\n"), /Czekamy/);
assert.equal(entry(step(first, 0, { closed: true, time: "2026-12-28T13:00:00.000Z" })).blocked, "WITHDRAWN");
assert.equal(entry(step(first, 1, { stock: quote(1, { open: 104 }) })).blocked, "GAP");
assert.equal(entry(step(first, 1, { stock: quote(1, { open: 97 }) })).blocked, null);
assert.equal(entry(step(first, 1, { stock: quote(1, { open: 0 }) })).missing, day(1));
assert.equal(entry(step(first, 1, { stale: true })).second.status, "STALE");
assert.equal(entry(step(first, 1, { time: "2026-12-29T14:30:00.000Z" })).second.status, "WAIT");
assert.equal(entry(step(first, 5)).second.status, "NO_SCAN");
const late = "2026-12-28T14:31:00.000Z";
assert.equal(entry(step(start, 0, { time: late, events: [{...evt, openedAt: late}] })).blocked, "LATE");
assert.equal(entry(step(start, 0, { spy: spy.slice(i - 48) })).blocked, "NO_TREND");
const confirmed = step(first, 1);
assert.equal(entry(confirmed).second.status, "CONFIRMED");
assert.equal(entry(step(confirmed, 1, { closed: true, time: "2026-12-29T13:59:00Z" })).second.status, "WITHDRAWN");
const refused = step(confirmed, 5, { stock: quote(2, {open: 96}) });
assert.equal(entry(refused).second.status, "GAP");
assert.equal(entry(refused).results[5].trial, 4.95);
const half = step(step(first, 1, { closed: true }), 20);
assert.equal(entry(half).results[20].weight, 0.5);
const weak = step(start, 0, { spy: spy.map((x, k) => k === i ? { ...x, close: 195 } : x) });
assert.equal(entry(weak).market.cap, 0.5);
assert.equal(entry(step(weak, 5)).results[5].weight, 0.25);
const filled = step(confirmed, 2, { closed: true });
assert.equal(entry(filled).second.status, "FILLED");
assert.deepEqual(entry(filled).results, {});
const adjusted = step(filled, 5, { stock: quote(2, { adjustedOpen: 110 }) });
assert.equal(entry(adjusted).results[5].base, 9.9);
assert.equal(entry(adjusted).results[5].trial, 4.9);
const unavailable = step(filled, 20, { stock: stock.filter(b => b.date !== day(5)) });
assert.equal(summarizeEntryTrial(unavailable).status, "DATA_GAP");
assert(!entry(unavailable).results[5]);
assert.equal(entry(unavailable).results[20].end, day(20));
assert(!entry(unavailable).equalHold20);
const full = step(JSON.parse(JSON.stringify(unavailable)), 21);
assert.equal(entry(full).equalHold20.trial, 14.9);
assert.equal(entry(full).results[5].trial, 9.9);
assert.equal(entry(full).results[20].trial, 9.9);
const done = step(full, 60, { stock: quote(20, { close: 250 }) });
assert.equal(entry(done).results[20].trial, 9.9);
assert.equal(entry(done).results[60].end, day(60));
assert.deepEqual(done, step(done, 60));
assert.throws(() => step(done, 20), /regressing/);
const stats = summarizeEntryTrial({ ...full, entries: [entry(full), entry(half)] });
assert.equal(stats.windows[20].count, 2);
assert.equal(stats.windows[20].days, 1);
assert.equal(stats.windows[20].control, 7.425);
assert.equal(stats.windows[20].vsControl, 0);
assert.equal(stats.windows[20].baseHit, 100);
assert.equal(stats.windows[20].spy, -0.1);
assert.equal(stats.windows[20].delta, -2.475);
assert.equal(stats.status, "COLLECTING");
const sample = Array.from({ length: 30 }, (_, j) => ({...entry(done), id: j, day: day(j % 15)}));
assert.equal(summarizeEntryTrial({...done, entries:sample}).status, "REVIEW");
assert.equal(summarizeEntryTrial({...done, entries:sample.map(x=>({...x,day:day(1)}))}).status, "COLLECTING");

// Exercise real verdict transitions and show that the extra ledger cannot affect portfolio choices.
let original, parallel;
for (const n of [0,1,2,5,20,21,60]) {
  const p = inputs(parallel?.entryTrial || start, n, {closed:n>=2});
  const bars = new Map([["T",stock.slice(0,i+n+1)]]);
  const benchmark = spy.slice(0,i+n+1);
  const advance = l => buildVerdictLedger(l,p.rows,bars,benchmark,p.generatedAt);
  original = advance(original);
  parallel = advance(parallel);
  assert.deepEqual(parallel,original);
  parallel.entryTrial = updateEntryTrial({...p,events:parallel.events,series:bars,benchmark});
  parallel = JSON.parse(JSON.stringify(parallel));
  original = JSON.parse(JSON.stringify(original));
}
assert.equal(parallel.entryTrial.entries.length, 1);
assert.equal(entry(parallel.entryTrial).results[60].base, 9.9);
console.log("Entry trial OK: prospective paired outcomes, timing, missing data, gap, sizing, restart and original ledger parity");
