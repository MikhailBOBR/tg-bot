import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(filePath = ".env") {
  const resolved = resolve(filePath);
  if (!existsSync(resolved)) {
    return;
  }

  const lines = readFileSync(resolved, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const index = trimmed.indexOf("=");
    if (index === -1) {
      continue;
    }

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function getConfig() {
  loadEnv();
  const webPort = Number(process.env.WEB_PORT ?? 3000);
  return {
    botToken: process.env.BOT_TOKEN ?? "",
    publicUrl: (process.env.PUBLIC_URL ?? `http://localhost:${webPort}`).replace(/\/$/, ""),
    webPort,
    dataFile: process.env.DATA_FILE ?? "./data/store.json",
    defaultTimeZone: process.env.DEFAULT_TIME_ZONE ?? "Europe/Moscow",
    ownerTelegramId: process.env.OWNER_TELEGRAM_ID ? String(process.env.OWNER_TELEGRAM_ID) : null,
    pollingTimeoutSeconds: Number(process.env.POLLING_TIMEOUT_SECONDS ?? 25)
  };
}
