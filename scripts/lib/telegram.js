"use strict";

const { setTimeout: sleep } = require("node:timers/promises");
const { createHash } = require("node:crypto");
const fs = require("node:fs");

async function sendMessage(token, chatId, message, { request = fetch, wait = sleep } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let code = 0;
    let retryAfter = 0;
    try {
      const response = await request(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true })
      });
      code = response.status;
      const body = await response.json();
      if (response.ok && body.ok === true) return true;
      code = body.error_code || code;
      retryAfter = Number(body.parameters?.retry_after || 0);
    } catch {
      // Keep bot URLs out of error logs, including wrapped transport errors.
      if (code === 200) code = 0;
    }
    const transient = !code || [408, 429].includes(code) || code >= 500;
    if (!transient || attempt === 3 || retryAfter > 120) {
      throw new Error(`Telegram delivery unconfirmed (${code || "network"}, attempt ${attempt + 1})`);
    }
    const delay = Math.max(2 ** attempt, retryAfter || 0);
    console.warn(`Telegram retry in ${delay}s (${code || "network"})`);
    await wait(delay * 1000);
  }
}

// Persist only receipts. A new scan changes the header timestamp even for the same SEC batch.
async function deliverChunks(messages, send, path, batch) {
  const receipts = new Set(fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : []);
  for (const message of messages) {
    const key = createHash("sha256").update(batch + "\n" + message.replace(/^Aktualizacja:.*$/m, "")).digest("hex");
    if (receipts.has(key)) continue;
    if (!await send(message)) throw new Error("Telegram is not configured");
    receipts.add(key);
    fs.writeFileSync(path + ".tmp", JSON.stringify([...receipts].slice(-256)));
    fs.renameSync(path + ".tmp", path);
  }
}

module.exports = { sendMessage, deliverChunks };
