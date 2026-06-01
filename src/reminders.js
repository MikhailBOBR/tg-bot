import { expandEventOccurrences } from "./calendar.js";
import { formatDateTimeRu, humanDuration } from "./time.js";

export function startReminderLoop(storage, bot, intervalMs = 30000) {
  if (!bot?.enabled) {
    console.log("Telegram reminders are disabled because BOT_TOKEN is empty.");
    return null;
  }

  const tick = async () => {
    const now = new Date();
    const rangeStart = new Date(now.getTime() - 24 * 60 * 60000);
    const rangeEnd = new Date(now.getTime() + 14 * 24 * 60 * 60000);

    for (const user of Object.values(storage.data.users)) {
      if (!user.settings?.notifications?.eventReminders) {
        continue;
      }
      const events = storage.listEvents(user.id);
      const occurrences = expandEventOccurrences(events, rangeStart, rangeEnd);
      for (const occurrence of occurrences) {
        await processOccurrenceReminder(storage, bot, user, occurrence, now);
      }
    }
  };

  tick().catch((error) => console.error("Reminder tick error:", error.message));
  return setInterval(() => {
    tick().catch((error) => console.error("Reminder tick error:", error.message));
  }, intervalMs);
}

async function processOccurrenceReminder(storage, bot, user, occurrence, now) {
  const event = occurrence.event;
  if (!event.reminders?.length || occurrence.start <= now) {
    return;
  }

  const updatedReminders = [];
  let changed = false;

  for (const reminder of event.reminders) {
    const key = `${occurrence.start.toISOString()}|${reminder.minutesBefore}`;
    const sentOccurrences = reminder.sentOccurrences ?? [];
    const dueAt = new Date(occurrence.start.getTime() - reminder.minutesBefore * 60000);

    if (dueAt <= now && !sentOccurrences.includes(key)) {
      await bot.sendMessage(
        user.telegramId,
        `Напоминание: через ${humanDuration(reminder.minutesBefore)} у вас "${event.title}" в ${formatDateTimeRu(occurrence.start)}.`
      );
      updatedReminders.push({
        ...reminder,
        sentOccurrences: [...sentOccurrences, key].slice(-100)
      });
      changed = true;
    } else {
      updatedReminders.push(reminder);
    }
  }

  if (changed) {
    storage.updateEvent(event.id, { reminders: updatedReminders });
  }
}
