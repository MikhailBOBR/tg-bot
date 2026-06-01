import { createServer } from "node:http";
import {
  buildBookableSlots,
  createEventDraft,
  expandEventOccurrences,
  getFreeWindows,
  normalizeAvailabilityIntervals,
  validateEvent
} from "./calendar.js";
import {
  combineDateTime,
  dateStringFromDate,
  formatDateRu,
  formatRange,
  humanDuration,
  normalizeTime,
  parseDateInput,
  timeStringFromDate,
  todayDateString
} from "./time.js";
import { parseDurationMinutes } from "./parser.js";

export function createWebServer(config, storage, bot = null) {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const route = matchRoute(request.method, url.pathname);

      if (request.method === "GET" && url.pathname === "/") {
        sendHtml(response, renderHomePage(config));
        return;
      }

      if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, { ok: true });
        return;
      }

      if (route?.name === "booking-page") {
        const link = getActiveLink(storage, route.params.token);
        sendHtml(response, renderBookingPage({ link }));
        return;
      }

      if (route?.name === "admin-page") {
        const user = getAdminUser(storage, route.params.token);
        sendHtml(response, renderAdminPage({ user, config }));
        return;
      }

      if (route?.name === "admin-state") {
        const user = getAdminUser(storage, route.params.token);
        sendJson(response, buildAdminPayload(storage, user, config));
        return;
      }

      if (route?.name === "admin-settings") {
        const user = getAdminUser(storage, route.params.token);
        const body = await readJson(request);
        updateAdminSettings(storage, user, body);
        sendJson(response, buildAdminPayload(storage, storage.ensureUser(user.id), config));
        return;
      }

      if (route?.name === "admin-event") {
        const user = getAdminUser(storage, route.params.token);
        const body = await readJson(request);
        createAdminEvent(storage, user, body);
        sendJson(response, buildAdminPayload(storage, storage.ensureUser(user.id), config), 201);
        return;
      }

      if (route?.name === "admin-delete-event") {
        const user = getAdminUser(storage, route.params.token);
        deleteAdminEvent(storage, user, route.params.eventId);
        sendJson(response, buildAdminPayload(storage, storage.ensureUser(user.id), config));
        return;
      }

      if (route?.name === "admin-link") {
        const user = getAdminUser(storage, route.params.token);
        const body = await readJson(request);
        storage.createBookingLink(user.id, {
          title: body.title || "Бронирование встречи",
          defaultDuration: parseDurationMinutes(body.defaultDuration ?? user.settings.booking.defaultDuration),
          stepMinutes: Number(body.stepMinutes ?? user.settings.booking.stepMinutes)
        });
        sendJson(response, buildAdminPayload(storage, storage.ensureUser(user.id), config), 201);
        return;
      }

      if (route?.name === "slots") {
        const link = getActiveLink(storage, route.params.token);
        const owner = storage.getUser(link.ownerId);
        const date = parseDateInput(url.searchParams.get("date") ?? todayDateString());
        if (!date) {
          throw httpError(400, "Некорректная дата.");
        }
        const duration = parseDurationMinutes(url.searchParams.get("duration") ?? link.defaultDuration);
        const windows = getFreeWindows(owner, storage.listEvents(link.ownerId), date);
        const slots = filterBookableSlots(
          buildBookableSlots(windows, duration, link.stepMinutes ?? owner.settings.booking.stepMinutes),
          owner
        );
        sendJson(response, {
          date,
          duration,
          durationLabel: humanDuration(duration),
          windows: windows.map((window) => ({ label: formatRange(window.start, window.end) })),
          slots: slots.map((slot) => ({
            date: dateStringFromDate(slot.start),
            startTime: timeStringFromDate(slot.start),
            endTime: timeStringFromDate(slot.end),
            label: `${formatDateRu(slot.start)}, ${formatRange(slot.start, slot.end)}`
          }))
        });
        return;
      }

      if (route?.name === "create-booking") {
        const body = await readJson(request);
        const result = await createBooking({ body, storage, bot });
        sendJson(response, result, 201);
        return;
      }

      if (route?.name === "ics") {
        const link = getActiveLink(storage, route.params.token);
        sendIcs(response, renderIcs(storage, link));
        return;
      }

      sendJson(response, { error: "Not found" }, 404);
    } catch (error) {
      const status = error.statusCode ?? 500;
      sendJson(response, { error: error.message }, status);
    }
  });

  return {
    server,
    start() {
      return new Promise((resolve) => {
        server.listen(config.webPort, () => {
          console.log(`Web server started: http://localhost:${config.webPort}`);
          resolve(server);
        });
      });
    }
  };
}

function matchRoute(method, pathname) {
  const adminPage = pathname.match(/^\/admin\/([^/]+)$/);
  if (method === "GET" && adminPage) {
    return { name: "admin-page", params: { token: adminPage[1] } };
  }

  const adminState = pathname.match(/^\/api\/admin\/([^/]+)$/);
  if (method === "GET" && adminState) {
    return { name: "admin-state", params: { token: adminState[1] } };
  }

  const adminSettings = pathname.match(/^\/api\/admin\/([^/]+)\/settings$/);
  if (method === "POST" && adminSettings) {
    return { name: "admin-settings", params: { token: adminSettings[1] } };
  }

  const adminEvent = pathname.match(/^\/api\/admin\/([^/]+)\/events$/);
  if (method === "POST" && adminEvent) {
    return { name: "admin-event", params: { token: adminEvent[1] } };
  }

  const adminDeleteEvent = pathname.match(/^\/api\/admin\/([^/]+)\/events\/([^/]+)$/);
  if (method === "DELETE" && adminDeleteEvent) {
    return { name: "admin-delete-event", params: { token: adminDeleteEvent[1], eventId: adminDeleteEvent[2] } };
  }

  const adminLink = pathname.match(/^\/api\/admin\/([^/]+)\/links$/);
  if (method === "POST" && adminLink) {
    return { name: "admin-link", params: { token: adminLink[1] } };
  }

  const bookingPage = pathname.match(/^\/book\/([^/]+)$/);
  if (method === "GET" && bookingPage) {
    return { name: "booking-page", params: { token: bookingPage[1] } };
  }

  const slots = pathname.match(/^\/api\/booking-links\/([^/]+)\/slots$/);
  if (method === "GET" && slots) {
    return { name: "slots", params: { token: slots[1] } };
  }

  if (method === "POST" && pathname === "/api/bookings") {
    return { name: "create-booking", params: {} };
  }

  const ics = pathname.match(/^\/calendar\/([^/]+)\.ics$/);
  if (method === "GET" && ics) {
    return { name: "ics", params: { token: ics[1] } };
  }

  return null;
}

