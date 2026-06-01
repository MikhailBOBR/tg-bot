import {
  addDays,
  addMinutes,
  combineDateTime,
  dateRangeLabel,
  dateStringFromDate,
  formatRange,
  getIsoWeekday,
  humanDuration,
  minutesBetween,
  normalizeTime,
  parseTimeToMinutes,
  timeStringFromDate
} from "./time.js";

export const CATEGORY_LABELS = {
  personal: "Личное",
  work: "Работа",
  meeting: "Встреча",
  call: "Звонок",
  task: "Задача",
  booking: "Бронь"
};

const ACTIVE_STATUSES = new Set(["confirmed", "pending"]);

export function getAvailabilityIntervals(user, dateString) {
  const intervals = [];
  const currentDay = getIsoWeekday(combineDateTime(dateString, "12:00"));
  const previousDate = addDays(dateString, -1);
  const previousDay = getIsoWeekday(combineDateTime(previousDate, "12:00"));

  for (const interval of user.availability?.[currentDay] ?? []) {
    intervals.push(makeAvailabilityInterval(dateString, interval));
  }

  for (const interval of user.availability?.[previousDay] ?? []) {
    if (parseTimeToMinutes(interval.end) <= parseTimeToMinutes(interval.start)) {
      const previousOvernight = makeAvailabilityInterval(previousDate, interval);
      intervals.push({
        start: combineDateTime(dateString, "00:00"),
        end: previousOvernight.end
      });
    }
  }

  return intervals.sort((a, b) => a.start - b.start);
}

function makeAvailabilityInterval(dateString, interval) {
  const start = combineDateTime(dateString, interval.start);
  let end = combineDateTime(dateString, interval.end);
  if (end <= start) {
    end = combineDateTime(addDays(dateString, 1), interval.end);
  }
  return { start, end };
}

export function getFreeWindows(user, events, dateString) {
  const availability = getAvailabilityIntervals(user, dateString);
  if (availability.length === 0) {
    return [];
  }

  const rangeStart = new Date(Math.min(...availability.map((interval) => interval.start.getTime())));
  const rangeEnd = new Date(Math.max(...availability.map((interval) => interval.end.getTime())));
  const busy = getBusyIntervals(events, rangeStart, rangeEnd);
  return subtractBusyIntervals(availability, busy);
}

export function getBusyIntervals(events, rangeStart, rangeEnd, options = {}) {
  return expandEventOccurrences(events, rangeStart, rangeEnd)
    .filter((occurrence) => !options.ignoreEventId || occurrence.event.id !== options.ignoreEventId)
    .map((occurrence) => ({
      start: occurrence.start,
      end: occurrence.end,
      event: occurrence.event
    }))
    .filter((interval) => overlaps(interval.start, interval.end, rangeStart, rangeEnd))
    .sort((a, b) => a.start - b.start);
}

export function subtractBusyIntervals(availability, busyIntervals) {
  const result = [];
  const busy = [...busyIntervals].sort((a, b) => a.start - b.start);

  for (const available of availability) {
    let cursor = new Date(available.start);

    for (const interval of busy) {
      if (interval.end <= cursor) {
        continue;
      }
      if (interval.start >= available.end) {
        break;
      }

      const busyStart = new Date(Math.max(interval.start.getTime(), available.start.getTime()));
      const busyEnd = new Date(Math.min(interval.end.getTime(), available.end.getTime()));

      if (busyStart > cursor) {
        result.push({ start: new Date(cursor), end: busyStart });
      }
      if (busyEnd > cursor) {
        cursor = busyEnd;
      }
    }

    if (cursor < available.end) {
      result.push({ start: new Date(cursor), end: new Date(available.end) });
    }
  }

  return result.filter((interval) => interval.end > interval.start);
}

