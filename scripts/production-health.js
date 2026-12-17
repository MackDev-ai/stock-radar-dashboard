"use strict";

const fs = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const { dashboardBaseUrl, dashboardFetchHeaders } = require("./lib/dashboard-source");
const { checkHealth } = require("./lib/health");
const { sendMessage } = require("./lib/telegram");

async function health() {
  const response = await fetch(dashboardBaseUrl() + "health.json?time=" + Date.now(), {
    headers: dashboardFetchHeaders(), signal: AbortSignal.timeout(15000)
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Missing production health.json");
  }
  return response.json();
}

async function run(mode) {
  if (mode === "alert") {
    const blocked = fs.existsSync("data/blocked-scan.json") ?
      JSON.parse(fs.readFileSync("data/blocked-scan.json", "utf8")) : null;
    const message = blocked ?
      `Stock Radar | Publikacja wstrzymana\nSesja ${blocked.expected}. Aktualne ceny ${blocked.fresh}/${blocked.total}.\n` +
      (blocked.missing.length ? `Brakuje wymaganych cen ${blocked.missing.join(", ")}.\n` : "") +
      "Portfele pozostaly bez zmian." : "Stock Radar | Blad skanu, publikacji lub powiadomien. Sprawdz ostatni przebieg.";
    const url = `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
    return sendMessage(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID, message + "\n" + url);
  }
  if (mode === "verify") {
    const local = JSON.parse(fs.readFileSync("site-dist/health.json", "utf8"));
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await health().catch(() => null);
      if (current && current.generatedAt === local.generatedAt && current.session === local.session &&
          current.fresh === local.fresh && checkHealth(current).pricesReady &&
          (!local.entryTrial || JSON.stringify(current.entryTrial) === JSON.stringify(local.entryTrial))) {
        console.log(`Verified ${current.generatedAt}, session ${current.session}, fresh ${current.fresh}/${current.total}`);
        return;
      }
      await sleep(6000);
    }
    throw new Error("Published data did not match the scan");
  }
  const current = await health().catch(() => null);
  const check = checkHealth(current);
  console.log({ current, check });
  if (mode === "schedule") {
    const needed = !check.pricesReady || current.session !== check.latest;
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
  } else if (!check.ok) {
    throw new Error("Production health check failed");
  }
}

run(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
