import { getConfig } from "./config.js";
import { JsonStorage } from "./storage.js";
import { TelegramBot } from "./telegram.js";
import { createWebServer } from "./web.js";
import { startReminderLoop } from "./reminders.js";

const config = getConfig();
const storage = new JsonStorage(config.dataFile);
storage.load();

const bot = new TelegramBot(config, storage);
const web = createWebServer(config, storage, bot);

await web.start();
const reminderTimer = startReminderLoop(storage, bot);
bot.startPolling().catch((error) => {
  console.error("Telegram polling stopped:", error);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function shutdown() {
  console.log("Shutting down...");
  bot.stop();
  if (reminderTimer) {
    clearInterval(reminderTimer);
  }
  web.server.close(() => process.exit(0));
}