export function buildBookableSlots(freeWindows, durationMinutes, stepMinutes = 15) {
  const slots = [];
  for (const window of freeWindows) {
    let cursor = roundUpToStep(window.start, stepMinutes);
    while (addMinutes(cursor, durationMinutes) <= window.end) {
      const end = addMinutes(cursor, durationMinutes);
      slots.push({
        start: new Date(cursor),
        end,
        label: formatRange(cursor, end),
        startTime: timeStringFromDate(cursor),
        date: dateStringFromDate(cursor)
      });
      cursor = addMinutes(cursor, stepMinutes);
    }
  }
  return slots;
}

export function validateEvent(user, events, candidate, options = {}) {
  const start = candidate.start instanceof Date ? candidate.start : new Date(candidate.start);
  const end = candidate.end instanceof Date ? candidate.end : new Date(candidate.end);
  if (!(start < end)) {
    return { ok: false, reason: "Время окончания должно быть позже времени начала." };
  }

  const availability = [
    ...getAvailabilityIntervals(user, dateStringFromDate(start)),
    ...getAvailabilityIntervals(user, addDays(dateStringFromDate(start), 1))
  ];
  const insideAvailability = availability.some((interval) => interval.start <= start && interval.end >= end);
  if (!insideAvailability) {
    return {
      ok: false,
      reason: "Это время не попадает в настроенные доступные часы."
    };
  }

  const conflict = getBusyIntervals(events, start, end, options).find((interval) =>
    overlaps(interval.start, interval.end, start, end)
  );
  if (conflict) {
    return {
      ok: false,
      reason: `В это время уже есть событие "${conflict.event.title}".`
    };
  }

  return { ok: true };
}

export function expandEventOccurrences(events, rangeStart, rangeEnd) {
  const occurrences = [];
  const safeRangeStart = new Date(rangeStart);
  const safeRangeEnd = new Date(rangeEnd);

  for (const event of events) {
    if (!ACTIVE_STATUSES.has(event.status ?? "confirmed")) {
      continue;
    }

    const baseStart = new Date(event.start);
    const baseEnd = new Date(event.end);
    const duration = baseEnd.getTime() - baseStart.getTime();
    if (!event.recurrence) {
      if (overlaps(baseStart, baseEnd, safeRangeStart, safeRangeEnd)) {
        occurrences.push({ event, start: baseStart, end: baseEnd, originalStart: baseStart });
      }
      continue;
    }

    const recurrenceEnd = event.recurrence.until ? new Date(event.recurrence.until) : safeRangeEnd;
    const generationEnd = new Date(Math.min(recurrenceEnd.getTime(), safeRangeEnd.getTime()));
    const generationStart = new Date(baseStart);
    generationStart.setHours(0, 0, 0, 0);

    if (event.recurrence.frequency === "monthly") {
      let cursor = new Date(baseStart.getFullYear(), baseStart.getMonth(), baseStart.getDate(), baseStart.getHours(), baseStart.getMinutes());
      while (cursor <= generationEnd) {
        const occurrenceEnd = new Date(cursor.getTime() + duration);
        if (cursor >= baseStart && overlaps(cursor, occurrenceEnd, safeRangeStart, safeRangeEnd)) {
          occurrences.push({ event, start: new Date(cursor), end: occurrenceEnd, originalStart: baseStart });
        }
        cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, baseStart.getDate(), baseStart.getHours(), baseStart.getMinutes());
      }
      continue;
    }

    const weekdays = event.recurrence.weekdays?.length
      ? new Set(event.recurrence.weekdays.map(Number))
      : new Set([getIsoWeekday(baseStart)]);
    const step = event.recurrence.frequency === "daily" ? 1 : 1;
    let cursor = new Date(generationStart);
    const maxIterations = 3700;
    let iterations = 0;

    while (cursor <= generationEnd && iterations < maxIterations) {
      const occurrenceStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), baseStart.getHours(), baseStart.getMinutes(), 0, 0);
      const occurrenceEnd = new Date(occurrenceStart.getTime() + duration);
      const matchesDaily = event.recurrence.frequency === "daily";
      const matchesWeekly = event.recurrence.frequency === "weekly" && weekdays.has(getIsoWeekday(occurrenceStart));

      if (occurrenceStart >= baseStart && (matchesDaily || matchesWeekly) && overlaps(occurrenceStart, occurrenceEnd, safeRangeStart, safeRangeEnd)) {
        occurrences.push({ event, start: occurrenceStart, end: occurrenceEnd, originalStart: baseStart });
      }

      cursor.setDate(cursor.getDate() + step);
      iterations += 1;
    }
  }

  return occurrences.sort((a, b) => a.start - b.start);
}