async function createBooking({ body, storage, bot }) {
  const link = getActiveLink(storage, body.token);
  const owner = storage.getUser(link.ownerId);
  const duration = parseDurationMinutes(body.duration ?? link.defaultDuration);
  const date = parseDateInput(body.date);
  if (!date) {
    throw httpError(400, "Некорректная дата.");
  }
  const startTime = normalizeTime(body.startTime);
  const start = combineDateTime(date, startTime);
  const end = new Date(start.getTime() + duration * 60000);
  const endDate = dateStringFromDate(end);
  const endTime = timeStringFromDate(end);
  const name = String(body.name ?? "").trim();
  const comment = String(body.comment ?? "").trim();
  const contact = String(body.contact ?? "").trim();

  if (!name) {
    throw httpError(400, "Укажите имя.");
  }

  const slots = filterBookableSlots(
    buildBookableSlots(
      getFreeWindows(owner, storage.listEvents(link.ownerId), date),
      duration,
      link.stepMinutes ?? owner.settings.booking.stepMinutes
    ),
    owner
  );
  const requestedSlot = slots.find((slot) => dateStringFromDate(slot.start) === date && timeStringFromDate(slot.start) === startTime);
  if (!requestedSlot) {
    throw httpError(409, "Этот слот уже занят или недоступен.");
  }

  const validation = validateEvent(owner, storage.listEvents(link.ownerId), { start, end });
  if (!validation.ok) {
    throw httpError(409, validation.reason);
  }

  const status = owner.settings.booking.requireApproval ? "pending" : "confirmed";
  const booking = storage.createBooking({
    ownerId: link.ownerId,
    linkToken: link.token,
    name,
    comment,
    contact,
    date,
    startTime,
    endTime,
    duration,
    eventId: null,
    status
  });
  const event = storage.createEvent({
    ...createEventDraft({
      ownerId: link.ownerId,
      title: `Бронь: ${name}`,
      date,
      startTime,
      endTime: endDate === date ? endTime : timeStringFromDate(end),
      description: [comment, contact ? `Контакт: ${contact}` : ""].filter(Boolean).join("\n"),
      reminders: owner.settings.defaultReminders,
      category: "booking"
    }),
    end: end.toISOString(),
    status,
    source: "booking",
    bookingId: booking.id
  });
  storage.updateBooking(booking.id, { eventId: event.id });

  if (bot?.enabled && owner.settings.notifications.bookingRequests) {
    try {
      await bot.notifyBooking(storage.getBooking(booking.id), event);
    } catch (error) {
      console.error("Booking notification failed:", error.message);
    }
  }

  return {
    ok: true,
    bookingId: booking.id,
    status,
    message: status === "pending"
      ? "Заявка отправлена. Владелец календаря получит уведомление в Telegram."
      : "Время забронировано."
  };
}

function getActiveLink(storage, token) {
  const link = storage.getBookingLink(token);
  if (!link || !link.active) {
    throw httpError(404, "Ссылка бронирования не найдена.");
  }
  const owner = storage.getUser(link.ownerId);
  if (!owner) {
    throw httpError(404, "Владелец календаря не найден.");
  }
  return link;
}

function getAdminUser(storage, token) {
  const user = storage.getUserByAdminToken(token);
  if (!user) {
    throw httpError(404, "Админ-ссылка не найдена.");
  }
  return user;
}

function buildAdminPayload(storage, user, config) {
  const now = new Date();
  const rangeEnd = new Date(now);
  rangeEnd.setDate(rangeEnd.getDate() + 60);
  const occurrences = expandEventOccurrences(storage.listEvents(user.id), now, rangeEnd).slice(0, 50);
  const links = storage.listBookingLinks(user.id);

  return {
    user: {
      id: user.id,
      name: user.name,
      timezone: user.timezone,
      availability: user.availability,
      settings: user.settings,
      adminUrl: `${config.publicUrl}/admin/${user.adminToken}`
    },
    links: links.map((link) => ({
      token: link.token,
      title: link.title,
      defaultDuration: link.defaultDuration,
      stepMinutes: link.stepMinutes,
      active: link.active,
      url: `${config.publicUrl}/book/${link.token}`,
      icsUrl: `${config.publicUrl}/calendar/${link.token}.ics`
    })),
    events: occurrences.map(({ event, start, end }) => ({
      id: event.id,
      title: event.title,
      status: event.status ?? "confirmed",
      category: event.category ?? "personal",
      date: dateStringFromDate(start),
      startTime: timeStringFromDate(start),
      endTime: timeStringFromDate(end),
      range: formatRange(start, end)
    }))
  };
}

