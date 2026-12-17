"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { initialTrial, summarizeEntryTrial } = require("./lib/entry-trial");

const folder = path.resolve(__dirname, "../data");
const ledgerPath = path.join(folder, "verdict-ledger.json");
const snapshotPath = path.join(folder, "monitoring-data.js");
const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
const prefix = "window.MONITORING_DATA = ";
const source = fs.readFileSync(snapshotPath, "utf8");
if (!source.startsWith(prefix)) throw new Error("Invalid snapshot");
const snapshot = JSON.parse(source.slice(prefix.length).replace(/;\s*$/, ""));
if (ledger.generatedAt !== snapshot.generatedAt || !ledger.paperPortfolio || !ledger.shadowModel?.paperPortfolio) {
  throw new Error("Missing or inconsistent prior portfolio history");
}
if (ledger.entryTrial || snapshot.entryTrial) {
  if (!ledger.entryTrial || JSON.stringify(summarizeEntryTrial(ledger.entryTrial)) !== JSON.stringify(snapshot.entryTrial)) {
    throw new Error("Entry trial partially present. No changes written.");
  }
  console.log("Trial already active since", ledger.entryTrial.startedAt);
} else {
  ledger.entryTrial = initialTrial(new Date().toISOString());
  snapshot.entryTrial = summarizeEntryTrial(ledger.entryTrial);
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  fs.writeFileSync(snapshotPath, prefix + JSON.stringify(snapshot, null, 2) + ";\n");
  console.log("Activated entry trial", ledger.entryTrial.startedAt, "with zero historical signals");
}