export function renderSchedule(user, events, dateString) {
  const availability = getAvailabilityIntervals(user, dateString);
  const rangeStart = availability.length
    ? new Date(Math.min(...availability.map((interval) => interval.start.getTime())))
    : combineDateTime(dateString, "00:00");
  const rangeEnd = availability.length
    ? new Date(Math.max(...availability.map((interval) => interval.end.getTime())))
    : combineDateTime(addDays(dateString, 1), "00:00");
  const occurrences = expandEventOccurrences(events, rangeStart, rangeEnd);

  if (occurrences.length === 0) {
    return `${dateRangeLabel(dateString)} событий нет.`;
  }

  const lines = occurrences.map(({ event, start, end }) => {
    const category = CATEGORY_LABELS[event.category] ? ` · ${CATEGORY_LABELS[event.category]}` : "";
    return `${formatRange(start, end)} — ${event.title}${category}`;
  });
  return `${dateRangeLabel(dateString)}:\n${lines.join("\n")}`;
}

export function renderFreeWindows(user, events, dateString, durationMinutes = null) {
  const free = getFreeWindows(user, events, dateString);
  if (free.length === 0) {
    return `На ${dateRangeLabel(dateString)} свободных окон нет.`;
  }

  if (durationMinutes) {
    const slots = buildBookableSlots(free, durationMinutes, 15);
    if (slots.length === 0) {
      return `На ${dateRangeLabel(dateString)} нет слотов длительностью ${humanDuration(durationMinutes)}.`;
    }
    return `Свободные слоты на ${dateRangeLabel(dateString)} (${humanDuration(durationMinutes)}):\n${slots
      .slice(0, 30)
      .map((slot) => slot.label)
      .join("\n")}${slots.length > 30 ? "\n..." : ""}`;
  }

  return `Свободные окна на ${dateRangeLabel(dateString)}:\n${free.map((window) => formatRange(window.start, window.end)).join("\n")}`;
}

export function normalizeAvailabilityIntervals(value) {
  if (!value.trim()) {
    return [];
  }
  return value.split(",").map((raw) => {
    const match = raw.trim().match(/^(\d{1,2}(?::\d{1,2})?)-(\d{1,2}(?::\d{1,2})?)$/);
    if (!match) {
      throw new Error(`Некорректный интервал: ${raw}`);
    }
    return {
      start: normalizeTime(match[1]),
      end: normalizeTime(match[2])
    };
  });
}

export function overlaps(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

function roundUpToStep(date, stepMinutes) {
  const rounded = new Date(date);
  rounded.setSeconds(0, 0);
  const minutes = rounded.getHours() * 60 + rounded.getMinutes();
  const remainder = minutes % stepMinutes;
  if (remainder !== 0) {
    rounded.setMinutes(rounded.getMinutes() + (stepMinutes - remainder));
  }
  return rounded;
}

export function createEventDraft({ ownerId, title, date, startTime, endTime, description = "", reminders = [], category = "personal", recurrence = null }) {
  const start = combineDateTime(date, startTime);
  let end = combineDateTime(date, endTime);
  if (end <= start) {
    end = combineDateTime(addDays(date, 1), endTime);
  }

  return {
    ownerId: String(ownerId),
    title: title.trim(),
    description: description.trim(),
    start: start.toISOString(),
    end: end.toISOString(),
    reminders: reminders.map((minutesBefore) => ({ minutesBefore, sentOccurrences: [] })),
    category,
    recurrence
  };
}

export function eventDurationMinutes(event) {
  return minutesBetween(new Date(event.start), new Date(event.end));
}