function updateAdminSettings(storage, user, body) {
  const availability = {};
  for (const day of [1, 2, 3, 4, 5, 6, 7]) {
    availability[day] = normalizeAvailabilityIntervals(String(body.availability?.[day] ?? ""));
  }

  const settings = {
    ...user.settings,
    defaultReminders: parseReminderCsv(body.defaultReminders),
    booking: {
      ...user.settings.booking,
      defaultDuration: clampNumber(body.booking?.defaultDuration, 5, 720, user.settings.booking.defaultDuration),
      stepMinutes: clampNumber(body.booking?.stepMinutes, 5, 120, user.settings.booking.stepMinutes),
      minNoticeMinutes: clampNumber(body.booking?.minNoticeMinutes, 0, 10080, user.settings.booking.minNoticeMinutes),
      horizonDays: clampNumber(body.booking?.horizonDays, 1, 365, user.settings.booking.horizonDays),
      requireApproval: Boolean(body.booking?.requireApproval)
    },
    notifications: {
      ...user.settings.notifications,
      eventReminders: Boolean(body.notifications?.eventReminders),
      bookingRequests: Boolean(body.notifications?.bookingRequests)
    }
  };

  storage.updateUser(user.id, {
    timezone: String(body.timezone ?? user.timezone).trim() || user.timezone,
    availability,
    settings
  });
}

function createAdminEvent(storage, user, body) {
  const title = String(body.title ?? "").trim();
  if (!title) {
    throw httpError(400, "Укажите название события.");
  }
  const date = parseDateInput(body.date);
  if (!date) {
    throw httpError(400, "Некорректная дата.");
  }

  const draft = createEventDraft({
    ownerId: user.id,
    title,
    date,
    startTime: normalizeTime(body.startTime),
    endTime: normalizeTime(body.endTime),
    description: String(body.description ?? ""),
    reminders: body.reminders ? parseReminderCsv(body.reminders) : user.settings.defaultReminders,
    category: body.category ?? "personal"
  });

  const validation = validateEvent(user, storage.listEvents(user.id), {
    start: new Date(draft.start),
    end: new Date(draft.end)
  });
  if (!validation.ok) {
    throw httpError(409, validation.reason);
  }

  storage.createEvent(draft);
}

function deleteAdminEvent(storage, user, eventId) {
  const event = storage.getEvent(eventId);
  if (!event || event.ownerId !== user.id) {
    throw httpError(404, "Событие не найдено.");
  }
  storage.deleteEvent(eventId);
}

function filterBookableSlots(slots, user) {
  const booking = user.settings?.booking ?? {};
  const minStart = new Date(Date.now() + Number(booking.minNoticeMinutes ?? 0) * 60000);
  const maxStart = new Date(Date.now() + Number(booking.horizonDays ?? 365) * 86400000);
  return slots.filter((slot) => slot.start >= minStart && slot.start <= maxStart);
}

function parseReminderCsv(value) {
  const text = String(value ?? "").trim();
  if (!text) {
    return [];
  }
  return text
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item >= 0)
    .slice(0, 8);
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(number)));
}

