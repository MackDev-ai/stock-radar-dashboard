import { DurableObject } from "cloudflare:workers";
import healthLib from "../scripts/lib/health.js";
import { nextState } from "./incident.mjs";

const dashboard = "https://stock-radar-dashboard-biw.pages.dev/";

async function inspect() {
  let phase = "FETCH";
  try {
    const response = await fetch(dashboard + "health.json?probe=" + Date.now(), {
      redirect: "manual", signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return { ok: false, problems: ["DASHBOARD"], status: response.status };
    const health = await response.json().catch(() => null);
    if (!health) return { ok: false, problems: ["DASHBOARD"], status: "INVALID_RESPONSE" };
    phase = "VALIDATE";
    const result = healthLib.checkHealth(health);
    return { ok: result.ok, problems: result.problems, due: result.due, session: health.session, fresh: health.fresh, total: health.total };
  } catch (error) {
    console.error("Health probe error", error.name, error.message);
    return { ok: false, problems: ["DASHBOARD"], status: phase + "_" + error.name };
  }
}

async function notify(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error("Notification configuration missing");
  const delivered = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text + "\n" + dashboard, disable_web_page_preview: true })
  }).then(async r => r.ok && (await r.json()).ok === true).catch(() => false);
  if (!delivered) throw new Error("Notification unconfirmed");
}

export class RadarMonitor extends DurableObject {
  async status() {
    return (await this.ctx.storage.get("status")) || null;
  }

  async poll() {
    const state = await this.status();
    const result = await inspect();
    const { message, saved } = nextState(state, result, Date.now());
    if (message) await notify(this.env, message);
    await this.ctx.storage.put("status", saved);
    console.log(JSON.stringify(saved));
  }
}

function monitor(env) {
  return env.MONITOR.get(env.MONITOR.idFromName("stock-radar"));
}

export default {
  async scheduled(controller, env) {
    await monitor(env).poll();
  },
  async fetch(request, env) {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/health") {
      return new Response("Not found", { status: 404 });
    }
    const last = await monitor(env).status();
    const live = await inspect();
    const ok = live.ok && last?.ok && Date.now() - last.checkedAt < 35 * 60000;
    return Response.json({ ok: Boolean(ok), live, last }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
};
