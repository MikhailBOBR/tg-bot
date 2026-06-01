import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";

export const DEFAULT_AVAILABILITY = {
  1: [{ start: "09:00", end: "18:00" }],
  2: [{ start: "09:00", end: "18:00" }],
  3: [{ start: "09:00", end: "18:00" }],
  4: [{ start: "09:00", end: "18:00" }],
  5: [{ start: "09:00", end: "18:00" }],
  6: [],
  7: []
};

export const DEFAULT_USER_SETTINGS = {
  defaultReminders: [1440, 180, 60],
  booking: {
    defaultDuration: 60,
    stepMinutes: 15,
    minNoticeMinutes: 120,
    horizonDays: 30,
    requireApproval: true
  },
  notifications: {
    eventReminders: true,
    bookingRequests: true
  }
};

function defaultData() {
  return {
    meta: {
      version: 1,
      createdAt: new Date().toISOString()
    },
    users: {},
    events: {},
    bookingLinks: {},
    bookings: {}
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export class JsonStorage {
  constructor(filePath) {
    this.filePath = resolve(filePath);
    this.data = defaultData();
  }

  load() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    if (!existsSync(this.filePath)) {
      this.save();
      return;
    }

    const raw = readFileSync(this.filePath, "utf8");
    if (!raw.trim()) {
      this.data = defaultData();
      this.save();
      return;
    }

    this.data = { ...defaultData(), ...JSON.parse(raw) };
    this.data.users ??= {};
    this.data.events ??= {};
    this.data.bookingLinks ??= {};
    this.data.bookings ??= {};

    let changed = false;
    for (const userId of Object.keys(this.data.users)) {
      changed = this.migrateUser(userId) || changed;
    }
    if (changed) {
      this.save();
    }
  }

  save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), "utf8");
  }

  ensureUser(telegramId, patch = {}) {
    const id = String(telegramId);
    if (!this.data.users[id]) {
      this.data.users[id] = {
        id,
        telegramId: id,
        name: patch.name ?? "",
        timezone: patch.timezone ?? "Europe/Moscow",
        adminToken: patch.adminToken ?? randomToken(),
        availability: clone(DEFAULT_AVAILABILITY),
        settings: clone(DEFAULT_USER_SETTINGS),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.save();
    } else if (this.migrateUser(id)) {
      this.save();
    }

    return this.data.users[id];
  }

  migrateUser(userId) {
    const id = String(userId);
    const user = this.data.users[id];
    if (!user) {
      return false;
    }

    let changed = false;
    if (!user.adminToken) {
      user.adminToken = randomToken();
      changed = true;
    }
    if (!user.availability) {
      user.availability = clone(DEFAULT_AVAILABILITY);
      changed = true;
    }
    if (!user.settings) {
      user.settings = clone(DEFAULT_USER_SETTINGS);
      changed = true;
    } else {
      const mergedSettings = mergeDefaults(user.settings, DEFAULT_USER_SETTINGS);
      if (mergedSettings !== user.settings) {
        user.settings = mergedSettings;
        changed = true;
      }
    }

    if (changed) {
      user.updatedAt = new Date().toISOString();
    }
    return changed;
  }

  getUser(userId) {
    const id = String(userId);
    if (this.data.users[id]) {
      this.migrateUser(id);
    }
    return this.data.users[id] ?? null;
  }

  getUserByAdminToken(token) {
    const found = Object.values(this.data.users).find((user) => user.adminToken === String(token));
    if (!found) {
      return null;
    }
    this.migrateUser(found.id);
    return this.data.users[found.id];
  }

  updateUser(userId, patch) {
    const id = String(userId);
    const user = this.ensureUser(id);
    this.data.users[id] = {
      ...user,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return this.data.users[id];
  }

  createEvent(event) {
    const id = event.id ?? randomId("evt");
    const now = new Date().toISOString();
    this.data.events[id] = {
      id,
      status: "confirmed",
      source: "telegram",
      category: "personal",
      description: "",
      reminders: [],
      recurrence: null,
      ...event,
      id,
      createdAt: event.createdAt ?? now,
      updatedAt: now
    };
    this.save();
    return this.data.events[id];
  }

  updateEvent(eventId, patch) {
    const id = String(eventId);
    if (!this.data.events[id]) {
      return null;
    }
    this.data.events[id] = {
      ...this.data.events[id],
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return this.data.events[id];
  }

  deleteEvent(eventId) {
    const id = String(eventId);
    if (!this.data.events[id]) {
      return false;
    }
    delete this.data.events[id];
    this.save();
    return true;
  }

  listEvents(ownerId) {
    const id = String(ownerId);
    return Object.values(this.data.events).filter((event) => event.ownerId === id);
  }

  getEvent(eventId) {
    return this.data.events[String(eventId)] ?? null;
  }

  createBookingLink(ownerId, patch = {}) {
    const owner = this.ensureUser(ownerId);
    const token = patch.token ?? randomToken();
    const now = new Date().toISOString();
    this.data.bookingLinks[token] = {
      token,
      ownerId: String(ownerId),
      title: patch.title ?? "Бронирование встречи",
      defaultDuration: patch.defaultDuration ?? owner.settings.booking.defaultDuration,
      stepMinutes: patch.stepMinutes ?? owner.settings.booking.stepMinutes,
      active: patch.active ?? true,
      createdAt: now,
      updatedAt: now
    };
    this.save();
    return this.data.bookingLinks[token];
  }

  getBookingLink(token) {
    return this.data.bookingLinks[String(token)] ?? null;
  }

  listBookingLinks(ownerId) {
    const id = String(ownerId);
    return Object.values(this.data.bookingLinks).filter((link) => link.ownerId === id);
  }

  createBooking(booking) {
    const id = booking.id ?? randomId("bkg");
    const now = new Date().toISOString();
    this.data.bookings[id] = {
      id,
      status: "pending",
      ...booking,
      id,
      createdAt: now,
      updatedAt: now
    };
    this.save();
    return this.data.bookings[id];
  }

  updateBooking(bookingId, patch) {
    const id = String(bookingId);
    if (!this.data.bookings[id]) {
      return null;
    }
    this.data.bookings[id] = {
      ...this.data.bookings[id],
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return this.data.bookings[id];
  }

  getBooking(bookingId) {
    return this.data.bookings[String(bookingId)] ?? null;
  }
}

export function randomId(prefix) {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

export function randomToken() {
  return randomBytes(12).toString("base64url");
}

function mergeDefaults(value, defaults) {
  let changed = false;
  const result = { ...value };
  for (const [key, defaultValue] of Object.entries(defaults)) {
    if (result[key] === undefined) {
      result[key] = clone(defaultValue);
      changed = true;
    } else if (isPlainObject(defaultValue) && isPlainObject(result[key])) {
      const merged = mergeDefaults(result[key], defaultValue);
      if (merged !== result[key]) {
        result[key] = merged;
        changed = true;
      }
    }
  }

  return changed ? result : value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