function renderHomePage(config) {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Calendar Booking Bot</title>
  <style>${baseCss()}</style>
</head>
<body>
  <main class="shell">
    <section class="home-hero">
      <p class="eyebrow">Calendar Booking Bot</p>
      <h1>Сервер календаря работает</h1>
      <p class="lead">Откройте Telegram-бота, нажмите «Настройка», задайте доступность и создайте ссылку для бронирования.</p>
    </section>
    <section class="home-grid">
      <article class="info-panel">
        <span class="panel-index">1</span>
        <h2>Настройка</h2>
        <p>В Telegram отправьте <code>/setup</code> и выберите готовый график или задайте свой.</p>
      </article>
      <article class="info-panel">
        <span class="panel-index">2</span>
        <h2>Ссылка</h2>
        <p>Команда <code>/booklink 60</code> создаст страницу записи на встречу длительностью 60 минут.</p>
      </article>
      <article class="info-panel">
        <span class="panel-index">3</span>
        <h2>Публичный адрес</h2>
        <p>Текущий адрес: <code>${escapeHtml(config.publicUrl)}</code></p>
      </article>
    </section>
  </main>
</body>
</html>`;
}

function renderAdminPage({ user, config }) {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Управление календарем</title>
  <style>${baseCss()}</style>
</head>
<body>
  <main class="admin-app">
    <header class="admin-top">
      <div>
        <p class="eyebrow">Личный календарь</p>
        <h1>Управление расписанием</h1>
        <p class="lead">Доступность, правила записи, уведомления, события и ссылки бронирования.</p>
      </div>
      <div class="admin-status">
        <span>Адрес сервера</span>
        <strong>${escapeHtml(config.publicUrl)}</strong>
      </div>
    </header>

    <section class="admin-grid">
      <form id="settingsForm" class="admin-panel">
        <div class="panel-heading">
          <div>
            <span class="step-label">Настройки</span>
            <h2>Доступность</h2>
          </div>
          <button type="submit">Сохранить</button>
        </div>
        <div class="availability-editor" id="availabilityEditor"></div>

        <div class="settings-row">
          <label>
            Часовой пояс
            <input id="timezone" name="timezone" value="${escapeHtml(user.timezone)}">
          </label>
          <label>
            Напоминания, минут до события
            <input id="defaultReminders" name="defaultReminders" placeholder="1440,180,60">
          </label>
        </div>

        <div class="settings-row">
          <label>
            Длительность по умолчанию, мин
            <input id="defaultDuration" type="number" min="5" step="5">
          </label>
          <label>
            Шаг слотов, мин
            <input id="stepMinutes" type="number" min="5" step="5">
          </label>
          <label>
            Минимум до записи, мин
            <input id="minNoticeMinutes" type="number" min="0" step="15">
          </label>
          <label>
            Горизонт записи, дней
            <input id="horizonDays" type="number" min="1" step="1">
          </label>
        </div>

        <div class="switch-row">
          <label class="check-line">
            <input id="requireApproval" type="checkbox">
            Брони требуют подтверждения
          </label>
          <label class="check-line">
            <input id="eventReminders" type="checkbox">
            Присылать напоминания о событиях
          </label>
          <label class="check-line">
            <input id="bookingRequests" type="checkbox">
            Уведомлять о новых бронях
          </label>
        </div>
        <p id="settingsResult" class="result"></p>
      </form>

      <section class="admin-panel">
        <div class="panel-heading">
          <div>
            <span class="step-label">Бронирование</span>
            <h2>Ссылки</h2>
          </div>
        </div>
        <form id="linkForm" class="compact-form">
          <label>
            Название
            <input id="linkTitle" placeholder="Консультация">
          </label>
          <label>
            Длительность, мин
            <input id="linkDuration" type="number" min="5" step="5">
          </label>
          <button type="submit">Создать ссылку</button>
        </form>
        <div id="linksList" class="link-list"></div>
      </section>

      <form id="eventForm" class="admin-panel">
        <div class="panel-heading">
          <div>
            <span class="step-label">Расписание</span>
            <h2>Новое событие</h2>
          </div>
          <button type="submit">Добавить</button>
        </div>
        <div class="settings-row">
          <label class="wide">
            Название
            <input id="eventTitle" required placeholder="Созвон с клиентом">
          </label>
          <label>
            Дата
            <input id="eventDate" type="date" value="${todayDateString()}" required>
          </label>
          <label>
            Начало
            <input id="eventStart" type="time" value="10:00" required>
          </label>
          <label>
            Конец
            <input id="eventEnd" type="time" value="11:00" required>
          </label>
          <label>
            Категория
            <select id="eventCategory">
              <option value="meeting">Встреча</option>
              <option value="call">Звонок</option>
              <option value="work">Работа</option>
              <option value="task">Задача</option>
              <option value="personal">Личное</option>
            </select>
          </label>
          <label class="wide">
            Описание
            <textarea id="eventDescription" rows="3"></textarea>
          </label>
        </div>
        <p id="eventResult" class="result"></p>
      </form>

      <section class="admin-panel">
        <div class="panel-heading">
          <div>
            <span class="step-label">Ближайшие 60 дней</span>
            <h2>События</h2>
          </div>
        </div>
        <div id="eventsList" class="events-list"></div>
      </section>
    </section>
  </main>

  <script>
    const adminToken = ${JSON.stringify(user.adminToken)};
    const weekdayLabels = {
      1: "Понедельник",
      2: "Вторник",
      3: "Среда",
      4: "Четверг",
      5: "Пятница",
      6: "Суббота",
      7: "Воскресенье"
    };
    let state = null;

    function availabilityToText(intervals) {
      return intervals.map((item) => \`\${item.start}-\${item.end}\`).join(", ");
    }

    async function requestJson(url, options = {}) {
      const response = await fetch(url, {
        ...options,
        headers: {
          "content-type": "application/json",
          ...(options.headers || {})
        }
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Ошибка запроса");
      }
      return data;
    }

    async function loadAdmin() {
      state = await requestJson(\`/api/admin/\${adminToken}\`);
      renderSettings();
      renderLinks();
      renderEvents();
    }

    function renderSettings() {
      const user = state.user;
      document.querySelector("#timezone").value = user.timezone;
      document.querySelector("#defaultReminders").value = user.settings.defaultReminders.join(",");
      document.querySelector("#defaultDuration").value = user.settings.booking.defaultDuration;
      document.querySelector("#stepMinutes").value = user.settings.booking.stepMinutes;
      document.querySelector("#minNoticeMinutes").value = user.settings.booking.minNoticeMinutes;
      document.querySelector("#horizonDays").value = user.settings.booking.horizonDays;
      document.querySelector("#requireApproval").checked = user.settings.booking.requireApproval;
      document.querySelector("#eventReminders").checked = user.settings.notifications.eventReminders;
      document.querySelector("#bookingRequests").checked = user.settings.notifications.bookingRequests;
      document.querySelector("#linkDuration").value = user.settings.booking.defaultDuration;

      document.querySelector("#availabilityEditor").innerHTML = [1, 2, 3, 4, 5, 6, 7].map((day) => \`
        <label class="availability-line">
          <span>\${weekdayLabels[day]}</span>
          <input data-day="\${day}" placeholder="выходной" value="\${availabilityToText(user.availability[day] || [])}">
        </label>
      \`).join("");
    }

    function renderLinks() {
      const links = state.links;
      const list = document.querySelector("#linksList");
      if (!links.length) {
        list.innerHTML = '<p class="empty-state">Ссылок пока нет.</p>';
        return;
      }
      list.innerHTML = links.map((link) => \`
        <div class="link-row">
          <div>
            <strong>\${link.title}</strong>
            <span>\${link.defaultDuration} мин, шаг \${link.stepMinutes} мин</span>
            <a href="\${link.url}" target="_blank" rel="noreferrer">\${link.url}</a>
          </div>
          <button type="button" data-copy="\${link.url}">Копировать</button>
        </div>
      \`).join("");
    }

    function renderEvents() {
      const events = state.events;
      const list = document.querySelector("#eventsList");
      if (!events.length) {
        list.innerHTML = '<p class="empty-state">Ближайших событий нет.</p>';
        return;
      }
      list.innerHTML = events.map((event) => \`
        <div class="event-row">
          <div>
            <strong>\${event.title}</strong>
            <span>\${event.date} · \${event.range} · \${event.category}</span>
          </div>
          <button type="button" data-delete-event="\${event.id}">Удалить</button>
        </div>
      \`).join("");
    }

    document.querySelector("#settingsForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = document.querySelector("#settingsResult");
      result.textContent = "Сохранение...";
      result.className = "result";
      const availability = {};
      document.querySelectorAll("[data-day]").forEach((input) => {
        availability[input.dataset.day] = input.value;
      });
      try {
        state = await requestJson(\`/api/admin/\${adminToken}/settings\`, {
          method: "POST",
          body: JSON.stringify({
            timezone: document.querySelector("#timezone").value,
            defaultReminders: document.querySelector("#defaultReminders").value,
            availability,
            booking: {
              defaultDuration: document.querySelector("#defaultDuration").value,
              stepMinutes: document.querySelector("#stepMinutes").value,
              minNoticeMinutes: document.querySelector("#minNoticeMinutes").value,
              horizonDays: document.querySelector("#horizonDays").value,
              requireApproval: document.querySelector("#requireApproval").checked
            },
            notifications: {
              eventReminders: document.querySelector("#eventReminders").checked,
              bookingRequests: document.querySelector("#bookingRequests").checked
            }
          })
        });
        renderSettings();
        renderLinks();
        result.textContent = "Настройки сохранены.";
        result.className = "result success";
      } catch (error) {
        result.textContent = error.message;
        result.className = "result error";
      }
    });

    document.querySelector("#linkForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        state = await requestJson(\`/api/admin/\${adminToken}/links\`, {
          method: "POST",
          body: JSON.stringify({
            title: document.querySelector("#linkTitle").value,
            defaultDuration: document.querySelector("#linkDuration").value,
            stepMinutes: document.querySelector("#stepMinutes").value
          })
        });
        document.querySelector("#linkTitle").value = "";
        renderLinks();
      } catch (error) {
        alert(error.message);
      }
    });

    document.querySelector("#eventForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = document.querySelector("#eventResult");
      result.textContent = "Добавление...";
      result.className = "result";
      try {
        state = await requestJson(\`/api/admin/\${adminToken}/events\`, {
          method: "POST",
          body: JSON.stringify({
            title: document.querySelector("#eventTitle").value,
            date: document.querySelector("#eventDate").value,
            startTime: document.querySelector("#eventStart").value,
            endTime: document.querySelector("#eventEnd").value,
            category: document.querySelector("#eventCategory").value,
            description: document.querySelector("#eventDescription").value
          })
        });
        document.querySelector("#eventForm").reset();
        document.querySelector("#eventDate").value = "${todayDateString()}";
        document.querySelector("#eventStart").value = "10:00";
        document.querySelector("#eventEnd").value = "11:00";
        renderEvents();
        result.textContent = "Событие добавлено.";
        result.className = "result success";
      } catch (error) {
        result.textContent = error.message;
        result.className = "result error";
      }
    });

    document.body.addEventListener("click", async (event) => {
      const copyButton = event.target.closest("[data-copy]");
      if (copyButton) {
        await navigator.clipboard.writeText(copyButton.dataset.copy);
        copyButton.textContent = "Скопировано";
        setTimeout(() => { copyButton.textContent = "Копировать"; }, 1200);
        return;
      }

      const deleteButton = event.target.closest("[data-delete-event]");
      if (deleteButton && confirm("Удалить событие?")) {
        state = await requestJson(\`/api/admin/\${adminToken}/events/\${deleteButton.dataset.deleteEvent}\`, {
          method: "DELETE"
        });
        renderEvents();
      }
    });

    loadAdmin().catch((error) => {
      document.body.innerHTML = \`<main class="shell"><p class="error">\${error.message}</p></main>\`;
    });
  </script>
</body>
</html>`;
}

