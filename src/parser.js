import { parseDateInput, normalizeTime } from "./time.js";

const DAY_ALIASES = {
  mon: 1,
  monday: 1,
  пн: 1,
  понедельник: 1,
  tue: 2,
  tuesday: 2,
  вт: 2,
  вторник: 2,
  wed: 3,
  wednesday: 3,
  ср: 3,
  среда: 3,
  thu: 4,
  thursday: 4,
  чт: 4,
  четверг: 4,
  fri: 5,
  friday: 5,
  пт: 5,
  пятница: 5,
  sat: 6,
  saturday: 6,
  сб: 6,
  суббота: 6,
  sun: 7,
  sunday: 7,
  вс: 7,
  воскресенье: 7
};

const MONTH_WORDS = "января|январь|февраля|февраль|марта|март|апреля|апрель|мая|май|июня|июнь|июля|июль|августа|август|сентября|сентябрь|октября|октябрь|ноября|ноябрь|декабря|декабрь";

export function parsePipeEvent(text, base = new Date()) {
  const parts = text.split("|").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 4) {
    throw new Error("Нужно минимум 4 поля: название | дата | начало | конец.");
  }

  const [title, rawDate, rawStart, rawEnd, description = "", rawReminders = "", rawCategory = ""] = parts;
  const date = parseDateInput(rawDate, base);
  if (!date) {
    throw new Error("Не удалось распознать дату.");
  }

  return {
    title,
    date,
    startTime: normalizeTime(rawStart),
    endTime: normalizeTime(rawEnd),
    description,
    reminders: parseReminderList(rawReminders),
    category: parseCategory(`${title} ${rawCategory}`)
  };
}

export function parseQuickEvent(text, base = new Date()) {
  const original = text.trim();
  const lower = original.toLowerCase();
  const consumed = [];

  const dateMatch =
    lower.match(/(?:^|[\s,])(сегодня|завтра|послезавтра)(?=$|[\s,.])/u) ??
    lower.match(/(?:^|[\s,])(\d{4}-\d{2}-\d{2})(?=$|[\s,.])/u) ??
    lower.match(/(?:^|[\s,])(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)(?=$|[\s,.])/u) ??
    lower.match(new RegExp(`(?:^|[\\s,])(\\d{1,2}\\s+(?:${MONTH_WORDS})(?:\\s+\\d{4})?)(?=$|[\\s,.])`, "u"));
  const dateText = dateMatch ? dateMatch[1] : null;
  const date = dateText ? parseDateInput(dateText, base) : null;
  if (dateMatch) {
    consumed.push(dateText);
  }

  const intervalMatch = lower.match(/(?:^|\s|,)(?:с\s*)?(\d{1,2}(?::\d{2})?)\s*(?:-|–|—|до)\s*(\d{1,2}(?::\d{2})?)(?:\s|,|$)/u);
  let startTime = null;
  let endTime = null;
  if (intervalMatch) {
    startTime = normalizeTime(intervalMatch[1]);
    endTime = normalizeTime(intervalMatch[2]);
    consumed.push(intervalMatch[0]);
  } else {
    const timeMatch = lower.match(/(?:\bв|\bк)?\s*(\d{1,2}:\d{2})(?:\s|,|$)/u) ?? lower.match(/\b(?:в|к)\s+(\d{1,2})(?:\s|,|$)/u);
    if (timeMatch) {
      startTime = normalizeTime(timeMatch[1]);
      consumed.push(timeMatch[0]);
    }
  }

  const durationMatch = lower.match(/(?:^|[\s,])на\s+(полчаса|час|(\d{1,3})\s*(?:минут(?:у|ы)?|мин|ч(?:ас(?:а|ов)?)?))(?=$|[\s,.])/u);
  const duration = durationMatch ? parseDurationMinutes(durationMatch[1]) : 60;
  if (durationMatch) {
    consumed.push(durationMatch[0]);
  }

  if (startTime && !endTime) {
    endTime = addDurationToTime(startTime, duration);
  }

  const reminderMatch = lower.match(/(?:^|[\s,])напомн(?:и|ить)?\s+за\s+(полчаса|час|(\d{1,3})\s*(?:минут(?:у|ы)?|мин|ч(?:ас(?:а|ов)?)?|д(?:ень|ня|ней)?))(?=$|[\s,.])/u);
  const reminders = reminderMatch ? [parseDurationMinutes(reminderMatch[1])] : [];
  if (reminderMatch) {
    consumed.push(reminderMatch[0]);
  }

  let title = original;
  for (const item of consumed.sort((a, b) => b.length - a.length)) {
    title = title.replace(new RegExp(escapeRegExp(item.trim()), "giu"), " ");
  }
  title = title
    .replace(/(?:^|\s)(с|до|в|к|напомни|напомнить)(?=\s|$)/giu, " ")
    .replace(/[,.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    ok: Boolean(date && startTime && endTime),
    title: title || "Событие",
    date,
    startTime,
    endTime,
    description: original,
    reminders,
    category: parseCategory(original)
  };
}

export function parseDurationMinutes(value) {
  const text = String(value).trim().toLowerCase();
  if (/^\d+$/.test(text)) {
    return Number(text);
  }
  if (text === "полчаса") {
    return 30;
  }
  if (text === "час") {
    return 60;
  }

  const match = text.match(/(\d{1,3})\s*(минут(?:у|ы)?|мин|ч(?:ас(?:а|ов)?)?|д(?:ень|ня|ней)?)/u);
  if (!match) {
    throw new Error(`Не удалось распознать длительность: ${value}`);
  }

  const amount = Number(match[1]);
  const unit = match[2];
  if (unit.startsWith("мин")) {
    return amount;
  }
  if (unit.startsWith("ч")) {
    return amount * 60;
  }
  if (unit.startsWith("д")) {
    return amount * 1440;
  }
  return amount;
}

export function parseReminderList(value) {
  const text = String(value ?? "").trim();
  if (!text) {
    return [];
  }

  return text
    .replace(/^remind(?:ers)?\s*/i, "")
    .split(",")
    .map((part) => part.trim().replace(/^за\s+/iu, ""))
    .filter(Boolean)
    .map(parseDurationMinutes);
}

export function parseWeekday(value) {
  const key = String(value).trim().toLowerCase();
  return DAY_ALIASES[key] ?? null;
}

export function parseWeekdays(value) {
  return String(value)
    .split(/[,\s]+/)
    .map(parseWeekday)
    .filter(Boolean);
}

export function parseCategory(value) {
  const text = String(value).toLowerCase();
  if (text.includes("бронь") || text.includes("booking") || text.includes("запись")) {
    return "booking";
  }
  if (text.includes("работа") || text.includes("work") || text.includes("рабоч")) {
    return "work";
  }
  if (text.includes("созвон") || text.includes("звонок") || text.includes("call")) {
    return "call";
  }
  if (text.includes("встреча") || text.includes("meeting")) {
    return "meeting";
  }
  if (text.includes("задача") || text.includes("task")) {
    return "task";
  }
  return "personal";
}

export function weekdayName(day) {
  return {
    1: "Понедельник",
    2: "Вторник",
    3: "Среда",
    4: "Четверг",
    5: "Пятница",
    6: "Суббота",
    7: "Воскресенье"
  }[day];
}

function addDurationToTime(time, durationMinutes) {
  const [hours, minutes] = normalizeTime(time).split(":").map(Number);
  const total = hours * 60 + minutes + durationMinutes;
  const normalized = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
