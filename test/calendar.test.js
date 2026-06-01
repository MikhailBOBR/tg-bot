import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBookableSlots,
  createEventDraft,
  getFreeWindows,
  validateEvent
} from "../src/calendar.js";
import { DEFAULT_AVAILABILITY } from "../src/storage.js";
import { formatRange } from "../src/time.js";
import { parseQuickEvent } from "../src/parser.js";

function userWithAvailability(availability) {
  return {
    id: "1",
    telegramId: "1",
    availability
  };
}

test("free windows are availability minus busy events", () => {
  const user = userWithAvailability({
    ...DEFAULT_AVAILABILITY,
    5: [{ start: "10:00", end: "18:00" }]
  });
  const events = [
    createEventDraft({ ownerId: "1", title: "Lunch", date: "2026-06-05", startTime: "12:00", endTime: "13:00" }),
    createEventDraft({ ownerId: "1", title: "Call", date: "2026-06-05", startTime: "15:30", endTime: "16:30" })
  ];

  const free = getFreeWindows(user, events, "2026-06-05").map((slot) => formatRange(slot.start, slot.end));

  assert.deepEqual(free, ["10:00-12:00", "13:00-15:30", "16:30-18:00"]);
});

test("conflict validation reports overlapping event", () => {
  const user = userWithAvailability({
    ...DEFAULT_AVAILABILITY,
    5: [{ start: "10:00", end: "18:00" }]
  });
  const events = [
    createEventDraft({ ownerId: "1", title: "Созвон", date: "2026-06-05", startTime: "12:00", endTime: "13:00" })
  ];
  const candidate = createEventDraft({ ownerId: "1", title: "Встреча", date: "2026-06-05", startTime: "12:30", endTime: "13:30" });

  const result = validateEvent(user, events, {
    start: new Date(candidate.start),
    end: new Date(candidate.end)
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /Созвон/);
});

test("overnight availability exposes early morning slots on next date", () => {
  const user = userWithAvailability({
    1: [{ start: "20:00", end: "08:00" }],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
    7: []
  });

  const free = getFreeWindows(user, [], "2026-06-02").map((slot) => formatRange(slot.start, slot.end));

  assert.deepEqual(free, ["00:00-08:00"]);
});

test("bookable slots fit requested duration", () => {
  const user = userWithAvailability({
    ...DEFAULT_AVAILABILITY,
    5: [{ start: "13:00", end: "15:30" }]
  });
  const free = getFreeWindows(user, [], "2026-06-05");
  const slots = buildBookableSlots(free, 60, 30).map((slot) => slot.label);

  assert.deepEqual(slots, ["13:00-14:00", "13:30-14:30", "14:00-15:00", "14:30-15:30"]);
});

test("quick parser recognizes Russian natural event text", () => {
  const parsed = parseQuickEvent("Завтра в 15:00 встреча с Никитой на час, напомни за 30 минут", new Date(2026, 5, 1, 12, 0));

  assert.equal(parsed.ok, true);
  assert.equal(parsed.date, "2026-06-02");
  assert.equal(parsed.startTime, "15:00");
  assert.equal(parsed.endTime, "16:00");
  assert.deepEqual(parsed.reminders, [30]);
  assert.match(parsed.title, /Никитой/i);
});
