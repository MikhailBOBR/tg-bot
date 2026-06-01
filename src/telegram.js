import {
  createEventDraft,
  expandEventOccurrences,
  normalizeAvailabilityIntervals,
  renderFreeWindows,
  renderSchedule,
  validateEvent
} from "./calendar.js";
import {
  dateRangeLabel,
  dateStringFromDate,
  formatDateOnlyShort,
  formatRange,
  formatDateTimeRu,
  humanDuration,
  parseDateInput,
  todayDateString
} from "./time.js";
import {
  parseDurationMinutes,
  parsePipeEvent,
  parseQuickEvent,
  parseWeekday,
  parseWeekdays,
  weekdayName
} from "./parser.js";

export class TelegramBot {
  constructor(config, storage) {
    this.config = config;
    this.storage = storage;
    this.token = config.botToken;
    this.apiBase = this.token ? `https://api.telegram.org/bot${this.token}` : "";
    this.offset = 0;
    this.stopped = false;
  }

  get enabled() {
    return Boolean(this.token);
  }

  async startPolling() {
    if (!this.enabled) {
      console.log("BOT_TOKEN is empty: Telegram polling is disabled.");
      return;
    }

    await this.setCommands();
    console.log("Telegram polling started.");
    while (!this.stopped) {
      try {
        const updates = await this.request("getUpdates", {
          offset: this.offset,
          timeout: this.config.pollingTimeoutSeconds,
          allowed_updates: ["message", "callback_query"]
        });

        for (const update of updates) {
          this.offset = update.update_id + 1;
          await this.handleUpdate(update);
        }
      } catch (error) {
        console.error("Telegram polling error:", error.message);
        await wait(3000);
      }
    }
  }

  stop() {
    this.stopped = true;
  }

