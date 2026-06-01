const RU_MONTHS = {
  января: 0,
  январь: 0,
  февраля: 1,
  февраль: 1,
  марта: 2,
  март: 2,
  апреля: 3,
  апрель: 3,
  мая: 4,
  май: 4,
  июня: 5,
  июнь: 5,
  июля: 6,
  июль: 6,
  августа: 7,
  август: 7,
  сентября: 8,
  сентябрь: 8,
  октября: 9,
  октябрь: 9,
  ноября: 10,
  ноябрь: 10,
  декабря: 11,
  декабрь: 11
};

export function pad2(value) {
  return String(value).padStart(2, "0");
}

export function dateStringFromDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function timeStringFromDate(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function todayDateString(offsetDays = 0, base = new Date()) {
  const date = new Date(base);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  return dateStringFromDate(date);
}

export function addDays(dateString, days) {
  const date = combineDateTime(dateString, "00:00");
  date.setDate(date.getDate() + days);
  return dateStringFromDate(date);
}

export function combineDateTime(dateString, timeString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const [hours, minutes] = normalizeTime(timeString).split(":").map(Number);
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}

export function normalizeTime(value) {
  const match = String(value).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  if (!match) {
    throw new Error(`Некорректное время: ${value}`);
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    throw new Error(`Некорректное время: ${value}`);
  }

  return `${pad2(hours)}:${pad2(minutes)}`;
}

export function parseTimeToMinutes(value) {
  const [hours, minutes] = normalizeTime(value).split(":").map(Number);
  return hours * 60 + minutes;
}

export function getIsoWeekday(date) {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

export function formatDateRu(date) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric"
  }).format(date);
}

export function formatDateTimeRu(date) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function formatDateOnlyShort(date) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(date);
}

export function formatRange(start, end) {
  return `${timeStringFromDate(start)}-${timeStringFromDate(end)}`;
}

export function minutesBetween(start, end) {
  return Math.round((end.getTime() - start.getTime()) / 60000);
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

export function parseDateInput(value, base = new Date()) {
  const text = String(value).trim().toLowerCase();
  if (!text) {
    return null;
  }

  if (["сегодня", "today"].includes(text)) {
    return todayDateString(0, base);
  }
  if (["завтра", "tomorrow"].includes(text)) {
    return todayDateString(1, base);
  }
  if (["послезавтра"].includes(text)) {
    return todayDateString(2, base);
  }

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    return text;
  }

  const numeric = text.match(/^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?$/);
  if (numeric) {
    const year = numeric[3]
      ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3])
      : base.getFullYear();
    return `${year}-${pad2(Number(numeric[2]))}-${pad2(Number(numeric[1]))}`;
  }

  const ru = text.match(/^(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?$/u);
  if (ru && Object.prototype.hasOwnProperty.call(RU_MONTHS, ru[2])) {
    let year = ru[3] ? Number(ru[3]) : base.getFullYear();
    let date = new Date(year, RU_MONTHS[ru[2]], Number(ru[1]), 0, 0, 0, 0);
    if (!ru[3]) {
      const today = new Date(base);
      today.setHours(0, 0, 0, 0);
      if (date < today) {
        year += 1;
        date = new Date(year, RU_MONTHS[ru[2]], Number(ru[1]), 0, 0, 0, 0);
      }
    }
    return dateStringFromDate(date);
  }

  return null;
}

export function dateRangeLabel(dateString) {
  return formatDateRu(combineDateTime(dateString, "12:00"));
}

export function humanDuration(minutes) {
  if (minutes % 1440 === 0) {
    return `${minutes / 1440} дн.`;
  }
  if (minutes % 60 === 0) {
    return `${minutes / 60} ч.`;
  }
  return `${minutes} мин.`;
}