function renderBookingPage({ link }) {
  const today = todayDateString();
  const durationOptions = [15, 30, 60, 120];
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(link.title)}</title>
  <style>${baseCss()}</style>
</head>
<body>
  <main class="booking-page">
    <section class="booking-hero">
      <p class="eyebrow">Запись на встречу</p>
      <h1>${escapeHtml(link.title)}</h1>
      <p class="lead">Выберите дату, длительность и свободное время. После отправки владелец календаря получит заявку в Telegram.</p>
    </section>

    <section class="booking-flow" aria-label="Форма бронирования">
      <section class="setup-panel" aria-label="Дата и длительность">
        <div class="section-title">
          <div>
            <span class="step-label">Шаг 1</span>
            <h2>Дата</h2>
          </div>
        </div>
        <input id="date" class="date-input" type="date" value="${today}">
        <div id="dayStrip" class="day-strip"></div>

        <div class="section-title section-spaced">
          <div>
            <span class="step-label">Шаг 2</span>
            <h2>Длительность</h2>
          </div>
        </div>
        <div class="duration-grid" id="durationGrid">
          ${durationOptions
            .map((value) => `<button type="button" class="duration-button${value === link.defaultDuration ? " active" : ""}" data-duration="${value}">${humanDuration(value)}</button>`)
            .join("")}
          <button type="button" class="duration-button" data-duration="custom">Другое</button>
        </div>
        <label id="customDurationWrap" class="custom-duration" hidden>
          Минуты
          <input id="customDuration" type="number" min="5" step="5" value="${link.defaultDuration}">
        </label>

        <div class="selected-summary">
          <span>Выбранное время</span>
          <strong id="selectedSummary">Слот пока не выбран</strong>
        </div>
      </section>

      <section class="slots-panel" aria-label="Свободные слоты">
        <div class="section-title">
          <div>
            <span class="step-label">Шаг 3</span>
            <h2>Время</h2>
          </div>
          <span id="slotMeta" class="slot-meta"></span>
        </div>
        <div id="slots" class="slots"></div>
      </section>
    </section>

    <form id="bookingForm" class="booking-form">
      <div class="section-title wide">
        <div>
          <span class="step-label">Шаг 4</span>
          <h2>Контакты</h2>
        </div>
      </div>
      <input type="hidden" id="selectedDate">
      <input type="hidden" id="selectedTime">
      <label>
        Имя
        <input id="name" name="name" autocomplete="name" placeholder="Иван" required>
      </label>
      <label>
        Контакт
        <input id="contact" name="contact" autocomplete="email" placeholder="@username, телефон или email">
      </label>
      <label class="wide">
        Комментарий
        <textarea id="comment" name="comment" rows="4" placeholder="Коротко о теме встречи"></textarea>
      </label>
      <button type="submit" id="submit" disabled>Отправить заявку</button>
      <p id="result" class="result" role="status"></p>
    </form>
  </main>

  <script>
    const token = ${JSON.stringify(link.token)};
    const defaultDuration = ${JSON.stringify(link.defaultDuration)};
    const dateInput = document.querySelector("#date");
    const dayStrip = document.querySelector("#dayStrip");
    const durationGrid = document.querySelector("#durationGrid");
    const customDurationWrap = document.querySelector("#customDurationWrap");
    const customDurationInput = document.querySelector("#customDuration");
    const slotsEl = document.querySelector("#slots");
    const slotMeta = document.querySelector("#slotMeta");
    const selectedDate = document.querySelector("#selectedDate");
    const selectedTime = document.querySelector("#selectedTime");
    const selectedSummary = document.querySelector("#selectedSummary");
    const submit = document.querySelector("#submit");
    const result = document.querySelector("#result");
    const nameInput = document.querySelector("#name");
    let selectedDuration = defaultDuration;
    let selectedSlot = null;

    function formatShortDay(value) {
      const date = new Date(\`\${value}T12:00:00\`);
      return new Intl.DateTimeFormat("ru-RU", { weekday: "short" }).format(date).replace(".", "");
    }

    function formatDayNumber(value) {
      const date = new Date(\`\${value}T12:00:00\`);
      return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" }).format(date).replace(".", "");
    }

    function formatLongDate(value) {
      const date = new Date(\`\${value}T12:00:00\`);
      return new Intl.DateTimeFormat("ru-RU", { weekday: "long", day: "numeric", month: "long" }).format(date);
    }

    function isoDate(date) {
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const day = String(date.getDate()).padStart(2, "0");
      return \`\${year}-\${month}-\${day}\`;
    }

    function duration() {
      return selectedDuration === "custom" ? Number(customDurationInput.value) : Number(selectedDuration);
    }

    function pluralSlots(count) {
      const last = count % 10;
      const lastTwo = count % 100;
      if (last === 1 && lastTwo !== 11) return "вариант";
      if ([2, 3, 4].includes(last) && ![12, 13, 14].includes(lastTwo)) return "варианта";
      return "вариантов";
    }

    function renderDayStrip() {
      const base = new Date();
      base.setHours(12, 0, 0, 0);
      const dates = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(base);
        date.setDate(base.getDate() + index);
        return isoDate(date);
      });

      dayStrip.innerHTML = dates.map((value) => \`
        <button type="button" class="day-button\${value === dateInput.value ? " active" : ""}" data-date="\${value}">
          <span>\${formatShortDay(value)}</span>
          <strong>\${formatDayNumber(value)}</strong>
        </button>
      \`).join("");
    }

    function setSelectedSlot(slot, button) {
      document.querySelectorAll(".slot.active").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      selectedSlot = slot;
      selectedDate.value = slot.date;
      selectedTime.value = slot.startTime;
      selectedSummary.textContent = \`\${formatLongDate(slot.date)}, \${slot.startTime}-\${slot.endTime}\`;
      updateSubmitState();
    }

    function clearSelectedSlot() {
      selectedSlot = null;
      selectedDate.value = "";
      selectedTime.value = "";
      selectedSummary.textContent = "Слот пока не выбран";
      updateSubmitState();
    }

    function updateSubmitState() {
      submit.disabled = !selectedSlot;
    }

    async function loadSlots(options = {}) {
      clearSelectedSlot();
      if (!options.keepResult) {
        result.textContent = "";
        result.className = "result";
      }
      slotsEl.innerHTML = '<div class="loading-row"><span></span><span></span><span></span></div>';
      slotMeta.textContent = "";
      renderDayStrip();

      const url = \`/api/booking-links/\${token}/slots?date=\${dateInput.value}&duration=\${duration()}\`;
      const response = await fetch(url);
      const data = await response.json();
      if (!response.ok) {
        slotsEl.innerHTML = \`<p class="empty-state error">\${data.error || "Ошибка загрузки"}</p>\`;
        return;
      }

      slotMeta.textContent = data.slots.length ? \`\${data.slots.length} \${pluralSlots(data.slots.length)}\` : data.durationLabel;
      if (!data.slots.length) {
        slotsEl.innerHTML = '<p class="empty-state">На выбранную дату нет подходящих слотов.</p>';
        return;
      }

      slotsEl.innerHTML = data.slots.map((slot, index) => \`
        <button type="button" class="slot" data-index="\${index}">
          <span>\${slot.startTime}-\${slot.endTime}</span>
          <small>\${formatLongDate(slot.date)}</small>
        </button>
      \`).join("");

      document.querySelectorAll(".slot").forEach((button) => {
        button.addEventListener("click", () => {
          setSelectedSlot(data.slots[Number(button.dataset.index)], button);
        });
      });
    }

    dayStrip.addEventListener("click", (event) => {
      const button = event.target.closest(".day-button");
      if (!button) return;
      dateInput.value = button.dataset.date;
      loadSlots();
    });

    dateInput.addEventListener("change", loadSlots);

    durationGrid.addEventListener("click", (event) => {
      const button = event.target.closest(".duration-button");
      if (!button) return;
      document.querySelectorAll(".duration-button.active").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      selectedDuration = button.dataset.duration;
      customDurationWrap.hidden = selectedDuration !== "custom";
      loadSlots();
    });

    customDurationInput.addEventListener("change", loadSlots);
    nameInput.addEventListener("input", updateSubmitState);

    document.querySelector("#bookingForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!selectedSlot) return;
      submit.disabled = true;
      result.textContent = "Отправка заявки...";
      result.className = "result";

      const response = await fetch("/api/bookings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          date: selectedDate.value,
          startTime: selectedTime.value,
          duration: duration(),
          name: nameInput.value,
          contact: document.querySelector("#contact").value,
          comment: document.querySelector("#comment").value
        })
      });
      const data = await response.json();
      if (!response.ok) {
        result.textContent = data.error || "Не удалось отправить заявку.";
        result.className = "result error";
        updateSubmitState();
        await loadSlots({ keepResult: true });
        return;
      }

      result.textContent = data.message;
      result.className = "result success";
      document.querySelector("#bookingForm").reset();
      await loadSlots({ keepResult: true });
    });

    renderDayStrip();
    loadSlots();
  </script>
</body>
</html>`;
}

function baseCss() {
  return `
    :root {
      color-scheme: light;
      --bg: #f7f8fa;
      --text: #20262b;
      --muted: #66737d;
      --soft: #eef2f4;
      --line: #d8e0e5;
      --panel: #ffffff;
      --accent: #0f766e;
      --accent-strong: #115e59;
      --blue: #2457a7;
      --warn: #b42318;
      --ok: #16703c;
      --shadow: 0 18px 45px rgba(32, 38, 43, 0.08);
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
    }
    .shell, .booking-page, .admin-app {
      width: min(1120px, calc(100vw - 32px));
      margin: 0 auto;
      padding: 34px 0 48px;
    }
    .home-hero, .booking-hero {
      padding: 20px 0 26px;
      border-bottom: 1px solid var(--line);
    }
    .eyebrow {
      margin: 0 0 8px;
      color: var(--accent);
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0;
      text-transform: uppercase;
    }
    h1 {
      max-width: 780px;
      margin: 0;
      font-size: clamp(34px, 6vw, 58px);
      line-height: 1.04;
      letter-spacing: 0;
    }
    h2 {
      margin: 0;
      font-size: 20px;
      line-height: 1.2;
      letter-spacing: 0;
    }
    p {
      line-height: 1.55;
    }
    .lead {
      max-width: 720px;
      margin: 14px 0 0;
      color: var(--muted);
      font-size: 17px;
    }
    code {
      padding: 2px 6px;
      border: 1px solid var(--line);
      border-radius: 6px;
      background: #fff;
      color: var(--blue);
    }
    .home-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
      padding-top: 24px;
    }
    .admin-top {
      display: flex;
      align-items: end;
      justify-content: space-between;
      gap: 24px;
      padding: 20px 0 24px;
      border-bottom: 1px solid var(--line);
    }
    .admin-status {
      display: grid;
      gap: 5px;
      min-width: 240px;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--panel);
    }
    .admin-status span {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
    }
    .admin-status strong {
      overflow-wrap: anywhere;
      color: var(--blue);
      font-size: 14px;
    }
    .admin-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.65fr);
      gap: 18px;
      align-items: start;
      padding-top: 22px;
    }
    .info-panel, .setup-panel, .slots-panel, .booking-form, .admin-panel {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--panel);
      box-shadow: var(--shadow);
    }
    .info-panel {
      padding: 20px;
    }
    .admin-panel {
      padding: 18px;
    }
    .panel-heading {
      display: flex;
      align-items: end;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 16px;
    }
    .availability-editor {
      display: grid;
      gap: 8px;
      margin-bottom: 16px;
    }
    .availability-line {
      grid-template-columns: minmax(120px, 160px) minmax(0, 1fr);
      align-items: center;
    }
    .availability-line span {
      color: var(--text);
      font-weight: 800;
    }
    .settings-row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-top: 12px;
    }
    .settings-row label:not(.wide) {
      min-width: 0;
    }
    .switch-row {
      display: grid;
      gap: 8px;
      margin-top: 16px;
    }
    .check-line {
      display: flex;
      align-items: center;
      gap: 9px;
      color: var(--text);
      font-weight: 700;
    }
    .check-line input {
      width: 18px;
      min-height: 18px;
    }
    .compact-form {
      display: grid;
      gap: 12px;
      margin-bottom: 16px;
    }
    .link-list, .events-list {
      display: grid;
      gap: 10px;
    }
    .link-row, .event-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #fff;
    }
    .link-row div, .event-row div {
      display: grid;
      gap: 4px;
      min-width: 0;
    }
    .link-row strong, .event-row strong {
      overflow-wrap: anywhere;
    }
    .link-row span, .event-row span {
      color: var(--muted);
      font-size: 13px;
      font-weight: 700;
    }
    .link-row a {
      overflow-wrap: anywhere;
      color: var(--blue);
      font-size: 13px;
      font-weight: 700;
      text-decoration: none;
    }
    .info-panel p {
      margin: 10px 0 0;
      color: var(--muted);
    }
    .panel-index {
      display: inline-grid;
      place-items: center;
      width: 28px;
      height: 28px;
      margin-bottom: 14px;
      border-radius: 999px;
      background: var(--soft);
      color: var(--accent);
      font-size: 13px;
      font-weight: 900;
    }
    .booking-flow {
      display: grid;
      grid-template-columns: minmax(280px, 360px) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
      padding: 22px 0 18px;
    }
    .setup-panel, .slots-panel, .booking-form {
      padding: 20px;
    }
    .section-title {
      display: flex;
      align-items: end;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 14px;
    }
    .section-spaced {
      margin-top: 24px;
    }
    .step-label {
      display: block;
      margin-bottom: 4px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0;
      text-transform: uppercase;
    }
    .slot-meta {
      color: var(--muted);
      font-size: 14px;
      font-weight: 800;
      white-space: nowrap;
    }
    label {
      display: grid;
      gap: 7px;
      color: var(--muted);
      font-size: 14px;
      font-weight: 700;
    }
    input, textarea, select {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #fff;
      color: var(--text);
      font: inherit;
      padding: 12px 13px;
      min-height: 46px;
      outline: none;
    }
    input:focus, textarea:focus, select:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.12);
    }
    textarea {
      resize: vertical;
    }
    .date-input {
      margin-bottom: 12px;
    }
    .day-strip, .duration-grid {
      display: grid;
      gap: 8px;
    }
    .day-strip {
      grid-template-columns: repeat(7, minmax(0, 1fr));
    }
    .duration-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .day-button, .duration-button, .slot {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #fff;
      color: var(--text);
      cursor: pointer;
      font: inherit;
      text-align: left;
      transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
    }
    .day-button {
      display: grid;
      justify-items: center;
      min-height: 62px;
      padding: 9px 4px;
      text-align: center;
    }
    .day-button span {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
    }
    .day-button strong {
      margin-top: 4px;
      font-size: 13px;
      line-height: 1.15;
    }
    .duration-button {
      min-height: 44px;
      padding: 10px 12px;
      font-weight: 800;
      text-align: center;
    }
    .day-button:hover, .duration-button:hover, .slot:hover,
    .day-button.active, .duration-button.active, .slot.active {
      border-color: var(--accent);
      background: #f2fbf9;
      box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.12);
    }
    .custom-duration {
      margin-top: 12px;
    }
    .selected-summary {
      margin-top: 20px;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--soft);
    }
    .selected-summary span {
      display: block;
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
    }
    .selected-summary strong {
      display: block;
      margin-top: 5px;
      line-height: 1.35;
    }
    .slots {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 10px;
      min-height: 160px;
    }
    .slot {
      display: grid;
      align-content: center;
      gap: 5px;
      min-height: 76px;
      padding: 12px;
    }
    .slot span {
      font-size: 18px;
      font-weight: 900;
    }
    .slot small {
      color: var(--muted);
      font-weight: 700;
      line-height: 1.3;
    }
    .booking-form {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr)) 220px;
      gap: 16px;
      align-items: end;
    }
    .wide {
      grid-column: 1 / -1;
    }
    button[type="submit"], .link-row button, .event-row button {
      min-height: 48px;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: #fff;
      cursor: pointer;
      font: inherit;
      font-weight: 900;
      padding: 0 18px;
    }
    .link-row button, .event-row button {
      min-height: 38px;
      background: var(--soft);
      color: var(--text);
      white-space: nowrap;
    }
    .event-row button {
      color: var(--warn);
    }
    button[type="submit"]:disabled {
      cursor: not-allowed;
      opacity: 0.48;
    }
    button[type="submit"]:not(:disabled):hover {
      background: var(--accent-strong);
    }
    .result {
      min-height: 24px;
      margin: 0;
      color: var(--muted);
      font-weight: 700;
    }
    .empty-state {
      grid-column: 1 / -1;
      margin: 0;
      padding: 22px;
      border: 1px dashed var(--line);
      border-radius: 8px;
      color: var(--muted);
      background: #fff;
    }
    .error {
      color: var(--warn);
    }
    .success {
      color: var(--ok);
    }
    .loading-row {
      grid-column: 1 / -1;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }
    .loading-row span {
      min-height: 76px;
      border-radius: 8px;
      background: linear-gradient(90deg, #edf1f3, #f8fafb, #edf1f3);
      background-size: 200% 100%;
      animation: pulse 1.1s linear infinite;
    }
    @keyframes pulse {
      from { background-position: 0 0; }
      to { background-position: -200% 0; }
    }
    @media (max-width: 860px) {
      .shell, .booking-page, .admin-app {
        width: min(100vw - 24px, 1120px);
        padding: 24px 0 36px;
      }
      .home-grid, .booking-flow, .booking-form, .admin-grid, .settings-row {
        grid-template-columns: 1fr;
      }
      .admin-top, .panel-heading, .link-row, .event-row {
        align-items: flex-start;
        flex-direction: column;
      }
      .admin-status {
        width: 100%;
      }
      .availability-line {
        grid-template-columns: 1fr;
      }
      .booking-form {
        align-items: stretch;
      }
      .day-strip {
        grid-template-columns: repeat(4, minmax(0, 1fr));
      }
      .loading-row {
        grid-template-columns: 1fr;
      }
    }
    @media (max-width: 460px) {
      .day-strip, .duration-grid, .slots {
        grid-template-columns: 1fr 1fr;
      }
      .section-title {
        align-items: flex-start;
        flex-direction: column;
      }
      .slot-meta {
        white-space: normal;
      }
    }
  `;
}

function renderIcs(storage, link) {
  const now = new Date();
  const rangeStart = new Date(now);
  rangeStart.setDate(rangeStart.getDate() - 30);
  const rangeEnd = new Date(now);
  rangeEnd.setDate(rangeEnd.getDate() + 365);
  const events = expandEventOccurrences(storage.listEvents(link.ownerId), rangeStart, rangeEnd);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Telegram Calendar Booking Bot//RU",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH"
  ];

  for (const occurrence of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${occurrence.event.id}-${occurrence.start.toISOString()}@telegram-calendar-bot`,
      `DTSTAMP:${icsDate(now)}`,
      `DTSTART:${icsDate(occurrence.start)}`,
      `DTEND:${icsDate(occurrence.end)}`,
      `SUMMARY:${icsEscape(occurrence.event.title)}`,
      `DESCRIPTION:${icsEscape(occurrence.event.description ?? "")}`,
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}

function icsDate(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function icsEscape(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function sendHtml(response, html, statusCode = 200) {
  response.writeHead(statusCode, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}

function sendIcs(response, ics) {
  response.writeHead(200, {
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": "inline; filename=calendar.ics"
  });
  response.end(ics);
}

function sendJson(response, payload, statusCode = 200) {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(httpError(413, "Слишком большой запрос."));
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(httpError(400, "Некорректный JSON."));
      }
    });
    request.on("error", reject);
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