  async request(method, payload = {}) {
    const response = await fetch(`${this.apiBase}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!data.ok) {
      throw new Error(data.description ?? `Telegram API error: ${method}`);
    }
    return data.result;
  }

  async sendMessage(chatId, text, extra = {}) {
    if (!this.enabled) {
      console.log(`[Telegram disabled] ${chatId}: ${text}`);
      return null;
    }

    const chunks = splitTelegramText(text);
    let result = null;
    for (let index = 0; index < chunks.length; index += 1) {
      result = await this.request("sendMessage", {
        chat_id: chatId,
        text: chunks[index],
        disable_web_page_preview: true,
        ...(index === 0 ? extra : {})
      });
    }
    return result;
  }

  async answerCallbackQuery(callbackQueryId, text = "") {
    if (!this.enabled) {
      return;
    }
    await this.request("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text
    });
  }

  async setCommands() {
    await this.request("setMyCommands", {
      commands: [
        { command: "menu", description: "Открыть главное меню" },
        { command: "admin", description: "Личная панель управления" },
        { command: "setup", description: "Быстрая настройка" },
        { command: "today", description: "Расписание на сегодня" },
        { command: "tomorrow", description: "Расписание на завтра" },
        { command: "week", description: "Расписание на неделю" },
        { command: "free", description: "Свободные окна" },
        { command: "add", description: "Добавить событие" },
        { command: "booklink", description: "Создать ссылку бронирования" },
        { command: "availability", description: "Настроить доступность" },
        { command: "events", description: "Ближайшие события" },
        { command: "help", description: "Помощь" }
      ]
    });
  }

  async handleUpdate(update) {
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }

    if (update.message?.text) {
      await this.handleMessage(update.message);
    }
  }

  async handleMessage(message) {
    const chatId = String(message.chat.id);
    if (!this.isAllowed(chatId)) {
      await this.sendMessage(chatId, "Этот бот настроен как личный календарь владельца.");
      return;
    }

    const user = this.storage.ensureUser(chatId, {
      name: message.from?.first_name ?? message.chat?.first_name ?? ""
    });
    const text = message.text.trim();
    const command = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : null;
    const args = command ? text.slice(command.length).trim() : text;

    try {
      if (!command && (await this.handleKeyboardText(chatId, user, text))) {
        return;
      }

      switch (command) {
        case "/start":
          await this.sendStart(chatId);
          break;
        case "/menu":
          await this.sendMenu(chatId, user);
          break;
        case "/admin":
          await this.handleAdmin(chatId, user);
          break;
        case "/setup":
        case "/settings":
          await this.sendSettings(chatId, user);
          break;
        case "/help":
          await this.sendHelp(chatId);
          break;
        case "/today":
          await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString()));
          break;
        case "/tomorrow":
          await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString(1)));
          break;
        case "/week":
          await this.handleWeek(chatId, user);
          break;
        case "/free":
          await this.handleFree(chatId, user, args);
          break;
        case "/add":
          await this.handleAdd(chatId, user, args);
          break;
        case "/quick":
          await this.handleQuick(chatId, user, args);
          break;
        case "/repeat":
          await this.handleRepeat(chatId, user, args);
          break;
        case "/availability":
          await this.handleAvailability(chatId, user, args);
          break;
        case "/booklink":
          await this.handleBookLink(chatId, args);
          break;
        case "/links":
          await this.handleLinks(chatId);
          break;
        case "/ics":
          await this.handleIcs(chatId);
          break;
        case "/events":
          await this.handleEvents(chatId);
          break;
        case "/delete":
          await this.handleDelete(chatId, args);
          break;
        default:
          if (command) {
            await this.sendMessage(chatId, "Не знаю такую команду. Напишите /help.");
          } else {
            await this.handleQuick(chatId, user, text);
          }
      }
    } catch (error) {
      await this.sendMessage(chatId, `Не получилось: ${error.message}`);
    }
  }

  async handleCallback(query) {
    const chatId = String(query.message.chat.id);
    const data = query.data ?? "";
    const user = this.storage.ensureUser(chatId);

    try {
      if (data === "main:today") {
        await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString()));
      } else if (data === "main:tomorrow") {
        await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString(1)));
      } else if (data === "main:free") {
        await this.sendMessage(chatId, renderFreeWindows(user, this.storage.listEvents(chatId), todayDateString()));
      } else if (data === "main:link") {
        await this.handleBookLink(chatId, "60");
      } else if (data === "main:week") {
        await this.handleWeek(chatId, user);
      } else if (data === "main:events") {
        await this.handleEvents(chatId);
      } else if (data === "main:settings") {
        await this.sendSettings(chatId, user);
      } else if (data === "main:admin") {
        await this.handleAdmin(chatId, user);
      } else if (data === "main:help") {
        await this.sendHelp(chatId);
      } else if (data === "main:availability") {
        await this.sendAvailability(chatId, user);
      } else if (data.startsWith("setup:")) {
        await this.handleSetupCallback(chatId, user, data);
      } else if (data.startsWith("booking:")) {
        await this.handleBookingCallback(chatId, data);
      }
      await this.answerCallbackQuery(query.id);
    } catch (error) {
      await this.answerCallbackQuery(query.id, error.message);
    }
  }

  async sendStart(chatId) {
    await this.sendMessage(
      chatId,
      [
        "Календарь запущен.",
        "Откройте панель управления, задайте доступность и создайте ссылку для записи."
      ].join("\n"),
      { reply_markup: mainReplyKeyboard() }
    );
    await this.sendMenu(chatId, this.storage.ensureUser(chatId));
  }

  async sendMenu(chatId, user) {
    await this.sendMessage(
      chatId,
      [
        "Главное меню",
        "",
        "Быстрое добавление: «Завтра в 15:00 встреча с Никитой на час»."
      ].join("\n"),
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Сегодня", callback_data: "main:today" },
              { text: "Завтра", callback_data: "main:tomorrow" }
            ],
            [
              { text: "Неделя", callback_data: "main:week" },
              { text: "Ближайшие события", callback_data: "main:events" }
            ],
            [
              { text: "Свободные окна", callback_data: "main:free" },
              { text: "Ссылка на бронь", callback_data: "main:link" }
            ],
            [
              { text: "Панель управления", callback_data: "main:admin" },
              { text: "Помощь", callback_data: "main:help" }
            ]
          ]
        }
      }
    );
  }

  async sendHelp(chatId) {
    await this.sendMessage(
      chatId,
      [
        "Как пользоваться",
        "",
        "/admin - панель управления",
        "/today - сегодня",
        "/week - неделя",
        "/free завтра 60 - свободные слоты на час",
        "/booklink 60 - создать ссылку записи",
        "",
        "Добавление события текстом:",
        "Завтра в 15:00 встреча с Никитой на час, напомни за 30 минут",
        "",
        "Точный формат:",
        "/add Название | 2026-06-05 | 14:30 | 15:30 | описание | remind 60,10",
        "",
        "Доступность:",
        "/availability weekdays 10:00-18:00",
        "/availability set вт 12:00-20:00",
        "/availability off ср"
      ].join("\n")
    );
  }

  async sendSettings(chatId, user) {
    await this.sendMessage(
      chatId,
      [
        "Быстрая настройка",
        "",
        "Текущая доступность:",
        formatAvailability(user),
        "",
        "Для полного управления используйте /admin."
      ].join("\n"),
      { reply_markup: settingsKeyboard() }
    );
  }

  async handleAdmin(chatId, user) {
    const url = `${this.config.publicUrl}/admin/${user.adminToken}`;
    const localWarning = this.config.publicUrl.includes("localhost") || this.config.publicUrl.includes("127.0.0.1")
      ? "\nСейчас адрес локальный. Панель откроется на этом компьютере. Для доступа извне настройте PUBLIC_URL."
      : "";
    await this.sendMessage(
      chatId,
      [
        "Панель управления:",
        url,
        "",
        "Ссылка приватная. Не отправляйте ее клиентам.",
        localWarning
      ].filter(Boolean).join("\n")
    );
  }

  async sendAvailability(chatId, user) {
    await this.sendMessage(
      chatId,
      [
        "Доступное время",
        "",
        formatAvailability(user),
        "",
        "Примеры:",
        "/availability weekdays 10:00-18:00",
        "/availability set чт 09:00-17:00",
        "/availability set вт 20:00-08:00",
        "/availability off ср"
      ].join("\n"),
      { reply_markup: settingsKeyboard() }
    );
  }

  async handleKeyboardText(chatId, user, text) {
    const normalized = text.trim().toLowerCase();
    if (["меню", "главное меню"].includes(normalized)) {
      await this.sendMenu(chatId, user);
      return true;
    }
    if (["панель управления", "админ", "админка"].includes(normalized)) {
      await this.handleAdmin(chatId, user);
      return true;
    }
    if (normalized === "сегодня") {
      await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString()));
      return true;
    }
    if (normalized === "завтра") {
      await this.sendMessage(chatId, renderSchedule(user, this.storage.listEvents(chatId), todayDateString(1)));
      return true;
    }
    if (normalized === "неделя") {
      await this.handleWeek(chatId, user);
      return true;
    }
    if (["свободно", "свободные окна"].includes(normalized)) {
      await this.sendMessage(chatId, renderFreeWindows(user, this.storage.listEvents(chatId), todayDateString()));
      return true;
    }
    if (["ссылка брони", "ссылка на бронь"].includes(normalized)) {
      await this.handleBookLink(chatId, "60");
      return true;
    }
    if (["настройка", "настройки"].includes(normalized)) {
      await this.sendSettings(chatId, user);
      return true;
    }
    if (normalized === "помощь") {
      await this.sendHelp(chatId);
      return true;
    }
    return false;
  }

  async handleSetupCallback(chatId, user, data) {
    const action = data.split(":")[1];
    if (action === "weekdays_10_18") {
      await this.applyWeekdayAvailability(chatId, "10:00-18:00");
    } else if (action === "weekdays_9_18") {
      await this.applyWeekdayAvailability(chatId, "09:00-18:00");
    } else if (action === "night") {
      await this.applyWeekdayAvailability(chatId, "20:00-08:00");
    } else if (action === "weekends_off") {
      const availability = structuredClone(user.availability);
      availability[6] = [];
      availability[7] = [];
      this.storage.updateUser(chatId, { availability });
    } else if (action === "link_30") {
      await this.handleBookLink(chatId, "30");
      return;
    } else if (action === "link_60") {
      await this.handleBookLink(chatId, "60");
      return;
    } else if (action === "show_availability") {
      await this.sendAvailability(chatId, user);
      return;
    }

    const updated = this.storage.ensureUser(chatId);
    await this.sendMessage(chatId, `Готово.\n\n${formatAvailability(updated)}`, {
      reply_markup: settingsKeyboard()
    });
  }

  async applyWeekdayAvailability(chatId, intervalText) {
    const user = this.storage.ensureUser(chatId);
    const intervals = normalizeAvailabilityIntervals(intervalText);
    const availability = structuredClone(user.availability);
    for (const day of [1, 2, 3, 4, 5]) {
      availability[day] = intervals;
    }
    this.storage.updateUser(chatId, { availability });
  }

  async handleAdd(chatId, user, args) {
    if (!args) {
      await this.sendMessage(chatId, "Формат: /add Название | дата | начало | конец | описание | remind 60,10");
      return;
    }

    const parsed = args.includes("|") ? parsePipeEvent(args) : parseQuickEvent(args);
    if (parsed.ok === false) {
      throw new Error("Не удалось распознать событие. Попробуйте формат с символом |.");
    }
    const event = await this.createValidatedEvent(chatId, user, parsed);
    await this.sendMessage(chatId, formatEventCreated(event));
  }

  async handleQuick(chatId, user, args) {
    if (!args) {
      await this.sendMessage(chatId, "Напишите событие обычным текстом, например: Завтра в 15:00 встреча на час.");
      return;
    }
    const parsed = parseQuickEvent(args);
    if (!parsed.ok) {
      await this.sendMessage(chatId, "Я не смог уверенно найти дату и время. Пример: Завтра в 15:00 встреча с Никитой на час.");
      return;
    }
    const event = await this.createValidatedEvent(chatId, user, parsed);
    await this.sendMessage(chatId, formatEventCreated(event));
  }

  async createValidatedEvent(chatId, user, parsed, recurrence = null) {
    const draft = createEventDraft({
      ownerId: chatId,
      title: parsed.title,
      date: parsed.date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      description: parsed.description ?? "",
      reminders: parsed.reminders?.length ? parsed.reminders : user.settings.defaultReminders,
      category: parsed.category ?? "personal",
      recurrence
    });
    const validation = validateEvent(user, this.storage.listEvents(chatId), {
      start: new Date(draft.start),
      end: new Date(draft.end)
    });
    if (!validation.ok) {
      throw new Error(validation.reason);
    }
    return this.storage.createEvent(draft);
  }

  async handleRepeat(chatId, user, args) {
    const parts = args.split("|").map((part) => part.trim()).filter(Boolean);
    if (parts.length < 5) {
      await this.sendMessage(chatId, "Формат: /repeat mon,wed | Тренировка | 2026-06-03 | 19:00 | 20:00 | описание | remind 60");
      return;
    }

    const [rawRule, title, rawDate, rawStart, rawEnd, description = "", rawReminders = ""] = parts;
    const date = parseDateInput(rawDate);
    if (!date) {
      throw new Error("Не удалось распознать дату начала повтора.");
    }

    const rule = rawRule.toLowerCase();
    let recurrence = null;
    if (["daily", "каждый день", "ежедневно"].includes(rule)) {
      recurrence = { frequency: "daily" };
    } else if (["weekly", "каждую неделю", "еженедельно"].includes(rule)) {
      recurrence = { frequency: "weekly" };
    } else if (["monthly", "каждый месяц", "ежемесячно"].includes(rule)) {
      recurrence = { frequency: "monthly" };
    } else {
      const weekdays = parseWeekdays(rule);
      if (!weekdays.length) {
        throw new Error("Не удалось распознать правило повтора.");
      }
      recurrence = { frequency: "weekly", weekdays };
    }

    const event = await this.createValidatedEvent(
      chatId,
      user,
      {
        title,
        date,
        startTime: rawStart,
        endTime: rawEnd,
        description,
        reminders: rawReminders ? rawReminders.replace(/^remind\s*/i, "").split(",").map((item) => parseDurationMinutes(item.trim())) : [],
        category: "personal"
      },
      recurrence
    );
    await this.sendMessage(chatId, `${formatEventCreated(event)}\nПовтор: ${formatRecurrence(recurrence)}`);
  }

  async handleFree(chatId, user, args) {
    const { date, duration } = parseDateAndDuration(args);
    await this.sendMessage(chatId, renderFreeWindows(user, this.storage.listEvents(chatId), date, duration));
  }

  async handleWeek(chatId, user) {
    const events = this.storage.listEvents(chatId);
    const lines = [];
    for (let day = 0; day < 7; day += 1) {
      lines.push(renderSchedule(user, events, todayDateString(day)));
    }
    await this.sendMessage(chatId, lines.join("\n\n"));
  }

  async handleAvailability(chatId, user, args) {
    if (!args) {
      await this.sendAvailability(chatId, user);
      return;
    }

    const setMatch = args.match(/^set\s+(\S+)\s+(.+)$/i);
    const offMatch = args.match(/^off\s+(\S+)$/i);
    const weekdaysMatch = args.match(/^(?:weekdays|будни)\s+(.+)$/i);

    const availability = structuredClone(user.availability);
    if (setMatch) {
      const day = parseWeekday(setMatch[1]);
      if (!day) {
        throw new Error("Не понял день недели.");
      }
      availability[day] = normalizeAvailabilityIntervals(setMatch[2]);
    } else if (offMatch) {
      const day = parseWeekday(offMatch[1]);
      if (!day) {
        throw new Error("Не понял день недели.");
      }
      availability[day] = [];
    } else if (weekdaysMatch) {
      const intervals = normalizeAvailabilityIntervals(weekdaysMatch[1]);
      for (const day of [1, 2, 3, 4, 5]) {
        availability[day] = intervals;
      }
    } else {
      throw new Error("Формат: /availability set пн 10:00-18:00 или /availability off ср.");
    }

    const updated = this.storage.updateUser(chatId, { availability });
    await this.sendMessage(chatId, `Доступность обновлена.\n\n${formatAvailability(updated)}`, {
      reply_markup: settingsKeyboard()
    });
  }

  async handleBookLink(chatId, args) {
    const user = this.storage.ensureUser(chatId);
    const duration = args ? parseDurationMinutes(args) : user.settings.booking.defaultDuration;
    const link = this.storage.createBookingLink(chatId, { defaultDuration: duration });
    const localWarning = this.config.publicUrl.includes("localhost") || this.config.publicUrl.includes("127.0.0.1")
      ? "\nСейчас PUBLIC_URL локальный. Такая ссылка откроется только на вашем компьютере. Для других людей укажите публичный адрес в .env."
      : "";
    await this.sendMessage(
      chatId,
      [
        `Ссылка для бронирования на ${humanDuration(duration)}:`,
        `${this.config.publicUrl}/book/${link.token}`,
        "",
        "Эту ссылку можно отправить клиенту.",
        localWarning,
        "",
        "ICS-feed для календаря:",
        `${this.config.publicUrl}/calendar/${link.token}.ics`
      ].filter(Boolean).join("\n")
    );
  }

  async handleLinks(chatId) {
    const links = this.storage.listBookingLinks(chatId);
    if (!links.length) {
      await this.sendMessage(chatId, "Ссылок пока нет. Создать: /booklink 60");
      return;
    }

    await this.sendMessage(
      chatId,
      links
        .map((link) => `${link.active ? "Активна" : "Выключена"} · ${humanDuration(link.defaultDuration)} · ${this.config.publicUrl}/book/${link.token}`)
        .join("\n")
    );
  }

  async handleIcs(chatId) {
    let [link] = this.storage.listBookingLinks(chatId);
    if (!link) {
      link = this.storage.createBookingLink(chatId, { defaultDuration: 60 });
    }
    await this.sendMessage(chatId, `${this.config.publicUrl}/calendar/${link.token}.ics`);
  }

  async handleEvents(chatId) {
    const now = new Date();
    const end = new Date(now);
    end.setDate(end.getDate() + 30);
    const occurrences = expandEventOccurrences(this.storage.listEvents(chatId), now, end).slice(0, 30);
    if (!occurrences.length) {
      await this.sendMessage(chatId, "В ближайшие 30 дней событий нет.");
      return;
    }

    await this.sendMessage(
      chatId,
      occurrences
        .map(({ event, start, end: eventEnd }) => `${event.id} · ${formatDateOnlyShort(start)} ${formatRange(start, eventEnd)} — ${event.title}`)
        .join("\n")
    );
  }

  async handleDelete(chatId, args) {
    const eventId = args.trim();
    if (!eventId) {
      await this.sendMessage(chatId, "Формат: /delete evt_...");
      return;
    }

    const event = this.storage.getEvent(eventId);
    if (!event || event.ownerId !== chatId) {
      await this.sendMessage(chatId, "Событие не найдено.");
      return;
    }

    this.storage.deleteEvent(eventId);
    await this.sendMessage(chatId, `Удалено: ${event.title}`);
  }

  async handleBookingCallback(chatId, data) {
    const [, action, bookingId] = data.split(":");
    const booking = this.storage.getBooking(bookingId);
    if (!booking || booking.ownerId !== chatId) {
      throw new Error("Бронь не найдена.");
    }
    const event = this.storage.getEvent(booking.eventId);

    if (action === "confirm") {
      this.storage.updateBooking(bookingId, { status: "confirmed" });
      if (event) {
        this.storage.updateEvent(event.id, { status: "confirmed" });
      }
      await this.sendMessage(chatId, `Бронь подтверждена: ${booking.name}, ${booking.date} ${booking.startTime}.`);
      return;
    }

    if (action === "cancel") {
      this.storage.updateBooking(bookingId, { status: "cancelled" });
      if (event) {
        this.storage.updateEvent(event.id, { status: "cancelled" });
      }
      await this.sendMessage(chatId, `Бронь отменена: ${booking.name}, ${booking.date} ${booking.startTime}.`);
      return;
    }

    if (action === "reschedule") {
      await this.sendMessage(chatId, "Для переноса отмените текущую бронь и отправьте человеку новую ссылку или предложите другой слот сообщением.");
    }
  }

  async notifyBooking(booking, event) {
    const start = new Date(event.start);
    const end = new Date(event.end);
    await this.sendMessage(
      booking.ownerId,
      [
        "Новая бронь",
        `${booking.name} выбрал ${formatDateTimeRu(start)}-${formatRange(start, end).split("-")[1]}.`,
        booking.comment ? `Комментарий: ${booking.comment}` : null,
        booking.contact ? `Контакт: ${booking.contact}` : null
      ]
        .filter(Boolean)
        .join("\n"),
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Подтвердить", callback_data: `booking:confirm:${booking.id}` },
              { text: "Отменить", callback_data: `booking:cancel:${booking.id}` }
            ],
            [{ text: "Перенести", callback_data: `booking:reschedule:${booking.id}` }]
          ]
        }
      }
    );
  }

  isAllowed(chatId) {
    return !this.config.ownerTelegramId || String(this.config.ownerTelegramId) === String(chatId);
  }
}

function mainReplyKeyboard() {
  return {
    keyboard: [
      [{ text: "Меню" }, { text: "Сегодня" }],
      [{ text: "Завтра" }, { text: "Неделя" }],
      [{ text: "Свободные окна" }, { text: "Ссылка брони" }],
      [{ text: "Панель управления" }, { text: "Помощь" }]
    ],
    resize_keyboard: true,
    input_field_placeholder: "Напишите событие или выберите действие"
  };
}

function settingsKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "Будни 10:00-18:00", callback_data: "setup:weekdays_10_18" },
        { text: "Будни 09:00-18:00", callback_data: "setup:weekdays_9_18" }
      ],
      [
        { text: "Ночной график 20:00-08:00", callback_data: "setup:night" },
        { text: "Сб/Вс выходные", callback_data: "setup:weekends_off" }
      ],
      [
        { text: "Ссылка 30 мин", callback_data: "setup:link_30" },
        { text: "Ссылка 60 мин", callback_data: "setup:link_60" }
      ],
      [{ text: "Показать расписание доступности", callback_data: "setup:show_availability" }]
    ]
  };
}

function parseDateAndDuration(args) {
  const trimmed = args.trim();
  if (!trimmed) {
    return { date: todayDateString(), duration: null };
  }

  const tokens = trimmed.split(/\s+/);
  for (let index = tokens.length; index >= 1; index -= 1) {
    const rawDate = tokens.slice(0, index).join(" ");
    const date = parseDateInput(rawDate);
    if (date) {
      const rest = tokens.slice(index).join(" ");
      return { date, duration: rest ? parseDurationMinutes(rest) : null };
    }
  }

  return { date: todayDateString(), duration: parseDurationMinutes(trimmed) };
}

function formatAvailability(user) {
  return [1, 2, 3, 4, 5, 6, 7]
    .map((day) => {
      const intervals = user.availability?.[day] ?? [];
      return `${weekdayName(day)}: ${intervals.length ? intervals.map((item) => `${item.start}-${item.end}`).join(", ") : "выходной"}`;
    })
    .join("\n");
}

function formatEventCreated(event) {
  const start = new Date(event.start);
  const end = new Date(event.end);
  const reminders = event.reminders?.length
    ? `\nНапоминания: ${event.reminders.map((reminder) => humanDuration(reminder.minutesBefore)).join(", ")}`
    : "";
  return `Добавлено: ${event.title}\n${dateRangeLabel(dateStringFromDate(start))}, ${formatRange(start, end)}${reminders}\nID: ${event.id}`;
}

function formatRecurrence(recurrence) {
  if (!recurrence) {
    return "нет";
  }
  if (recurrence.frequency === "daily") {
    return "каждый день";
  }
  if (recurrence.frequency === "monthly") {
    return "каждый месяц";
  }
  if (recurrence.weekdays?.length) {
    return recurrence.weekdays.map(weekdayName).join(", ");
  }
  return "каждую неделю";
}

function splitTelegramText(text) {
  const chunks = [];
  for (let index = 0; index < text.length; index += 3900) {
    chunks.push(text.slice(index, index + 3900));
  }
  return chunks.length ? chunks : [""];
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
