"use client";

import {
  FormEvent,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Crown, Info, Phone, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { groupBookingStatus, GroupSession as StoredGroupSession } from "../../../../lib/groups";
import { createRequestId } from "../../../../lib/requestId";
import styles from "./page.module.css";
import { formatRuPhone } from "../../../../lib/phone";
import { useDraggableModal } from "../../../../lib/useDraggableModal";
import AvailableTimeSelect from "./AvailableTimeSelect";
import PassVisitEditor, { PassVisit } from "./PassVisitEditor";
import { ALL_SCHEDULE_SPECIALISTS, calendarBookingVisible, scheduleHref, validScheduleDate } from "../../../../lib/scheduleNavigation";
import { BookingCapabilities, EMPTY_BOOKING_CAPABILITIES } from "../../../../lib/bookingCapabilities";
import { BusinessTable, RestaurantReservation, restaurantCalendarSegments } from "../../../../lib/restaurant";
import { RestaurantBookingDetails, RestaurantBookingForm } from "./RestaurantBooking";
import { selectCalendarArea, toggleCalendarDate } from "../../../../lib/calendarSelection";

type WorkingDayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

type ScheduleBreak = {
  name: string;
  start_time: string;
  end_time: string;
};

type PromotionWindow = {
  start_time: string;
  end_time: string;
};

type WorkingDaySchedule = {
  day: WorkingDayKey;
  date?: string;
  is_day_off: boolean;
  start_time: string;
  end_time: string;
  break_start: string;
  break_end: string;
  discount_start: string;
  discount_end: string;
  discount_windows: PromotionWindow[];
  breaks: ScheduleBreak[];
};

type Specialist = {
  id: number;
  full_name: string;
  description?: string;
  photo_url?: string;
  working_schedule: WorkingDaySchedule[];
  service_ids?: number[];
  is_active: boolean;
};

type Service = {
  id: number;
  service_type: "individual" | "group";
  name: string;
  kind: number | null;
  kind_name?: string | null;
  duration_minutes?: number;
  price: string | null;
  discount_percent?: number;
  is_active: boolean;
  is_pass: boolean;
  visit_count: number;
  pass_price_mode: "per_visit" | "total";
};

type BookingLine = {
  id: number;
  serviceId: string;
  sum: string;
  specialistId: string;
  date: string;
  startTime: string;
};

type Booking = {
  restaurant?: RestaurantReservation | null;
  calendar_starts_at?: string;
  calendar_duration_minutes?: number;
  calendar_extension?: boolean;
  id: number;
  service_name: string;
  manager_name: string | null;
  starts_at: string;
  client_name: string;
  client_phone: string;
  status: string;
  booking_source?: "unknown" | "manual" | "mobile";
  base_price?: string;
  discount_amount?: string;
  final_price?: string;
  pricing_details?: BookingPricingDetail[];
  subscription_active?: boolean;
  group_session?: GroupSession | null;
  booking_pass?: {
    id: string;
    visit_number: number;
    visit_count: number;
    completed_visits: number;
    price_mode: "per_visit" | "total";
    total_price: string;
    visits: { id: number; visit_number: number; starts_at: string; status: string }[];
  } | null;
};

type GroupParticipant = { id: number; client_name: string; client_phone: string; final_price: string; status: string; subscription_active: boolean };
type GroupSession = { id?: number; group_id?: number; service_id: number; service_name: string; capacity: number; occupied_places: number; available_places: number; duration_minutes: number; participants: GroupParticipant[] };

function GroupBookingDetails({ booking, selectedIds, disabled, onToggle }: { booking: Booking; selectedIds: number[]; disabled: boolean; onToggle: (id: number) => void }) {
  const group = booking.group_session;
  if (!group) return null;
  const startsAt = new Date(booking.starts_at);
  const endsAt = new Date(startsAt.getTime() + group.duration_minutes * 60_000);
  const total = group.participants.filter((participant) => selectedIds.includes(participant.id)).reduce((sum, participant) => sum + Number(participant.final_price || 0), 0);
  const formatTime = (value: Date) => new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(value);
  return <section className={styles.groupDetails}>
    <div className={styles.groupParticipants}><span>Участники услуги</span><div>{group.participants.map((participant) => {
      const closed = ["completed", "done", "no_show", "no-show", "missed", "cancelled", "canceled"].includes(participant.status.toLowerCase());
      return <label className={styles.groupParticipant} key={participant.id}>
        <div className={styles.groupParticipantIdentity}><strong>{participant.client_name}</strong><small><Phone size={13} />{formatRuPhone(participant.client_phone)}</small>{closed ? <small>{getStatusLabel(participant.status)}</small> : null}</div>
        <div><span>Сумма</span><strong>{Number(participant.final_price || 0).toLocaleString("ru-RU")} ₸</strong></div>
        <div><span>Подписка</span><small className={participant.subscription_active ? styles.groupSubscriptionActive : ""}>{participant.subscription_active ? "Активна" : "Нет"}</small></div>
        <input type="checkbox" aria-label={`Посетил ${participant.client_name}`} checked={["completed", "done", "завершен", "завершена"].includes(participant.status.toLowerCase()) || selectedIds.includes(participant.id)} disabled={disabled || closed} onChange={() => onToggle(participant.id)} />
      </label>;
    })}</div></div>
    <dl className={styles.groupSummary}>
      <div><dt>Групповая услуга</dt><dd>{group.service_name}</dd></div>
      <div><dt>Количество мест</dt><dd>{group.capacity}</dd></div>
      <div><dt>Свободных мест</dt><dd>{group.available_places}</dd></div>
      <div><dt>Сумма выбранных участников</dt><dd>{total.toLocaleString("ru-RU")} ₸</dd></div>
      <div className={styles.groupSummaryBorder}><dt>Дата и время</dt><dd>{formatDateTitle(startsAt)}, {formatTime(startsAt)} - {formatTime(endsAt)}</dd></div>
      <div><dt>Ресурс</dt><dd>{booking.manager_name || "Не назначен"}</dd></div>
      <div className={styles.groupSummaryBorder}><dt>Статус</dt><dd>{getStatusLabel(booking.status)}</dd></div>
    </dl>
    <p className={styles.groupAttendanceNotice}><Info size={16} /> Отметьте участников, которые посетили занятие.</p>
  </section>;
}

type BookingPricingDetail = {
  service_id: number;
  service_name: string;
  base_price: string;
  discount_percent: number;
  discount_amount: string;
  final_price: string;
  discount_window: PromotionWindow | null;
  duration_minutes?: number;
};

type BookingStatusTone = "success" | "warning" | "danger" | "muted";
type SpecialistDayStateTone = "working" | "dayoff" | "break" | "discount";
type SpecialistDayState = {
  tone: SpecialistDayStateTone;
  label: string;
  hoursLabel: string;
};

type SpecialistSlotState = {
  tone: SpecialistDayStateTone;
  label: string;
};

type CalendarBooking = {
  kind: "booking";
  booking: Booking;
  minutes: number;
  durationMinutes: number;
} | { kind: "session"; session: StoredGroupSession; minutes: number; durationMinutes: number };

const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.trim() || "/api/v1";
const TENANT_DEFAULT = process.env.NEXT_PUBLIC_TENANT_SLUG ?? "public";
const ALL_SPECIALISTS_VALUE = ALL_SCHEDULE_SPECIALISTS;
const WEEK_DAYS: WorkingDayKey[] = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
];

const RUS_WEEKDAY: Record<WorkingDayKey, string> = {
  mon: "понедельник",
  tue: "вторник",
  wed: "среда",
  thu: "четверг",
  fri: "пятница",
  sat: "суббота",
  sun: "воскресенье",
};
const RUS_MONTH: string[] = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];
const RUS_MONTH_SHORT: string[] = [
  "янв.",
  "фев.",
  "мар.",
  "апр.",
  "мая",
  "июн.",
  "июл.",
  "авг.",
  "сент.",
  "окт.",
  "нояб.",
  "дек.",
];

const DEFAULT_SCHEDULE_START_HOUR = 9;
const DEFAULT_SCHEDULE_END_HOUR = 20;
const SLOT_HEIGHT = 56;
const WORKING_DAYS: { key: WorkingDayKey; label: string }[] = [
  { key: "mon", label: "Понедельник" },
  { key: "tue", label: "Вторник" },
  { key: "wed", label: "Среда" },
  { key: "thu", label: "Четверг" },
  { key: "fri", label: "Пятница" },
  { key: "sat", label: "Суббота" },
  { key: "sun", label: "Воскресенье" },
];

function defaultWorkingSchedule(): WorkingDaySchedule[] {
  return WORKING_DAYS.map(({ key }) => ({
    day: key,
    is_day_off: true,
    start_time: "",
    end_time: "",
    break_start: "",
    break_end: "",
    discount_start: "",
    discount_end: "",
    discount_windows: [],
    breaks: [],
  }));
}

function toWorkingDayKey(date: Date): WorkingDayKey {
  const day = date.getDay();
  if (day === 0) return "sun";
  if (day === 1) return "mon";
  if (day === 2) return "tue";
  if (day === 3) return "wed";
  if (day === 4) return "thu";
  if (day === 5) return "fri";
  return "sat";
}

function formatDateTitle(date: Date) {
  return `${date.getDate()} ${RUS_MONTH[date.getMonth()]} ${date.getFullYear()}`;
}

function getWeekDates(date: Date): Date[] {
  const weekStart = new Date(date);
  weekStart.setHours(12, 0, 0, 0);
  weekStart.setDate(
    weekStart.getDate() - ((weekStart.getDay() + 6) % WEEK_DAYS.length),
  );

  return Array.from({ length: WEEK_DAYS.length }, (_, index) => {
    const weekDate = new Date(weekStart);
    weekDate.setDate(weekStart.getDate() + index);
    return weekDate;
  });
}

function formatWeekTitle(weekDates: Date[]): string {
  const weekStart = weekDates[0];
  const weekEnd = weekDates[weekDates.length - 1];
  if (!weekStart || !weekEnd) {
    return "Неделя";
  }
  if (
    weekStart.getFullYear() === weekEnd.getFullYear() &&
    weekStart.getMonth() === weekEnd.getMonth()
  ) {
    return `${weekStart.getDate()}-${weekEnd.getDate()} ${RUS_MONTH[weekStart.getMonth()]} ${weekStart.getFullYear()}`;
  }
  if (weekStart.getFullYear() === weekEnd.getFullYear()) {
    return `${weekStart.getDate()} ${RUS_MONTH_SHORT[weekStart.getMonth()]} - ${weekEnd.getDate()} ${RUS_MONTH_SHORT[weekEnd.getMonth()]} ${weekStart.getFullYear()}`;
  }
  return `${weekStart.getDate()} ${RUS_MONTH_SHORT[weekStart.getMonth()]} ${weekStart.getFullYear()} - ${weekEnd.getDate()} ${RUS_MONTH_SHORT[weekEnd.getMonth()]} ${weekEnd.getFullYear()}`;
}

function formatDateInputValue(date: Date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function parseBookingDateTime(raw: string) {
  const directMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})/);
  if (directMatch) {
    return {
      dateKey: directMatch[1],
      hour: Number(directMatch[2]),
      minutes: Number(directMatch[3]),
      timeLabel: `${directMatch[2]}:${directMatch[3]}`,
    };
  }

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const dateKey = formatDateInputValue(date);
  const hour = date.getHours();
  const minutes = date.getMinutes();
  return {
    dateKey,
    hour,
    minutes,
    timeLabel: `${String(hour).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`,
  };
}

function parseServiceNames(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizePromotionWindows(
  raw: unknown,
  legacyStart: string,
  legacyEnd: string,
): PromotionWindow[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((window): window is PromotionWindow => Boolean(window && typeof window === "object"))
      .map((window) => ({
        start_time: typeof window.start_time === "string" ? window.start_time : "",
        end_time: typeof window.end_time === "string" ? window.end_time : "",
      }));
  }
  return legacyStart && legacyEnd ? [{ start_time: legacyStart, end_time: legacyEnd }] : [];
}

function getPromotionWindows(day: WorkingDaySchedule | undefined): PromotionWindow[] {
  if (!day || day.is_day_off) {
    return [];
  }
  if (day.discount_windows.length) {
    return day.discount_windows;
  }
  return day.discount_start && day.discount_end
    ? [{ start_time: day.discount_start, end_time: day.discount_end }]
    : [];
}

function isWithinPromotionWindow(
  day: WorkingDaySchedule | undefined,
  serviceStart: number | null,
  serviceEnd: number | null,
): boolean {
  if (serviceStart == null || serviceEnd == null) {
    return false;
  }
  return getPromotionWindows(day).some((window) => {
    const windowStart = toMinutes(window.start_time);
    const windowEnd = toMinutes(window.end_time);
    return windowStart != null && windowEnd != null && serviceStart >= windowStart && serviceEnd <= windowEnd;
  });
}

function normalizeWorkingSchedule(raw: unknown): WorkingDaySchedule[] {
  const fallback = WEEK_DAYS.map((day) => ({
    day,
    is_day_off: true,
    start_time: "",
    end_time: "",
    break_start: "",
    break_end: "",
    discount_start: "",
    discount_end: "",
    discount_windows: [],
    breaks: [],
  }));

  if (!Array.isArray(raw)) {
    return fallback;
  }

  const byDay = new Map<WorkingDayKey, WorkingDaySchedule>();
  const overrides: WorkingDaySchedule[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }

    const item = entry as Partial<WorkingDaySchedule> & { day?: string };
    const day = item.day;
    if (!day || !WEEK_DAYS.includes(day as WorkingDayKey)) {
      continue;
    }

    const legacyBreakStart =
      typeof item.break_start === "string" ? item.break_start : "";
    const legacyBreakEnd =
      typeof item.break_end === "string" ? item.break_end : "";
    const legacyDiscountStart =
      typeof item.discount_start === "string" ? item.discount_start : "";
    const legacyDiscountEnd =
      typeof item.discount_end === "string" ? item.discount_end : "";
    const discountWindows = normalizePromotionWindows(
      item.discount_windows,
      legacyDiscountStart,
      legacyDiscountEnd,
    );
    const breaks = Array.isArray(item.breaks)
      ? item.breaks
          .filter((scheduleBreak): scheduleBreak is ScheduleBreak =>
            Boolean(scheduleBreak && typeof scheduleBreak === "object"),
          )
          .map((scheduleBreak) => ({
            name:
              typeof scheduleBreak.name === "string"
                ? scheduleBreak.name
                : "Перерыв",
            start_time:
              typeof scheduleBreak.start_time === "string"
                ? scheduleBreak.start_time
                : "",
            end_time:
              typeof scheduleBreak.end_time === "string"
                ? scheduleBreak.end_time
                : "",
          }))
      : legacyBreakStart && legacyBreakEnd
        ? [
            {
              name: "Обед",
              start_time: legacyBreakStart,
              end_time: legacyBreakEnd,
            },
          ]
        : [];
    const normalizedItem: WorkingDaySchedule = {
      day: day as WorkingDayKey,
      ...(typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
        ? { date: item.date }
        : {}),
      is_day_off: Boolean(item.is_day_off),
      start_time: typeof item.start_time === "string" ? item.start_time : "",
      end_time: typeof item.end_time === "string" ? item.end_time : "",
      break_start: breaks[0]?.start_time ?? "",
      break_end: breaks[0]?.end_time ?? "",
      discount_start: discountWindows[0]?.start_time ?? "",
      discount_end: discountWindows[0]?.end_time ?? "",
      discount_windows: discountWindows,
      breaks,
    };
    if (normalizedItem.date) {
      overrides.push(normalizedItem);
    } else {
      byDay.set(day as WorkingDayKey, normalizedItem);
    }
  }

  return [
    ...WEEK_DAYS.map(
      (day) => byDay.get(day) ?? fallback.find((item) => item.day === day)!,
    ).filter(Boolean),
    ...overrides,
  ];
}

function getScheduleForDate(
  schedule: WorkingDaySchedule[],
  date: Date,
): WorkingDaySchedule | undefined {
  const dateKey = formatDateInputValue(date);
  return (
    schedule.find((item) => item.date === dateKey) ??
    schedule.find((item) => item.day === toWorkingDayKey(date) && !item.date) ??
    undefined
  );
}

function applySelectedDatesToSchedule(
  existingSchedule: WorkingDaySchedule[],
  sourceSchedule: WorkingDaySchedule[],
  selectedDateKeys: string[],
): WorkingDaySchedule[] {
  const selectedDates = new Set(selectedDateKeys);
  const remainingSchedule = existingSchedule.filter(
    (item) => !item.date || !selectedDates.has(item.date),
  );
  const selectedOverrides = selectedDateKeys.flatMap((dateKey) => {
    const date = new Date(`${dateKey}T12:00:00`);
    const sourceDay = getScheduleForDate(sourceSchedule, date);
    if (!sourceDay) {
      return [];
    }
    return [
      {
        ...sourceDay,
        day: toWorkingDayKey(date),
        date: dateKey,
        discount_windows: sourceDay.discount_windows.map((window) => ({
          ...window,
        })),
        breaks: sourceDay.breaks.map((scheduleBreak) => ({
          ...scheduleBreak,
        })),
      },
    ];
  });

  return [...remainingSchedule, ...selectedOverrides];
}

// Каждый день месяца получает график того же дня недели четырьмя неделями раньше.
function repeatScheduleForMonth(
  schedule: WorkingDaySchedule[],
  month: Date,
): { schedule: WorkingDaySchedule[]; dateKeys: string[] } {
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const monthStart = new Date(year, monthIndex, 1, 12);
  const firstFilledDateKey = schedule.reduce(
    (earliest, item) =>
      item.date && (!earliest || item.date < earliest) ? item.date : earliest,
    "",
  );
  const dateKeys: string[] = [];
  let nextSchedule = schedule;
  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
    const date = new Date(year, monthIndex, dayNumber, 12);
    const dateKey = formatDateInputValue(date);
    dateKeys.push(dateKey);
    let source = new Date(year, monthIndex, dayNumber - 28, 12);
    // Раньше первой заполненной даты графика ещё нет: берём ближайшую заполненную неделю.
    while (firstFilledDateKey && formatDateInputValue(source) < firstFilledDateKey) {
      const nextWeek = new Date(source);
      nextWeek.setDate(source.getDate() + 7);
      if (nextWeek >= monthStart) break;
      source = nextWeek;
    }
    const sourceDay = getScheduleForDate(nextSchedule, source);
    if (!sourceDay) continue;
    nextSchedule = [
      ...nextSchedule.filter((item) => item.date !== dateKey),
      {
        ...sourceDay,
        day: toWorkingDayKey(date),
        date: dateKey,
        discount_windows: sourceDay.discount_windows.map((window) => ({
          ...window,
        })),
        breaks: sourceDay.breaks.map((scheduleBreak) => ({ ...scheduleBreak })),
      },
    ];
  }
  return { schedule: nextSchedule, dateKeys };
}

function getSpecialistDayState(
  specialist: Specialist,
  selectedDay: WorkingDayKey,
): SpecialistDayState {
  const schedule = normalizeWorkingSchedule(specialist.working_schedule);
  const day = schedule.find((item) => item.day === selectedDay) ?? {
    is_day_off: true,
    start_time: "",
    end_time: "",
  };

  if (!day || day.is_day_off) {
    return {
      tone: "dayoff",
      label: "Выходной",
      hoursLabel: "Нет приема",
    };
  }

  const workLabel =
    day.start_time && day.end_time
      ? `${day.start_time}-${day.end_time}`
      : "Время не задано";
  if (day.break_start && day.break_end) {
    return {
      tone: "break",
      label: `Перерыв ${day.break_start}-${day.break_end}`,
      hoursLabel: `Рабочее время ${workLabel}`,
    };
  }

  return {
    tone: "working",
    label: "Рабочий",
    hoursLabel: workLabel,
  };
}

function toMinutes(value: string): number | null {
  const match = value.match(/^(\d{2}):(\d{2})$/);
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

function minutesToTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function findNextPromotionWindow(
  day: WorkingDaySchedule,
): PromotionWindow | null {
  const workStart = toMinutes(day.start_time);
  const workEnd = toMinutes(day.end_time);
  if (workStart == null || workEnd == null || workStart >= workEnd) {
    return null;
  }

  let candidateStart = workStart;
  for (const window of [...getPromotionWindows(day)].sort((left, right) =>
    left.start_time.localeCompare(right.start_time),
  )) {
    const windowStart = toMinutes(window.start_time);
    const windowEnd = toMinutes(window.end_time);
    if (windowStart == null || windowEnd == null) {
      continue;
    }
    if (candidateStart < windowStart) {
      return {
        start_time: minutesToTime(candidateStart),
        end_time: minutesToTime(Math.min(candidateStart + 60, windowStart)),
      };
    }
    candidateStart = Math.max(candidateStart, windowEnd);
  }
  if (candidateStart >= workEnd) {
    return null;
  }
  return {
    start_time: minutesToTime(candidateStart),
    end_time: minutesToTime(Math.min(candidateStart + 60, workEnd)),
  };
}

function getSpecialistSlotState(
  day: WorkingDaySchedule | undefined,
  hour: number,
): SpecialistSlotState {
  if (!day || day.is_day_off) {
    return { tone: "dayoff", label: "Выходной" };
  }

  const slotStart = hour * 60;
  const slotEnd = (hour + 1) * 60;
  const workStart = toMinutes(day.start_time);
  const workEnd = toMinutes(day.end_time);
  if (
    workStart == null ||
    workEnd == null ||
    workStart >= workEnd ||
    slotEnd <= workStart ||
    slotStart >= workEnd
  ) {
    return { tone: "dayoff", label: "Вне рабочего времени" };
  }

  const intersectsBreak = day.breaks.some((scheduleBreak) => {
    const breakStart = toMinutes(scheduleBreak.start_time);
    const breakEnd = toMinutes(scheduleBreak.end_time);
    return (
      breakStart != null &&
      breakEnd != null &&
      breakStart < slotEnd &&
      breakEnd > slotStart
    );
  });
  if (intersectsBreak) {
    return { tone: "break", label: "Перерыв" };
  }

  const intersectsPromotion = getPromotionWindows(day).some((window) => {
    const promotionStart = toMinutes(window.start_time);
    const promotionEnd = toMinutes(window.end_time);
    return promotionStart != null && promotionEnd != null && promotionStart < slotEnd && promotionEnd > slotStart;
  });
  if (intersectsPromotion) {
    return { tone: "discount", label: "Время скидки" };
  }

  return { tone: "working", label: "Рабочий" };
}

function getStatusTone(status: string): BookingStatusTone {
  const normalized = status.trim().toLowerCase();
  if (["completed", "done", "завершен", "завершена"].includes(normalized)) {
    return "success";
  }
  if (["booked", "pending", "записан", "записана"].includes(normalized)) {
    return "warning";
  }
  if (["no_show", "no-show", "missed", "неявка"].includes(normalized)) {
    return "danger";
  }
  if (["cancelled", "canceled", "отменен", "отменена"].includes(normalized)) {
    return "muted";
  }
  return "warning";
}

function getStatusLabel(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === "arrived") return "Гости за столиком";
  if (["completed", "done", "завершен", "завершена"].includes(normalized)) {
    return "Завершен";
  }
  if (["booked", "pending", "записан", "записана"].includes(normalized)) {
    return "Записан";
  }
  if (["no_show", "no-show", "missed", "неявка"].includes(normalized)) {
    return "Неявка";
  }
  if (["cancelled", "canceled", "отменен", "отменена"].includes(normalized)) {
    return "Отменен";
  }
  return status || "Записан";
}

export default function SchedulePage() {
  const tenant = TENANT_DEFAULT;
  const [partnerEmail, setPartnerEmail] = useState("");
  const [capabilities, setCapabilities] = useState<BookingCapabilities>(EMPTY_BOOKING_CAPABILITIES);
  const [navigationReady, setNavigationReady] = useState(false);
  const loadDirectorySequence = useRef(0);
  const [historyQuery, setHistoryQuery] = useState("");
  const [specialists, setSpecialists] = useState<Specialist[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [groupSessions, setGroupSessions] = useState<StoredGroupSession[]>([]);
  const [directoryError, setDirectoryError] = useState("");
  const [detailsBooking, setDetailsBooking] = useState<Booking | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isDetailsMenuOpen, setIsDetailsMenuOpen] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [isDeletingBooking, setIsDeletingBooking] = useState(false);
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<number[]>([]);
  const [detailsError, setDetailsError] = useState("");
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [scheduleViewSpecialistId, setScheduleViewSpecialistId] = useState(
    ALL_SPECIALISTS_VALUE,
  );
  const [isBookingModalOpen, setIsBookingModalOpen] = useState(false);
  const [isAddingGroupParticipant, setIsAddingGroupParticipant] = useState(false);
  const [bookingModalMode, setBookingModalMode] = useState<"create" | "edit">(
    "create",
  );
  const [editingBookingId, setEditingBookingId] = useState<number | null>(null);
  const [bookingClientName, setBookingClientName] = useState("");
  const [bookingPhone, setBookingPhone] = useState("");
  const [passVisits, setPassVisits] = useState<PassVisit[]>([]);
  const passRequestRef = useRef({ payload: "", id: "" });
  const [bookingSpecialistId, setBookingSpecialistId] = useState("");
  const [bookingDate, setBookingDate] = useState(
    formatDateInputValue(new Date()),
  );
  const [bookingStartTime, setBookingStartTime] = useState("16:40");
  const [bookingLines, setBookingLines] = useState<BookingLine[]>([
    {
      id: 1,
      serviceId: "",
      sum: "",
      specialistId: "",
      date: formatDateInputValue(new Date()),
      startTime: "10:00",
    },
  ]);
  const [modalError, setModalError] = useState("");
  const [isSubmittingBooking, setIsSubmittingBooking] = useState(false);
  const [isBulkScheduleOpen, setIsBulkScheduleOpen] = useState(false);
  const [bulkScheduleDraft, setBulkScheduleDraft] = useState<
    WorkingDaySchedule[]
  >(defaultWorkingSchedule());
  const [scheduleSpecialistId, setScheduleSpecialistId] = useState("");
  const [selectedScheduleDateKeys, setSelectedScheduleDateKeys] = useState<
    string[]
  >([]);
  const [bulkScheduleError, setBulkScheduleError] = useState("");
  const [scheduleRepeat, setScheduleRepeat] = useState<{
    monthKey: string;
    draft: WorkingDaySchedule[];
    selectedDateKeys: string[];
    filledDateKeys: string[];
  } | null>(null);
  const [repeatedScheduleDateKeys, setRepeatedScheduleDateKeys] = useState<
    string[]
  >([]);
  const [isSavingBulkSchedule, setIsSavingBulkSchedule] = useState(false);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(
    () => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
  );
  const datePickerRef = useRef<HTMLElement | null>(null);
  const scheduleSelectionRef = useRef<{ anchor: number; original: string[]; additive: boolean; moved: boolean } | null>(null);
  const scheduleAnchorRef = useRef<number | null>(null);
  const bookingModalDrag = useDraggableModal(
    isBookingModalOpen,
    closeBookingModal,
  );
  const bookingDetailsModalDrag = useDraggableModal(
    Boolean(detailsBooking) && !isDeleteConfirmOpen,
    () => {
      setIsDetailsMenuOpen(false);
      setDetailsBooking(null);
    },
  );
  const deleteBookingModalDrag = useDraggableModal(
    Boolean(isDeleteConfirmOpen && detailsBooking),
    () => setIsDeleteConfirmOpen(false),
  );
  const bulkScheduleModalDrag = useDraggableModal(isBulkScheduleOpen, () =>
    setIsBulkScheduleOpen(false),
  );
  const isApplyingScheduleToAll =
    scheduleSpecialistId === ALL_SPECIALISTS_VALUE;
  const calendarMonthKey = `${calendarMonth.getFullYear()}-${calendarMonth.getMonth()}`;
  const isScheduleRepeatChecked = scheduleRepeat?.monthKey === calendarMonthKey;

  useEffect(() => {
    if (!isDatePickerOpen) {
      return;
    }

    function closeOnOutsideClick(event: MouseEvent) {
      if (
        datePickerRef.current &&
        !datePickerRef.current.contains(event.target as Node)
      ) {
        setIsDatePickerOpen(false);
      }
    }

    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [isDatePickerOpen]);

  const activeSpecialists = useMemo(
    () =>
      specialists
        .filter((specialist) => specialist.is_active)
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [specialists],
  );

  const selectedScheduleSpecialist = useMemo(
    () =>
      activeSpecialists.find(
        (specialist) =>
          String(specialist.id) === scheduleViewSpecialistId,
      ) ?? null,
    [activeSpecialists, scheduleViewSpecialistId],
  );
  const isWeeklyScheduleView = Boolean(selectedScheduleSpecialist);
  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);
  useEffect(() => {
    scheduleAnchorRef.current = null;
    scheduleSelectionRef.current = null;
  }, [calendarMonth, isBulkScheduleOpen]);

  const selectedDay = toWorkingDayKey(selectedDate);

  const calendarDays = useMemo(() => {
    const monthStart = new Date(
      calendarMonth.getFullYear(),
      calendarMonth.getMonth(),
      1,
    );
    const gridStart = new Date(monthStart);
    gridStart.setDate(monthStart.getDate() - ((monthStart.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      return date;
    });
  }, [calendarMonth]);

  const activeServices = useMemo(() => {
    return services
      .filter((service) => service.is_active)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [services]);

  const bookableServices = useMemo(() => {
    return activeServices;
  }, [activeServices]);

  const selectedServicesInModal = useMemo(() => {
    return bookingLines
      .map(
        (line) =>
          bookableServices.find(
            (service) => String(service.id) === line.serviceId,
          ) ?? null,
      )
      .filter((item): item is Service => Boolean(item));
  }, [bookingLines, bookableServices]);

  const availableSpecialistsForService = useMemo(() => {
    const selectedServiceIds = selectedServicesInModal.map(
      (service) => service.id,
    );
    if (!selectedServiceIds.length) {
      return activeSpecialists;
    }
    return activeSpecialists.filter((specialist) => {
      const assignedServiceIds = specialist.service_ids ?? [];
      return selectedServiceIds.every((serviceId) =>
        assignedServiceIds.includes(serviceId),
      );
    });
  }, [activeSpecialists, selectedServicesInModal]);

  const availableServicesForSpecialist = useMemo(() => {
    if (!bookingSpecialistId) {
      return bookableServices;
    }
    const specialist = activeSpecialists.find(
      (item) => String(item.id) === bookingSpecialistId,
    );
    if (!specialist) {
      return bookableServices;
    }
    const assignedServiceIds = specialist.service_ids ?? [];
    return bookableServices.filter((service) =>
      assignedServiceIds.includes(service.id),
    );
  }, [activeSpecialists, bookableServices, bookingSpecialistId]);

  const selectedPassService = bookingModalMode === "create" && !isAddingGroupParticipant
    ? bookableServices.find((service) => String(service.id) === bookingLines[0]?.serviceId && service.is_pass)
    : undefined;
  const editingPass = bookingModalMode === "edit" && bookings.some((booking) => booking.id === editingBookingId && booking.booking_pass);

  useEffect(() => {
    setPassVisits([]);
    passRequestRef.current = { payload: "", id: "" };
  }, [selectedPassService?.id, selectedPassService?.visit_count, isBookingModalOpen]);

  const canSubmitBooking = useMemo(() => {
    if (!bookingClientName.trim() || !bookingPhone.trim()) {
      return false;
    }
    if (selectedPassService && (passVisits.length !== selectedPassService.visit_count || passVisits.some((visit) => !visit.date || !visit.time))) return false;
    if (bookingModalMode === "edit") {
      return Boolean(
        bookingDate &&
          bookingStartTime &&
          bookingSpecialistId &&
          bookingLines.some((line) => line.serviceId),
      );
    }
    return (
      bookingLines.length > 0 &&
      bookingLines.every(
        (line) =>
          line.serviceId && line.specialistId && line.date && line.startTime,
      )
    );
  }, [
    bookingClientName,
    bookingPhone,
    bookingDate,
    bookingStartTime,
    bookingSpecialistId,
    bookingLines,
    bookingModalMode,
    selectedPassService,
    passVisits,
  ]);

  const detailsServices = useMemo(() => {
    if (!detailsBooking) {
      return [];
    }
    const startsAt = parseBookingDateTime(detailsBooking.starts_at);
    const specialist = activeSpecialists.find(
      (item) =>
        item.full_name.trim().toLowerCase() ===
        (detailsBooking.manager_name || "").trim().toLowerCase(),
    );
    const daySchedule =
      startsAt && specialist
        ? getScheduleForDate(
            normalizeWorkingSchedule(specialist.working_schedule),
            new Date(`${startsAt.dateKey}T12:00:00`),
          )
        : undefined;
    let minutesBefore = 0;

    return parseServiceNames(detailsBooking.service_name).map((serviceName, index) => {
      const service = services.find(
        (item) =>
          item.name.trim().toLowerCase() === serviceName.toLowerCase() ||
          (item.kind_name || "").trim().toLowerCase() ===
            serviceName.toLowerCase(),
      );
      const pricingDetail = detailsBooking.pricing_details?.[index];
      const currentPrice = Number(
        String(service?.price || "")
          .replace(/[^0-9.,]/g, "")
          .replace(",", "."),
      );
      const snapshotBasePrice = Number(pricingDetail?.base_price);
      const snapshotFinalPrice = Number(pricingDetail?.final_price);
      const hasPriceSnapshot =
        Boolean(pricingDetail) &&
        Number.isFinite(snapshotBasePrice) &&
        Number.isFinite(snapshotFinalPrice);
      const durationMinutes =
        service?.duration_minutes && service.duration_minutes > 0
          ? service.duration_minutes
          : 60;
      const serviceStart = startsAt
        ? startsAt.hour * 60 + startsAt.minutes + minutesBefore
        : null;
      const serviceEnd =
        serviceStart == null ? null : serviceStart + durationMinutes;
      minutesBefore += durationMinutes;
      const isDiscountTime = isWithinPromotionWindow(
        daySchedule,
        serviceStart,
        serviceEnd,
      );

      return {
        name: serviceName,
        price: hasPriceSnapshot
          ? snapshotBasePrice
          : Number.isFinite(currentPrice)
            ? currentPrice
            : null,
        finalPrice: hasPriceSnapshot ? snapshotFinalPrice : null,
        discountPercent: hasPriceSnapshot
          ? Math.max(0, Math.min(100, Number(pricingDetail?.discount_percent || 0)))
          : isDiscountTime && detailsBooking.subscription_active
            ? Math.max(0, Math.min(100, Number(service?.discount_percent || 0)))
            : 0,
        durationMinutes,
      };
    });
  }, [detailsBooking, services, activeSpecialists]);

  const bookingDiscountByLineId = useMemo(() => {
    const result = new Map<
      number,
      { price: number; discountPercent: number }
    >();
    const isEditMode = bookingModalMode === "edit";
    if (!isEditMode || bookings.find((booking) => booking.id === editingBookingId)?.booking_source !== "mobile") {
      return result;
    }
    let minutesBefore = 0;

    for (const line of bookingLines) {
      const service = bookableServices.find(
        (item) => String(item.id) === line.serviceId,
      );
      if (!service) {
        continue;
      }
      const durationMinutes =
        service.duration_minutes && service.duration_minutes > 0
          ? service.duration_minutes
          : 60;
      const rawPrice = String(line.sum || service.price || "")
        .replace(/[^0-9.,]/g, "")
        .replace(",", ".");
      const price = Number(rawPrice);
      const specialist = activeSpecialists.find(
        (item) =>
          String(item.id) ===
          (isEditMode ? bookingSpecialistId : line.specialistId),
      );
      const date = isEditMode ? bookingDate : line.date;
      const startTime = isEditMode ? bookingStartTime : line.startTime;
      const daySchedule =
        specialist && date
          ? getScheduleForDate(
              normalizeWorkingSchedule(specialist.working_schedule),
              new Date(`${date}T12:00:00`),
            )
          : undefined;
      const startMinutes = toMinutes(startTime);
      const serviceStart =
        startMinutes == null ? null : startMinutes + minutesBefore;
      const serviceEnd =
        serviceStart == null ? null : serviceStart + durationMinutes;
      if (isEditMode) {
        minutesBefore += durationMinutes;
      }
      const isDiscountTime = isWithinPromotionWindow(
        daySchedule,
        serviceStart,
        serviceEnd,
      );

      result.set(line.id, {
        price: Number.isFinite(price) ? price : 0,
        discountPercent: isDiscountTime
          ? Math.max(0, Math.min(100, Number(service.discount_percent || 0)))
          : 0,
      });
    }

    return result;
  }, [
    bookingLines,
    bookableServices,
    bookingModalMode,
    bookingSpecialistId,
    bookingDate,
    bookingStartTime,
    activeSpecialists,
    bookings,
    editingBookingId,
  ]);

  const detailsSpecialist = useMemo(
    () =>
      activeSpecialists.find(
        (item) =>
          item.full_name.trim().toLowerCase() ===
          (detailsBooking?.manager_name || "").trim().toLowerCase(),
      ),
    [activeSpecialists, detailsBooking],
  );

  const scheduleColumns = useMemo(() => {
    if (isWeeklyScheduleView && selectedScheduleSpecialist) {
      return weekDates.map((date) => ({
        key: `${selectedScheduleSpecialist.id}-${formatDateInputValue(date)}`,
        specialist: selectedScheduleSpecialist,
        date,
      }));
    }

    const dateKey = formatDateInputValue(selectedDate);
    return activeSpecialists.map((specialist) => ({
      key: `${specialist.id}-${dateKey}`,
      specialist,
      date: selectedDate,
    }));
  }, [
    activeSpecialists,
    isWeeklyScheduleView,
    selectedDate,
    selectedScheduleSpecialist,
    weekDates,
  ]);

  const scheduleDayByColumnKey = useMemo(() => {
    const map = new Map<string, WorkingDaySchedule | undefined>();
    for (const column of scheduleColumns) {
      const daySchedule = getScheduleForDate(
        normalizeWorkingSchedule(column.specialist.working_schedule),
        column.date,
      );
      map.set(column.key, daySchedule);
    }
    return map;
  }, [scheduleColumns]);

  const scheduleHours = useMemo(() => {
    let earliestWorkStart: number | null = null;
    let latestWorkEnd: number | null = null;

    for (const daySchedule of scheduleDayByColumnKey.values()) {
      if (!daySchedule || daySchedule.is_day_off) {
        continue;
      }
      const workStart = toMinutes(daySchedule.start_time);
      const workEnd = toMinutes(daySchedule.end_time);
      if (workStart == null || workEnd == null || workStart >= workEnd) {
        continue;
      }
      earliestWorkStart =
        earliestWorkStart == null
          ? workStart
          : Math.min(earliestWorkStart, workStart);
      latestWorkEnd =
        latestWorkEnd == null ? workEnd : Math.max(latestWorkEnd, workEnd);
    }

    const startHour = Math.max(
      0,
      Math.min(
        23,
        earliestWorkStart == null
          ? DEFAULT_SCHEDULE_START_HOUR
          : Math.floor(earliestWorkStart / 60),
      ),
    );
    const endHour = Math.max(
      startHour + 1,
      Math.min(
        24,
        latestWorkEnd == null
          ? DEFAULT_SCHEDULE_END_HOUR
          : Math.ceil(latestWorkEnd / 60),
      ),
    );

    return {
      hours: Array.from(
        { length: endHour - startHour },
        (_, index) => startHour + index,
      ),
      endHour,
    };
  }, [scheduleDayByColumnKey]);

  const bookingsBySlot = useMemo(() => {
    const map = new Map<string, CalendarBooking[]>();
    const serviceDurationByName = new Map<string, number>();
    for (const service of services) {
      const duration =
        typeof service.duration_minutes === "number" &&
        service.duration_minutes > 0
          ? service.duration_minutes
          : 60;
      const byName = service.name.trim().toLowerCase();
      if (byName) {
        const prev = serviceDurationByName.get(byName);
        serviceDurationByName.set(
          byName,
          prev == null ? duration : Math.min(prev, duration),
        );
      }
      const byKindName = (service.kind_name || "").trim().toLowerCase();
      if (byKindName) {
        const prev = serviceDurationByName.get(byKindName);
        serviceDurationByName.set(
          byKindName,
          prev == null ? duration : Math.min(prev, duration),
        );
      }
    }
    const specialistByName = new Map<string, Specialist>();
    for (const specialist of activeSpecialists) {
      specialistByName.set(
        specialist.full_name.trim().toLowerCase(),
        specialist,
      );
    }
    const columnKeyBySpecialistAndDate = new Map<string, string>();
    for (const column of scheduleColumns) {
      columnKeyBySpecialistAndDate.set(
        `${column.specialist.id}-${formatDateInputValue(column.date)}`,
        column.key,
      );
    }

    const calendarBookings = bookings.flatMap((booking) => booking.restaurant ? restaurantCalendarSegments(booking.restaurant.segments).map((segment) => ({
      ...booking, calendar_starts_at: segment.starts_at,
      calendar_duration_minutes: Math.max(1, (Date.parse(segment.ends_at) - Date.parse(segment.starts_at)) / 60_000),
      calendar_extension: segment.is_extension,
    })) : [booking]);
    for (const sourceBooking of calendarBookings) {
      if (!calendarBookingVisible(sourceBooking.status)) continue;
      const group = sourceBooking.group_session;
      if (group?.id) continue;
      if (group && group.participants[0]?.id !== sourceBooking.id) continue;
      const booking = group ? { ...sourceBooking, status: groupBookingStatus(group.participants) } : sourceBooking;
      const parsedStartsAt = parseBookingDateTime(booking.calendar_starts_at || booking.starts_at);
      if (!parsedStartsAt) {
        continue;
      }

      const bookingManagerName = (booking.manager_name || "")
        .trim()
        .toLowerCase();
      const restaurant = booking.restaurant;
      const specialist = restaurant ? activeSpecialists.find((item) => item.id === -restaurant.table_id) : specialistByName.get(bookingManagerName);
      if (!specialist) {
        continue;
      }
      const columnKey = columnKeyBySpecialistAndDate.get(
        `${specialist.id}-${parsedStartsAt.dateKey}`,
      );
      if (!columnKey) {
        continue;
      }

      const hour = parsedStartsAt.hour;
      const minutes = parsedStartsAt.minutes;
      if (!scheduleHours.hours.includes(hour)) {
        continue;
      }

      const key = `${hour}-${columnKey}`;
      const list = map.get(key) ?? [];
      const listedNames = parseServiceNames(booking.service_name);
      const snapshotDuration = (booking.pricing_details || []).reduce((total, detail) => total + (detail.duration_minutes || 0), 0);
      const durationMinutes = booking.calendar_duration_minutes || group?.duration_minutes || snapshotDuration || (listedNames.length
        ? listedNames.reduce(
            (sum, name) =>
              sum + (serviceDurationByName.get(name.toLowerCase()) ?? 60),
            0,
          )
        : (serviceDurationByName.get(
            booking.service_name.trim().toLowerCase(),
          ) ?? 60));
      list.push({ kind: "booking", booking, minutes, durationMinutes });
      map.set(key, list);
    }
    for (const session of groupSessions) {
      if (session.status === "cancelled") continue;
      const parsed = parseBookingDateTime(session.starts_at);
      if (!parsed || !scheduleHours.hours.includes(parsed.hour)) continue;
      const column = columnKeyBySpecialistAndDate.get(`${session.specialist_id}-${parsed.dateKey}`);
      if (!column) continue;
      const key = `${parsed.hour}-${column}`;
      map.set(key, [...(map.get(key) || []), { kind: "session", session, minutes: parsed.minutes, durationMinutes: session.duration_minutes }]);
    }

    return map;
  }, [
    bookings,
    groupSessions,
    services,
    activeSpecialists,
    scheduleColumns,
    scheduleHours,
  ]);

  function getBookingPrices(booking: Booking) {
    if (booking.group_session) {
      const total = booking.group_session.participants.filter((participant) => getStatusTone(participant.status) !== "danger").reduce((sum, participant) => sum + Number(participant.final_price || 0), 0);
      return { basePrice: total, finalPrice: total };
    }
    const details = booking.pricing_details || [];
    const detailBasePrice = details.reduce(
      (sum, detail) => sum + Number(detail.base_price || 0),
      0,
    );
    const detailFinalPrice = details.reduce(
      (sum, detail) => sum + Number(detail.final_price || 0),
      0,
    );
    const basePrice = details.length ? detailBasePrice : Number(booking.base_price);
    const finalPrice = details.length
      ? detailFinalPrice
      : Number(booking.final_price);

    return {
      basePrice: Number.isFinite(basePrice) ? basePrice : null,
      finalPrice: Number.isFinite(finalPrice) ? finalPrice : null,
    };
  }

  function addMinutesToTimeLabel(startTimeRaw: string, minutesToAdd: number) {
    const parsed = parseBookingDateTime(startTimeRaw);
    if (!parsed) {
      return "--:--";
    }
    const total = parsed.hour * 60 + parsed.minutes + minutesToAdd;
    const safe = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
    const h = Math.floor(safe / 60);
    const m = safe % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const raw = localStorage.getItem("partner_auth_user");
    if (!raw) {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as { email?: string; username?: string };
      const email = (parsed.email || parsed.username || "")
        .trim()
        .toLowerCase();
      if (email) {
        setPartnerEmail(email);
      }
    } catch {
      // ignore invalid localStorage payload
    }
  }, []);

  async function loadDirectory() {
    if (!partnerEmail) {
      return;
    }
    const sequence = ++loadDirectorySequence.current;
    setDirectoryError("");
    try {
      const headers = {
        "Content-Type": "application/json",
        "X-Tenant": tenant,
        "X-Partner-Email": partnerEmail,
      };
      const [specialistsResponse, servicesResponse, bookingsResponse, sessionsResponse, capabilitiesResponse] =
        await Promise.all([
          fetch(`${API_BASE}/partner/specialists/`, {
            headers,
            cache: "no-store",
          }),
          fetch(`${API_BASE}/partner/services/`, {
            headers,
            cache: "no-store",
          }),
          fetch("/api/partner/bookings/", {
            headers: {
              "X-Partner-Email": partnerEmail,
            },
            cache: "no-store",
          }),
          fetch(`${API_BASE}/partner/groups/sessions/`, { headers, cache: "no-store" }),
          fetch(`${API_BASE}/partner/booking-capabilities/`, { headers, cache: "no-store" }),
        ]);

      if (!specialistsResponse.ok || !servicesResponse.ok || !bookingsResponse.ok || !sessionsResponse.ok || !capabilitiesResponse.ok) {
        throw new Error("Не удалось загрузить расписание. Обновите данные.");
      }
      const specialistsPayload = (await specialistsResponse.json()) as Specialist[];
      const servicesPayload = (await servicesResponse.json()) as Service[];
      const bookingsPayload = (await bookingsResponse.json()) as { items?: Booking[] };
      const sessionsPayload: { items?: StoredGroupSession[] } = await sessionsResponse.json();
      const capabilitiesPayload: BookingCapabilities = await capabilitiesResponse.json();
      if (typeof capabilitiesPayload.is_restaurant !== "boolean" || typeof capabilitiesPayload.allows_group_services !== "boolean") throw new Error("Некорректные настройки категории бизнеса");
      if (!Array.isArray(specialistsPayload) || !Array.isArray(servicesPayload) || !Array.isArray(bookingsPayload.items) || !Array.isArray(sessionsPayload.items)) {
        throw new Error("Некорректный ответ сервера при загрузке расписания");
      }
      if (sequence !== loadDirectorySequence.current) return;
      if (capabilitiesPayload.is_restaurant) {
        const tablesResponse = await fetch(`${API_BASE}/partner/tables/`, { headers, cache: "no-store" });
        if (!tablesResponse.ok) throw new Error("Не удалось загрузить столики");
        const tables: BusinessTable[] = await tablesResponse.json();
        if (!Array.isArray(tables)) throw new Error("Некорректный список столиков");
        if (sequence !== loadDirectorySequence.current) return;
        setSpecialists(tables.map((table) => ({
          id: -table.id, full_name: table.name, is_active: table.is_active,
          service_ids: servicesPayload.map((service) => service.id),
          working_schedule: defaultWorkingSchedule().map((day) => ({ ...day, is_day_off: false, start_time: "00:00", end_time: "23:59" })),
        })));
      } else {
        setSpecialists(specialistsPayload.map((item) => ({ ...item, working_schedule: normalizeWorkingSchedule(item.working_schedule) })));
      }
      setCapabilities(capabilitiesPayload);
      setServices(servicesPayload);
      setBookings(bookingsPayload.items);
      setGroupSessions(sessionsPayload.items);
    } catch (error) {
      if (sequence === loadDirectorySequence.current) setDirectoryError(error instanceof Error ? error.message : "Не удалось подключиться к серверу");
    }
  }

  useEffect(() => {
    void loadDirectory();
  }, [partnerEmail, tenant]);

  useEffect(() => {
    if (!capabilities.is_restaurant || !partnerEmail) return;
    const interval = window.setInterval(() => void loadDirectory(), 30_000);
    return () => window.clearInterval(interval);
  }, [capabilities.is_restaurant, partnerEmail, tenant]);

  useEffect(() => {
    if (!partnerEmail) return;
    const key = `partner_schedule:${tenant}:${partnerEmail}`;
    const params = new URLSearchParams(window.location.search);
    const stored = sessionStorage.getItem(key);
    const saved = new URLSearchParams(stored || "");
    const date = validScheduleDate(params.get("date") || saved.get("date"));
    if (date) {
      setSelectedDate(date);
      setCalendarMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    }
    setScheduleViewSpecialistId(params.get("specialist") || saved.get("specialist") || ALL_SPECIALISTS_VALUE);
    setNavigationReady(true);
  }, [partnerEmail, tenant]);

  useEffect(() => {
    if (!navigationReady || !partnerEmail) return;
    const href = scheduleHref(formatDateInputValue(selectedDate), scheduleViewSpecialistId);
    sessionStorage.setItem(`partner_schedule:${tenant}:${partnerEmail}`, href.split("?")[1]);
    const params = new URLSearchParams(window.location.search);
    const booking = params.get("booking");
    window.history.replaceState(window.history.state, "", `${href}${booking ? `&booking=${encodeURIComponent(booking)}` : ""}`);
  }, [navigationReady, partnerEmail, tenant, selectedDate, scheduleViewSpecialistId]);

  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("booking"));
    const booking = bookings.find((item) => item.id === id);
    if (booking) {
      openDetailsModal(booking);
      const params = new URLSearchParams(window.location.search);
      params.delete("booking");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`);
    } else {
      setDetailsBooking((current) => current ? bookings.find((item) => item.id === current.id) || null : null);
    }
  }, [bookings]);

  function openBookingModal() {
    setIsAddingGroupParticipant(false);
    setBookingClientName("");
    setBookingPhone("");
    setBookingSpecialistId("");
    setBookingDate(formatDateInputValue(selectedDate));
    setBookingStartTime("10:00");
    setBookingLines([createBookingLine(Date.now())]);
    setModalError("");
    setIsSubmittingBooking(false);
    setBookingModalMode("create");
    setEditingBookingId(null);
    setIsBookingModalOpen(true);
  }

  function openEditBookingModal(target: Booking) {
    setIsAddingGroupParticipant(false);
    const startsAt = parseBookingDateTime(target.starts_at);
    const listedNames = parseServiceNames(target.service_name);
    const matchedServices = listedNames
      .map(
        (listedName) =>
          bookableServices.find(
            (item) =>
              target.group_session ? item.id === target.group_session.service_id :
                item.name.trim().toLowerCase() === listedName.toLowerCase() ||
                (item.kind_name || "").trim().toLowerCase() === listedName.toLowerCase(),
          ) ?? null,
      )
      .filter((item): item is Service => Boolean(item));
    const matchedSpecialist = activeSpecialists.find(
      (item) =>
        item.full_name.trim().toLowerCase() ===
        (target.manager_name || "").trim().toLowerCase(),
    );

    setBookingClientName(target.client_name || "");
    setBookingPhone(target.client_phone || "");
    setBookingSpecialistId(
      matchedSpecialist ? String(matchedSpecialist.id) : "",
    );
    setBookingDate(startsAt?.dateKey ?? formatDateInputValue(selectedDate));
    setBookingStartTime(startsAt?.timeLabel ?? "10:00");
    setBookingLines(
      matchedServices.length
        ? matchedServices.map((service, index) => ({
            id: Date.now() + index,
            serviceId: String(service.id),
            sum: target.pricing_details?.find((detail) => detail.service_id === service.id)?.final_price ?? (service.price ? String(service.price) : ""),
            specialistId: matchedSpecialist ? String(matchedSpecialist.id) : "",
            date: startsAt?.dateKey ?? formatDateInputValue(selectedDate),
            startTime: startsAt?.timeLabel ?? "10:00",
          }))
        : [createBookingLine(Date.now())],
    );
    setModalError("");
    setIsSubmittingBooking(false);
    setBookingModalMode("edit");
    setEditingBookingId(target.id);
    setIsBookingModalOpen(true);
  }

  function openDetailsModal(target: Booking) {
    setIsDetailsMenuOpen(false);
    setIsDeleteConfirmOpen(false);
    setDetailsBooking(target);
    setSelectedParticipantIds([]);
    setDetailsError("");
  }

  function openGroupParticipantModal(target: Booking) {
    const group = target.group_session;
    if (!group || !bookableServices.some((service) => service.id === group.service_id) ||
        !activeSpecialists.some((specialist) => specialist.full_name === target.manager_name)) {
      setDetailsError("Услуга или специалист недоступны для новой записи.");
      return;
    }
    openEditBookingModal(target);
    setBookingModalMode("create");
    setEditingBookingId(null);
    setBookingClientName("");
    setBookingPhone("");
    setIsAddingGroupParticipant(!bookableServices.find((service) => service.id === group.service_id)?.is_pass);
    setDetailsBooking(null);
  }

  async function deleteBooking() {
    if (!detailsBooking || !partnerEmail || isDeletingBooking) {
      return;
    }

    setIsDeletingBooking(true);
    try {
      const response = await fetch(
        `/api/partner/bookings/${detailsBooking.id}/`,
        {
          method: "DELETE",
          headers: { "X-Partner-Email": partnerEmail },
        },
      );
      if (!response.ok) {
        setDetailsError("Не удалось удалить или отменить запись. Обновите данные и повторите.");
        return;
      }
      setIsDeleteConfirmOpen(false);
      setDetailsBooking(null);
      await loadDirectory();
    } catch {
      setDetailsError("Не удалось подключиться к серверу");
    } finally {
      setIsDeletingBooking(false);
    }
  }

  async function updateBookingStatus(status: "completed" | "no_show") {
    if (!detailsBooking || !partnerEmail || isUpdatingStatus) {
      return;
    }

    setIsUpdatingStatus(true);
    setDetailsError("");
    try {
      const response = await fetch(
        `/api/partner/bookings/${detailsBooking.id}/`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Partner-Email": partnerEmail,
          },
          body: JSON.stringify(detailsBooking.group_session ? { groupAction: status === "completed" ? "complete" : "no_show", participantIds: selectedParticipantIds } : { status }),
        },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { message?: string } | null;
        setDetailsError(payload?.message || "Не удалось обновить посещение");
        return;
      }
      setDetailsBooking(null);
      await loadDirectory();
    } catch {
      setDetailsError("Не удалось подключиться к серверу");
    } finally {
      setIsUpdatingStatus(false);
    }
  }

  function closeBookingModal() {
    if (isSubmittingBooking) {
      return;
    }
    setIsBookingModalOpen(false);
  }

  function createBookingLine(id: number): BookingLine {
    return {
      id,
      serviceId: "",
      sum: "",
      specialistId: "",
      date: formatDateInputValue(selectedDate),
      startTime: "10:00",
    };
  }

  function getServicesForSpecialist(specialistId: string) {
    if (!specialistId) {
      return bookableServices;
    }
    const specialist = activeSpecialists.find(
      (item) => String(item.id) === specialistId,
    );
    if (!specialist) {
      return bookableServices;
    }
    const assignedServiceIds = specialist.service_ids ?? [];
    return bookableServices.filter((service) =>
      assignedServiceIds.includes(service.id),
    );
  }

  function getSpecialistsForService(serviceId: string) {
    if (!serviceId) {
      return activeSpecialists;
    }
    const selectedServiceId = Number(serviceId);
    return activeSpecialists.filter((specialist) =>
      (specialist.service_ids ?? []).includes(selectedServiceId),
    );
  }

  function onServiceChange(lineId: number, serviceId: string) {
    const selectedService = bookableServices.find(
      (item) => String(item.id) === serviceId,
    );
    setBookingLines((prev) =>
      (selectedService?.is_pass && bookingModalMode === "create" ? prev.filter((line) => line.id === lineId) : prev).map((line) => {
        if (line.id !== lineId) {
          return line;
        }
        const selectedSpecialist = activeSpecialists.find(
          (item) => String(item.id) === line.specialistId,
        );
        const specialistCanProvideService =
          !selectedService ||
          !selectedSpecialist ||
          (selectedSpecialist.service_ids ?? []).includes(selectedService.id);
        return {
          ...line,
          serviceId,
          sum: selectedService?.price
            ? String(selectedService.price)
            : line.sum,
          specialistId:
            bookingModalMode === "create" && !specialistCanProvideService
              ? ""
              : line.specialistId,
        };
      }),
    );

    if (bookingModalMode === "create" || !selectedService) {
      return;
    }

    setBookingSpecialistId((prev) => {
      if (!prev) {
        return prev;
      }
      const currentSpecialist = activeSpecialists.find(
        (item) => String(item.id) === prev,
      );
      if (!currentSpecialist) {
        return "";
      }
      const canProvideService = (currentSpecialist.service_ids ?? []).includes(
        selectedService.id,
      );
      return canProvideService ? prev : "";
    });
  }

  function onSpecialistChange(specialistId: string, lineId?: number) {
    if (lineId != null) {
      const specialist = activeSpecialists.find(
        (item) => String(item.id) === specialistId,
      );
      const assignedServiceIds = specialist?.service_ids ?? [];
      setBookingLines((previousLines) =>
        previousLines.map((line) => {
          if (line.id !== lineId) {
            return line;
          }
          const specialistCanProvideService =
            !specialistId ||
            !line.serviceId ||
            assignedServiceIds.includes(Number(line.serviceId));
          return {
            ...line,
            specialistId,
            serviceId: specialistCanProvideService ? line.serviceId : "",
            sum: specialistCanProvideService ? line.sum : "",
          };
        }),
      );
      return;
    }

    setBookingSpecialistId(specialistId);
    const specialist = activeSpecialists.find(
      (item) => String(item.id) === specialistId,
    );
    if (!specialist) {
      return;
    }
    const assignedServiceIds = specialist.service_ids ?? [];
    setBookingLines((prev) =>
      prev.map((line) =>
        line.serviceId && !assignedServiceIds.includes(Number(line.serviceId))
          ? { ...line, serviceId: "", sum: "" }
          : line,
      ),
    );
  }

  function getBookingScheduleError(
    specialist: Specialist,
    dateValue: string,
    startTime: string,
    durationMinutes: number,
  ) {
    const date = new Date(`${dateValue}T12:00:00`);
    if (Number.isNaN(date.getTime())) return "Выберите корректную дату записи";
    const day = getScheduleForDate(
      normalizeWorkingSchedule(specialist.working_schedule),
      date,
    );
    const startMinutes = toMinutes(startTime);
    if (!day || day.is_day_off)
      return "У специалиста выходной в выбранный день";
    if (startMinutes == null) return "Выберите время начала записи";
    const endMinutes = startMinutes + durationMinutes;
    const workStart = toMinutes(day.start_time);
    const workEnd = toMinutes(day.end_time);
    if (
      workStart == null ||
      workEnd == null ||
      startMinutes < workStart ||
      endMinutes > workEnd
    ) {
      return "Время записи выходит за рабочий график специалиста";
    }
    if (
      day.breaks.some((scheduleBreak) => {
        const breakStart = toMinutes(scheduleBreak.start_time);
        const breakEnd = toMinutes(scheduleBreak.end_time);
        return (
          breakStart != null &&
          breakEnd != null &&
          startMinutes < breakEnd &&
          breakStart < endMinutes
        );
      })
    ) {
      return "Запись пересекается с перерывом специалиста";
    }
    return "";
  }

  function onSumChange(lineId: number, value: string) {
    setBookingLines((prev) =>
      prev.map((line) => (line.id === lineId ? { ...line, sum: value } : line)),
    );
  }

  function updateBookingLine(lineId: number, patch: Partial<BookingLine>) {
    setBookingLines((previousLines) =>
      previousLines.map((line) =>
        line.id === lineId ? { ...line, ...patch } : line,
      ),
    );
  }

  function addBookingLine() {
    setBookingLines((previousLines) => [
      ...previousLines,
      createBookingLine(Date.now() + previousLines.length),
    ]);
  }

  function removeBookingLine(lineId: number) {
    setModalError("");
    setBookingLines((prev) =>
      prev.length === 1 ? prev : prev.filter((line) => line.id !== lineId),
    );
  }

  async function submitBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmittingBooking) return;
    setModalError("");

    if (!partnerEmail) {
      setModalError("Не удалось определить партнера");
      return;
    }
    if (selectedPassService) {
      const line = bookingLines[0];
      if (bookingLines.length !== 1 || !line.specialistId || passVisits.length !== selectedPassService.visit_count || passVisits.some((visit) => !visit.date || !visit.time)) {
        setModalError("Выберите специалиста, даты и время всех посещений абонемента");
        return;
      }
      const body = {
        service_id: selectedPassService.id,
        specialist_id: Number(line.specialistId),
        client_name: bookingClientName.trim(),
        client_phone: bookingPhone.trim(),
        visits: passVisits.map((visit) => `${visit.date}T${visit.time}:00`).sort(),
      };
      const payload = JSON.stringify(body);
      if (passRequestRef.current.payload !== payload) {
        passRequestRef.current = { payload, id: createRequestId() };
      }
      setIsSubmittingBooking(true);
      try {
        const response = await fetch(`${API_BASE}/partner/bookings/passes/`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Partner-Email": partnerEmail, "X-Tenant": tenant },
          body: JSON.stringify({ ...body, request_id: passRequestRef.current.id }),
        });
        if (!response.ok) {
          const error: { message?: string } = await response.json();
          setModalError(error.message || "Не удалось создать абонемент");
          return;
        }
        setIsBookingModalOpen(false);
        await loadDirectory();
      } catch {
        setModalError("Не удалось подтвердить создание абонемента. Повторите сохранение: дубли не будут созданы.");
      } finally {
        setIsSubmittingBooking(false);
      }
      return;
    }

    const isEditMode = bookingModalMode === "edit" && editingBookingId != null;
    const requests: Array<{
      path: string;
      method: "POST" | "PATCH";
      body: {
        specialist: string;
        service: string;
        serviceIds: number[];
        clientName: string;
        clientPhone: string;
        startTime: string;
      };
    }> = [];

    if (isEditMode) {
      const selectedServices = bookingLines
        .map(
          (line) =>
            bookableServices.find(
              (item) => String(item.id) === line.serviceId,
            ) ?? null,
        )
        .filter((item): item is Service => Boolean(item));
      const specialist = activeSpecialists.find(
        (item) => String(item.id) === bookingSpecialistId,
      );

      if (!selectedServices.length || !specialist) {
        setModalError("Заполните обязательные поля записи");
        return;
      }
      if (
        selectedServices.some(
          (service) => !(specialist.service_ids ?? []).includes(service.id),
        )
      ) {
        setModalError("Выбранный специалист не оказывает эту услугу");
        return;
      }

      const scheduleError = getBookingScheduleError(
        specialist,
        bookingDate,
        bookingStartTime,
        selectedServices.reduce(
          (total, service) =>
            total +
            (service.duration_minutes && service.duration_minutes > 0
              ? service.duration_minutes
              : 60),
          0,
        ),
      );
      if (scheduleError) {
        setModalError(scheduleError);
        return;
      }

      requests.push({
        path: `/api/partner/bookings/${editingBookingId}/`,
        method: "PATCH",
        body: {
          specialist: specialist.full_name,
          service: selectedServices
            .map((service) => service.name.trim())
            .filter(Boolean)
            .join("\n"),
          serviceIds: selectedServices.map((service) => service.id),
          clientName: bookingClientName.trim(),
          clientPhone: bookingPhone.trim(),
          startTime: `${bookingDate}T${bookingStartTime}:00`,
        },
      });
    } else {
      const newBookings: Array<{
        service: Service;
        specialist: Specialist;
        startsAt: string;
        durationMinutes: number;
      }> = [];

      for (const line of bookingLines) {
        const service = bookableServices.find(
          (item) => String(item.id) === line.serviceId,
        );
        const specialist = activeSpecialists.find(
          (item) => String(item.id) === line.specialistId,
        );
        if (!service || !specialist || !line.date || !line.startTime) {
          setModalError(
            "Заполните услугу, специалиста, дату и время для каждой записи",
          );
          return;
        }
        if (!(specialist.service_ids ?? []).includes(service.id)) {
          setModalError("Выбранный специалист не оказывает эту услугу");
          return;
        }

        const durationMinutes =
          service.duration_minutes && service.duration_minutes > 0
            ? service.duration_minutes
            : 60;
        const scheduleError = getBookingScheduleError(
          specialist,
          line.date,
          line.startTime,
          durationMinutes,
        );
        if (scheduleError) {
          setModalError(`${service.name}: ${scheduleError}`);
          return;
        }

        newBookings.push({
          service,
          specialist,
          startsAt: `${line.date}T${line.startTime}:00`,
          durationMinutes,
        });
      }

      if (!newBookings.length) {
        setModalError("Добавьте хотя бы одну услугу");
        return;
      }

      for (
        let firstIndex = 0;
        firstIndex < newBookings.length;
        firstIndex += 1
      ) {
        const firstBooking = newBookings[firstIndex];
        const firstStart = new Date(firstBooking.startsAt).getTime();
        const firstEnd = firstStart + firstBooking.durationMinutes * 60_000;
        for (
          let secondIndex = firstIndex + 1;
          secondIndex < newBookings.length;
          secondIndex += 1
        ) {
          const secondBooking = newBookings[secondIndex];
          const secondStart = new Date(secondBooking.startsAt).getTime();
          const secondEnd =
            secondStart + secondBooking.durationMinutes * 60_000;
          if (firstStart < secondEnd && secondStart < firstEnd) {
            setModalError(
              "Услуги одного клиента не могут пересекаться по времени",
            );
            return;
          }
        }
      }

      requests.push(
        ...newBookings.map((booking) => ({
          path: "/api/partner/bookings/",
          method: "POST" as const,
          body: {
            specialist: booking.specialist.full_name,
            service: booking.service.name.trim(),
            serviceIds: [booking.service.id],
            clientName: bookingClientName.trim(),
            clientPhone: bookingPhone.trim(),
            startTime: booking.startsAt,
          },
        })),
      );
    }

    setIsSubmittingBooking(true);
    try {
      for (const request of requests) {
        const response = await fetch(request.path, {
          method: request.method,
          headers: {
            "Content-Type": "application/json",
            "X-Partner-Email": partnerEmail,
          },
          body: JSON.stringify(request.body),
        });

        if (!response.ok) {
          let message = "Не удалось добавить запись";
          try {
            const payload = (await response.json()) as { message?: string };
            if (payload?.message?.trim()) {
              message = payload.message.trim();
            }
          } catch {
            // ignore parse errors and show fallback message
          }
          setModalError(message);
          return;
        }
      }

      setIsBookingModalOpen(false);
      await loadDirectory();
    } catch {
      setModalError("Не удалось добавить запись");
    } finally {
      setIsSubmittingBooking(false);
    }
  }

  function moveDate(step: number) {
    setSelectedDate((prev) => {
      const next = new Date(prev);
      next.setDate(prev.getDate() + step);
      setCalendarMonth(new Date(next.getFullYear(), next.getMonth(), 1));
      return next;
    });
  }

  function openDatePicker() {
    setCalendarMonth(
      new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
    );
    setIsDatePickerOpen((previous) => !previous);
  }

  function openBulkScheduleModal() {
    const specialist = activeSpecialists[0];
    setScheduleSpecialistId(specialist ? String(specialist.id) : "");
    setBulkScheduleDraft(
      specialist
        ? normalizeWorkingSchedule(specialist.working_schedule)
        : defaultWorkingSchedule(),
    );
    setBulkScheduleError("");
    setCalendarMonth(
      new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
    );
    setSelectedScheduleDateKeys([]);
    resetScheduleRepeat();
    setIsBulkScheduleOpen(true);
  }

  function resetScheduleRepeat() {
    setScheduleRepeat(null);
    setRepeatedScheduleDateKeys([]);
  }

  function toggleScheduleRepeat() {
    setBulkScheduleError("");
    if (scheduleRepeat && isScheduleRepeatChecked) {
      setBulkScheduleDraft(scheduleRepeat.draft);
      setSelectedScheduleDateKeys(scheduleRepeat.selectedDateKeys);
      setRepeatedScheduleDateKeys((previous) =>
        previous.filter((dateKey) => !scheduleRepeat.filledDateKeys.includes(dateKey)),
      );
      setScheduleRepeat(null);
      return;
    }
    const repeated = repeatScheduleForMonth(bulkScheduleDraft, calendarMonth);
    setScheduleRepeat({
      monthKey: calendarMonthKey,
      draft: bulkScheduleDraft,
      selectedDateKeys: selectedScheduleDateKeys,
      filledDateKeys: repeated.dateKeys,
    });
    setBulkScheduleDraft(repeated.schedule);
    setRepeatedScheduleDateKeys((previous) =>
      Array.from(new Set([...previous, ...repeated.dateKeys])),
    );
    setSelectedScheduleDateKeys([]);
  }

  function changeScheduleSpecialist(specialistId: string) {
    const specialist = activeSpecialists.find(
      (item) => String(item.id) === specialistId,
    );
    setScheduleSpecialistId(specialistId);
    if (specialist) {
      setBulkScheduleDraft(normalizeWorkingSchedule(specialist.working_schedule));
      resetScheduleRepeat();
    }
    setBulkScheduleError("");
  }

  function hasBookingsOnSelectedDates() {
    const targetSpecialists = isApplyingScheduleToAll
      ? activeSpecialists
      : activeSpecialists.filter(
          (item) => String(item.id) === scheduleSpecialistId,
        );
    const specialistNames = new Set(
      targetSpecialists.map((specialist) =>
        specialist.full_name.trim().toLowerCase(),
      ),
    );
    if (!specialistNames.size) {
      return false;
    }
    return bookings.some((booking) => {
      if (
        !specialistNames.has(
          (booking.manager_name || "").trim().toLowerCase(),
        )
      ) {
        return false;
      }
      const parsed = parseBookingDateTime(booking.starts_at);
      if (!parsed || !selectedScheduleDateKeys.includes(parsed.dateKey)) {
        return false;
      }
      return true;
    });
  }

  function toggleSelectedDayOff(day: WorkingDaySchedule) {
    if (!day.is_day_off && hasBookingsOnSelectedDates()) {
      setBulkScheduleError(
        "В расписании на этот день есть записи. День нельзя сделать выходным",
      );
      return;
    }
    updateSelectedScheduleDays({
      is_day_off: !day.is_day_off,
      start_time: day.is_day_off ? "09:00" : "",
      end_time: day.is_day_off ? "18:00" : "",
      discount_start: "",
      discount_end: "",
      discount_windows: [],
      breaks: day.is_day_off
        ? [{ name: "Обед", start_time: "13:00", end_time: "14:00" }]
        : [],
    });
  }

  function updateSelectedScheduleDays(patch: Partial<WorkingDaySchedule>) {
    setBulkScheduleError("");
    setBulkScheduleDraft((previous) => {
      const remaining = previous.filter(
        (item) => !item.date || !selectedScheduleDateKeys.includes(item.date),
      );
      const overrides = selectedScheduleDateKeys.map((dateKey) => {
        const date = new Date(`${dateKey}T12:00:00`);
        const current =
          getScheduleForDate(previous, date) ?? defaultWorkingSchedule()[0];
        return {
          ...current,
          ...patch,
          date: dateKey,
          day: toWorkingDayKey(date),
        };
      });
      return [...remaining, ...overrides];
    });
  }

  function updatePromotionWindows(windows: PromotionWindow[]) {
    const normalizedWindows = [...windows].sort((left, right) =>
      left.start_time.localeCompare(right.start_time),
    );
    updateSelectedScheduleDays({
      discount_windows: normalizedWindows,
      discount_start: normalizedWindows[0]?.start_time ?? "",
      discount_end: normalizedWindows[0]?.end_time ?? "",
    });
  }

  function togglePromotion(day: WorkingDaySchedule) {
    const windows = getPromotionWindows(day);
    if (windows.length) {
      updatePromotionWindows([]);
      return;
    }
    updatePromotionWindows([
      {
        start_time: day.start_time,
        end_time: day.end_time,
      },
    ]);
  }

  function addPromotionWindow(day: WorkingDaySchedule) {
    const window = findNextPromotionWindow(day);
    if (!window) {
      setBulkScheduleError("Нет свободного времени для еще одного интервала акции");
      return;
    }
    updatePromotionWindows([...getPromotionWindows(day), window]);
  }

  function setScheduleDateSelection(dateKeys: string[], preferredDateKey: string) {
    setSelectedScheduleDateKeys(dateKeys);
    setBulkScheduleError("");
    const activeKey = dateKeys.includes(preferredDateKey) ? preferredDateKey : dateKeys[0];
    if (activeKey) setSelectedDate(new Date(`${activeKey}T12:00:00`));
  }

  function toggleScheduleDate(date: Date) {
    const dateKey = formatDateInputValue(date);
    setScheduleDateSelection(toggleCalendarDate(selectedScheduleDateKeys, dateKey), dateKey);
  }

  function validateBulkSchedule() {
    for (const day of bulkScheduleDraft) {
      if (day.is_day_off) continue;
      if (!day.start_time || !day.end_time || day.start_time >= day.end_time) {
        return "Проверьте рабочее время в каждом рабочем дне";
      }
      const promotionWindows = getPromotionWindows(day);
      if (
        promotionWindows.some(
          (window) =>
            !window.start_time ||
            !window.end_time ||
            !(
              day.start_time <= window.start_time &&
              window.start_time < window.end_time &&
              window.end_time <= day.end_time
            ),
        )
      ) {
        return "Каждый интервал акции должен быть внутри рабочего времени";
      }
      const sortedPromotionWindows = [...promotionWindows].sort((left, right) =>
        left.start_time.localeCompare(right.start_time),
      );
      if (
        sortedPromotionWindows.some(
          (window, index) =>
            index > 0 && window.start_time < sortedPromotionWindows[index - 1].end_time,
        )
      ) {
        return "Интервалы акции не должны пересекаться";
      }
      if (
        day.breaks.some(
          (scheduleBreak) =>
            !scheduleBreak.start_time ||
            !scheduleBreak.end_time ||
            !(
              day.start_time <= scheduleBreak.start_time &&
              scheduleBreak.start_time < scheduleBreak.end_time &&
              scheduleBreak.end_time <= day.end_time
            ),
        )
      ) {
        return "Каждый перерыв должен быть внутри рабочего времени";
      }
      const sortedBreaks = [...day.breaks].sort((left, right) =>
        left.start_time.localeCompare(right.start_time),
      );
      if (
        sortedBreaks.some(
          (scheduleBreak, index) =>
            index > 0 &&
            scheduleBreak.start_time < sortedBreaks[index - 1].end_time,
        )
      ) {
        return "Перерывы не должны пересекаться";
      }
    }
    return "";
  }

  async function submitBulkSchedule() {
    if (!selectedScheduleDateKeys.length && !repeatedScheduleDateKeys.length) {
      setBulkScheduleError("Выберите хотя бы одну дату");
      return;
    }
    const targetSpecialists = isApplyingScheduleToAll
      ? activeSpecialists
      : activeSpecialists.filter(
          (item) => String(item.id) === scheduleSpecialistId,
        );
    if (!partnerEmail || isSavingBulkSchedule || !targetSpecialists.length) {
      setBulkScheduleError(
        isApplyingScheduleToAll
          ? "Нет активных специалистов для применения графика"
          : "Выберите специалиста",
      );
      return;
    }
    const validationError = validateBulkSchedule();
    if (validationError) {
      setBulkScheduleError(validationError);
      return;
    }

    setIsSavingBulkSchedule(true);
    try {
      const response = await fetch(`${API_BASE}/partner/specialists/schedule/`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Tenant": tenant, "X-Partner-Email": partnerEmail },
        body: JSON.stringify({ items: targetSpecialists.map((specialist) => ({
          specialist_id: specialist.id,
          working_schedule: isApplyingScheduleToAll
            ? applySelectedDatesToSchedule(
                normalizeWorkingSchedule(specialist.working_schedule),
                bulkScheduleDraft,
                Array.from(new Set([...selectedScheduleDateKeys, ...repeatedScheduleDateKeys])),
              )
            : bulkScheduleDraft,
        })) }),
      });
      if (!response.ok) {
        const payload: { message?: string } = await response.json();
        setBulkScheduleError(payload.message || "Не удалось сохранить график");
        return;
      }
      setIsBulkScheduleOpen(false);
      await loadDirectory();
    } catch {
      setBulkScheduleError("Не удалось подключиться к серверу. График не подтверждён; повторите сохранение.");
    } finally {
      setIsSavingBulkSchedule(false);
    }
  }

  return (
    <section className={styles.content}>
      <div className={styles.headerRow}>
        <div>
          <h2 className={styles.pageTitle}>Расписание и записи</h2>
          <p className={styles.pageSubtitle}>Управление записями клиентов</p>
        </div>

        <div className={styles.actions}>
          {capabilities.allows_group_services || capabilities.has_individual_passes ? <Link href={`/partner/dashboard/groups?${new URLSearchParams({ return_to: scheduleHref(formatDateInputValue(selectedDate), scheduleViewSpecialistId) })}`} className={styles.settingsButton}>{capabilities.allows_group_services ? "Группы и абонементы" : "Абонементы"}</Link> : null}
          <select
            className={styles.scheduleViewFilter}
            value={scheduleViewSpecialistId}
            onChange={(event) =>
              setScheduleViewSpecialistId(event.target.value)
            }
            aria-label="Отображение расписания"
          >
            <option value={ALL_SPECIALISTS_VALUE}>{capabilities.is_restaurant ? "Все столики" : "Все специалисты"}</option>
            {activeSpecialists.map((specialist) => (
              <option key={specialist.id} value={String(specialist.id)}>
                {specialist.full_name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={styles.settingsButton}
            onClick={openBulkScheduleModal}
            disabled={capabilities.is_restaurant || !partnerEmail || !activeSpecialists.length}
          >
            <img src="/setting.svg" alt="" aria-hidden />
            <span>Составить график работы</span>
          </button>
          <button
            type="button"
            className={styles.addButton}
            onClick={openBookingModal}
          >
            <span className={styles.plus}>+</span>
            <span>Добавить запись</span>
          </button>
        </div>
      </div>

      <section className={styles.dateCard} ref={datePickerRef}>
        <button
          type="button"
          className={styles.dateArrow}
          onClick={() => moveDate(isWeeklyScheduleView ? -7 : -1)}
          aria-label={
            isWeeklyScheduleView ? "Предыдущая неделя" : "Предыдущий день"
          }
        >
          &lt;
        </button>
        <button
          type="button"
          className={styles.dateBody}
          onClick={openDatePicker}
          aria-label="Выбрать дату"
        >
          <p className={styles.dateTitle}>
            {isWeeklyScheduleView
              ? formatWeekTitle(weekDates)
              : formatDateTitle(selectedDate)}
          </p>
          <p className={styles.dateWeekday}>
            {isWeeklyScheduleView
              ? "Понедельник - Воскресенье"
              : RUS_WEEKDAY[selectedDay]}
          </p>
        </button>
        <button
          type="button"
          className={styles.dateArrow}
          onClick={() => moveDate(isWeeklyScheduleView ? 7 : 1)}
          aria-label={
            isWeeklyScheduleView ? "Следующая неделя" : "Следующий день"
          }
        >
          &gt;
        </button>
        {isDatePickerOpen ? (
          <div
            className={styles.calendarPopover}
            role="dialog"
            aria-label="Выбор даты"
          >
            <header className={styles.calendarHeader}>
              <button
                type="button"
                onClick={() =>
                  setCalendarMonth(
                    (month) =>
                      new Date(month.getFullYear(), month.getMonth() - 1, 1),
                  )
                }
                aria-label="Предыдущий месяц"
              >
                ‹
              </button>
              <strong>{`${RUS_MONTH[calendarMonth.getMonth()]} ${calendarMonth.getFullYear()}`}</strong>
              <button
                type="button"
                onClick={() =>
                  setCalendarMonth(
                    (month) =>
                      new Date(month.getFullYear(), month.getMonth() + 1, 1),
                  )
                }
                aria-label="Следующий месяц"
              >
                ›
              </button>
            </header>
            <div className={styles.calendarWeekdays}>
              {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => (
                <span key={day}>{day}</span>
              ))}
            </div>
            <div className={styles.calendarDays}>
              {calendarDays.map((date) => {
                const isCurrentMonth =
                  date.getMonth() === calendarMonth.getMonth();
                const isSelected =
                  formatDateInputValue(date) ===
                  formatDateInputValue(selectedDate);
                return (
                  <button
                    key={formatDateInputValue(date)}
                    type="button"
                    className={`${styles.calendarDay} ${isCurrentMonth ? "" : styles.calendarDayMuted} ${isSelected ? styles.calendarDaySelected : ""}`}
                    onClick={() => {
                      setSelectedDate(date);
                      setCalendarMonth(
                        new Date(date.getFullYear(), date.getMonth(), 1),
                      );
                      setIsDatePickerOpen(false);
                    }}
                  >
                    {date.getDate()}
                  </button>
                );
              })}
            </div>
            <div className={styles.calendarFooter}>
              <button
                type="button"
                className={styles.calendarTodayButton}
                onClick={() => {
                  const today = new Date();
                  setSelectedDate(today);
                  setCalendarMonth(new Date(today.getFullYear(), today.getMonth(), 1));
                  setIsDatePickerOpen(false);
                }}
              >
                Сегодня
              </button>
            </div>
          </div>
        ) : null}
      </section>
      {directoryError ? <p className={styles.modalError} role="alert">{directoryError} <button type="button" onClick={() => void loadDirectory()}>Повторить загрузку</button></p> : null}

      <section className={styles.tableWrap}>
        <div className={styles.timeRail}>
          <div className={`${styles.timeRailHeader} ${styles.sticky}`}>
            Время
          </div>
          {scheduleHours.hours.map((hour) => (
            <div key={`time-${hour}`} className={styles.timeMark}>
              <span
                className={styles.timeMarkLabel}
              >{`${String(hour).padStart(2, "0")}:00`}</span>
            </div>
          ))}
          <div className={styles.timeMarkEnd}>
            <span
              className={styles.timeMarkLabel}
            >{`${String(scheduleHours.endHour).padStart(2, "0")}:00`}</span>
          </div>
        </div>

        <div
          className={`${styles.gridSurface} ${isWeeklyScheduleView ? styles.weeklyGridSurface : ""}`}
        >
          <div
            className={styles.grid}
            style={{
              gridTemplateColumns: `repeat(${Math.max(scheduleColumns.length, 1)}, minmax(${isWeeklyScheduleView ? 96 : 180}px, 1fr))`,
            }}
          >
            {scheduleColumns.map((column) => (
              <div
                key={`header-${column.key}`}
                className={`${styles.headerCell} ${styles.sticky}`}
              >
                {isWeeklyScheduleView ? (
                  <>
                    <strong>{RUS_WEEKDAY[toWorkingDayKey(column.date)]}</strong>
                    <span className={styles.weekColumnDate}>
                      {`${column.date.getDate()} ${RUS_MONTH_SHORT[column.date.getMonth()]}`}
                    </span>
                  </>
                ) : (
                  <strong>{column.specialist.full_name}</strong>
                )}
              </div>
            ))}

            {scheduleHours.hours.map((hour) => {
              return (
                <Fragment key={`row-${hour}`}>
                  {scheduleColumns.map((column) => {
                    const slotEntries =
                      bookingsBySlot.get(`${hour}-${column.key}`) || [];
                    const daySchedule = scheduleDayByColumnKey.get(
                      column.key,
                    );
                    const slotState = getSpecialistSlotState(daySchedule, hour);
                    const slotStateClass =
                      styles[
                        `slotCell${slotState.tone.charAt(0).toUpperCase()}${slotState.tone.slice(1)}`
                      ];
                    const slotStateTextClass =
                      styles[
                        `slotStateText${slotState.tone.charAt(0).toUpperCase()}${slotState.tone.slice(1)}`
                      ];

                    return (
                      <div
                        key={`slot-${hour}-${column.key}`}
                        className={`${styles.slotCell} ${slotStateClass} ${slotEntries.length ? styles.slotCellWithBooking : ""}`}
                      >
                        {!slotEntries.length && slotState.tone === "break" ? (
                          <p
                            className={`${styles.slotStateText} ${slotStateTextClass}`}
                          >
                            Тех. перерыв
                          </p>
                        ) : null}
                        {slotEntries.map((entry) => {
                          if (entry.kind === "session") {
                            const session = entry.session;
                            const status = session.status === "cancelled" ? "cancelled" : groupBookingStatus(session.participants);
                            const tone = getStatusTone(status);
                            const promotion = session.status !== "cancelled" && isWithinPromotionWindow(daySchedule, hour * 60 + entry.minutes, hour * 60 + entry.minutes + entry.durationMinutes);
                            return <Link key={`session-${session.id}`} href={`/partner/dashboard/groups?${new URLSearchParams({ group: String(session.group_id), session: String(session.id), return_to: scheduleHref(formatDateInputValue(selectedDate), scheduleViewSpecialistId) })}`}
                              className={`${styles.bookingCard} ${styles[`bookingCard${tone.charAt(0).toUpperCase()}${tone.slice(1)}`]}`}
                              style={{ textDecoration: "none", marginTop: `${Math.min(SLOT_HEIGHT - 1, Math.max(0, Math.round((entry.minutes / 60) * SLOT_HEIGHT)))}px`, minHeight: `${Math.max(28, Math.round((entry.durationMinutes / 60) * SLOT_HEIGHT))}px` }}>
                              {promotion ? <span className={styles.bookingCrown} aria-label="Занятие в акционное время"><Crown size={18} /></span> : null}
                              <p className={styles.bookingStatus}>{session.status === "cancelled" ? "Занятие отменено" : status === "completed" ? "Занятие проведено" : status === "no_show" ? "Неявка участников" : session.occupied_places ? "Групповое занятие" : "Пустая группа"}</p>
                              <p className={styles.bookingService}>{session.group_name}{session.is_pass ? " · Абонемент" : ""}</p>
                              <p className={styles.bookingClient}>{session.occupied_places} / {session.capacity} участников</p>
                              <p className={styles.bookingClient}>{session.original_starts_at && session.original_starts_at !== session.starts_at ? "Разовый перенос · " : ""}{session.starts_at.slice(11, 16)}</p>
                            </Link>;
                          }
                          const { basePrice, finalPrice } = getBookingPrices(entry.booking);
                          const hasDiscount = basePrice != null && finalPrice != null && finalPrice < basePrice;
                          const hasPromotion = hasDiscount || entry.booking.pricing_details?.some((detail) => detail.discount_window) ||
                            isWithinPromotionWindow(daySchedule, hour * 60 + entry.minutes, hour * 60 + entry.minutes + entry.durationMinutes);

                          return <article
                            key={entry.booking.id}
                            className={`${styles.bookingCard} ${styles[`bookingCard${getStatusTone(entry.booking.status).charAt(0).toUpperCase()}${getStatusTone(entry.booking.status).slice(1)}`]}`}
                            onClick={() => openDetailsModal(bookings.find((item) => item.id === entry.booking.id) || entry.booking)}
                            style={{
                              marginTop: `${Math.min(SLOT_HEIGHT - 1, Math.max(0, Math.round((entry.minutes / 60) * SLOT_HEIGHT)))}px`,
                              minHeight: `${Math.max(28, Math.round((entry.durationMinutes / 60) * SLOT_HEIGHT))}px`,
                            }}
                          >
                            {hasPromotion ? <span className={styles.bookingCrown} role="img" aria-label={hasDiscount ? "Скидка применена" : "Запись в акционное время, скидка не применена"} title={hasDiscount ? "Скидка применена" : "Акционное время. Стоимость — по сохранённой цене записи."}><Crown size={18} /></span> : null}
                            <button
                              type="button"
                              className={styles.bookingEditButton}
                              onClick={(event) => {
                                event.stopPropagation();
                                openDetailsModal(bookings.find((item) => item.id === entry.booking.id) || entry.booking);
                              }}
                              aria-label="Посмотреть запись"
                            >
                              <img src="/change.svg" alt="" aria-hidden />
                            </button>
                            <p className={styles.bookingStatus}>
                              {getStatusLabel(entry.booking.status)}
                            </p>
                            <p className={styles.bookingService}>
                              {entry.booking.service_name}
                            </p>
                            <p className={styles.bookingClient}>
                              {entry.booking.group_session ? `Группа · ${entry.booking.group_session.occupied_places}/${entry.booking.group_session.capacity}` : entry.booking.client_name}
                            </p>
                            {entry.booking.booking_pass ? <p className={styles.bookingClient}>Абонемент · {entry.booking.booking_pass.visit_number}/{entry.booking.booking_pass.visit_count}</p> : null}
                            {entry.booking.restaurant ? <><p className={styles.bookingClient}>{entry.booking.restaurant.party_size} гостей{entry.booking.calendar_extension ? " · Автопродление" : ""}</p>{entry.booking.restaurant.notice ? <p className={styles.helperError}>Требуется внимание менеджера</p> : null}</> : null}
                            {basePrice != null ? (
                              <p className={styles.bookingPrice}>
                                {hasDiscount ? (
                                  <>
                                    <s>{`${basePrice.toLocaleString("ru-RU")} т`}</s>
                                    <strong>{`${finalPrice.toLocaleString("ru-RU")} т`}</strong>
                                  </>
                                ) : (
                                  <strong>{`${basePrice.toLocaleString("ru-RU")} т`}</strong>
                                )}
                              </p>
                            ) : null}
                          </article>;
                        })}
                      </div>
                    );
                  })}
                </Fragment>
              );
            })}
          </div>
        </div>

        {activeSpecialists.length === 0 ? (
          <div className={styles.emptyState}>
            Нет активных специалистов для отображения графика.
          </div>
        ) : null}
      </section>

      <section className={styles.passEditor} aria-label="История записей">
        <details><summary>История записей и клиентов · {bookings.length}</summary>
          <label>Поиск клиента<input aria-label="Поиск в истории записей" value={historyQuery} placeholder="Имя или телефон" onChange={(event) => setHistoryQuery(event.target.value)} /></label>
          {capabilities.is_restaurant && bookings.some((booking) => !booking.restaurant && !booking.group_session && calendarBookingVisible(booking.status)) ? <p className={styles.helperError}>Старые записи без назначенного столика сохранены ниже. Откройте запись и перенесите её на бронь столика, указав количество гостей.</p> : null}
          {bookings.filter((booking) => `${booking.client_name} ${booking.client_phone}`.toLowerCase().includes(historyQuery.trim().toLowerCase())).map((booking) => <button key={booking.id} type="button" className={styles.passVisitLink} onClick={() => openDetailsModal(booking)}>
            {booking.starts_at.slice(0, 10)} · {booking.starts_at.slice(11, 16)} · {booking.client_name} · {booking.service_name} · {getStatusLabel(booking.status)}{booking.booking_pass ? " · Абонемент" : ""}
          </button>)}
        </details>
      </section>
      {isBookingModalOpen && capabilities.is_restaurant ? <RestaurantBookingForm email={partnerEmail} services={services} date={formatDateInputValue(selectedDate)} booking={bookingModalMode === "edit" ? bookings.find((item) => item.id === editingBookingId) : undefined} onClose={closeBookingModal} onSaved={loadDirectory} /> : null}
      {detailsBooking?.restaurant ? <RestaurantBookingDetails email={partnerEmail} booking={detailsBooking} onClose={() => setDetailsBooking(null)} onSaved={loadDirectory} onMove={() => { setDetailsBooking(null); openEditBookingModal(detailsBooking); }} /> : null}
      {isBookingModalOpen && !capabilities.is_restaurant ? (
        <div
          className={styles.modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-label={
            isAddingGroupParticipant ? "Добавить участника" : bookingModalMode === "edit"
              ? "Редактировать запись"
              : "Добавить запись"
          }
        >
          <form
            className={styles.bookingModal}
            onSubmit={submitBooking}
            style={bookingModalDrag.modalStyle}
          >
            <header
              className={styles.bookingHeader}
              {...bookingModalDrag.dragHandleProps}
            >
              <div className={styles.bookingTitleWrap}>
                <img
                  src="/modal_icon.svg"
                  alt=""
                  aria-hidden
                  className={styles.bookingHeaderIcon}
                />
                <h3>
                  {isAddingGroupParticipant ? "Добавить участника" : bookingModalMode === "edit"
                    ? "Редактировать запись"
                    : "Добавить запись"}
                </h3>
              </div>
              <button
                type="button"
                className={styles.closeModalButton}
                onClick={closeBookingModal}
                aria-label="Закрыть"
              >
                ×
              </button>
            </header>

            <div className={styles.bookingBody}>
              <label className={styles.fieldBlock}>
                <span>ФИО *</span>
                <input
                  value={bookingClientName}
                  onChange={(event) => setBookingClientName(event.target.value)}
                  required
                  maxLength={120}
                />
              </label>

              <label className={styles.fieldBlock}>
                <span>Телефон *</span>
                <input
                  readOnly={editingPass}
                  value={bookingPhone}
                  onChange={(event) =>
                    setBookingPhone(formatRuPhone(event.target.value))
                  }
                  required
                  maxLength={24}
                  inputMode="tel"
                />
              </label>

              {bookingLines.map((line, index) => {
                const lineDiscount = bookingDiscountByLineId.get(line.id);
                const selectedService = bookableServices.find(
                  (service) => String(service.id) === line.serviceId,
                );
                const durationMinutes =
                  selectedService?.duration_minutes &&
                  selectedService.duration_minutes > 0
                    ? selectedService.duration_minutes
                    : 60;
                const availableServices =
                  (bookingModalMode === "edit"
                    ? availableServicesForSpecialist
                    : getServicesForSpecialist(line.specialistId))
                    .filter((service) => bookingModalMode === "edit" || isAddingGroupParticipant || service.service_type !== "group");
                const availableSpecialists = getSpecialistsForService(
                  line.serviceId,
                );
                const lineSpecialists =
                  bookingModalMode === "edit"
                    ? availableSpecialistsForService
                    : availableSpecialists;
                const lineSpecialistId =
                  bookingModalMode === "edit"
                    ? bookingSpecialistId
                    : line.specialistId;
                const lineDate =
                  bookingModalMode === "edit" ? bookingDate : line.date;
                const lineStartTime =
                  bookingModalMode === "edit"
                    ? bookingStartTime
                    : line.startTime;

                return (
                  <div
                    key={line.id}
                    className={`${styles.serviceLine} ${styles.independentServiceLine}`}
                  >
                    <div
                      className={`${styles.serviceRow} ${bookingLines.length > 1 ? styles.multipleBookingLineRow : ""}`}
                    >
                      <label className={styles.fieldBlock}>
                        <span>Услуга{index === 0 ? "" : ` ${index + 1}`}</span>
                        <select
                          disabled={isAddingGroupParticipant || editingPass}
                          value={line.serviceId}
                          onChange={(event) =>
                            onServiceChange(line.id, event.target.value)
                          }
                        >
                          <option value="">Выберите созданную услугу</option>
                          {availableServices.map((service) => (
                            <option key={service.id} value={String(service.id)}>
                              {service.name}{service.is_pass ? ` · Абонемент, ${service.visit_count} посещений` : ""}
                            </option>
                          ))}
                        </select>
                        {availableServices.length === 0 ? (
                          <span className={styles.helperError}>
                            Нет индивидуальных услуг. <Link href="/partner/dashboard/groups">Группы создаются отдельно</Link>.
                          </span>
                        ) : null}
                      </label>

                      <label
                        className={`${styles.fieldBlock} ${styles.sumField}`}
                      >
                        <span>Сумма</span>
                        <input
                          readOnly={isAddingGroupParticipant || Boolean(selectedPassService) || editingPass}
                          value={line.sum}
                          onChange={(event) =>
                            onSumChange(line.id, event.target.value)
                          }
                          inputMode="numeric"
                        />
                      </label>

                      {bookingLines.length > 1 ? (
                        <button
                          type="button"
                          className={styles.removeLineButton}
                          onClick={() => removeBookingLine(line.id)}
                          aria-label={`Удалить услугу ${index + 1}`}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>

                    <div
                      className={`${styles.specialistRow} ${bookingLines.length > 1 ? styles.multipleBookingLineRow : ""}`}
                    >
                      <label className={styles.fieldBlock}>
                        <span>Специалист</span>
                        <select
                          disabled={isAddingGroupParticipant}
                          value={lineSpecialistId}
                          onChange={(event) =>
                            bookingModalMode === "edit"
                              ? onSpecialistChange(event.target.value)
                              : onSpecialistChange(event.target.value, line.id)
                          }
                        >
                          <option value="">Выберите специалиста</option>
                          {lineSpecialists.map((specialist) => (
                            <option
                              key={specialist.id}
                              value={String(specialist.id)}
                            >
                              {specialist.full_name}
                            </option>
                          ))}
                        </select>
                        {line.serviceId && lineSpecialists.length === 0 ? (
                          <span className={styles.helperError}>
                            Нет специалистов для выбранной услуги
                          </span>
                        ) : null}
                      </label>

                      <label
                        className={`${styles.fieldBlock} ${styles.durationField}`}
                      >
                        <span>Длительность</span>
                        <input
                          value={
                            selectedService ? `${durationMinutes} мин` : ""
                          }
                          placeholder="-- мин"
                          readOnly
                        />
                      </label>
                    </div>

                    <div className={styles.dateTimeRow}>
                      <label className={styles.fieldBlock}>
                        <span>Дата</span>
                        <div className={styles.iconInputWrap}>
                          <img src="/calendar.svg" alt="" aria-hidden />
                          <input
                            disabled={isAddingGroupParticipant}
                            type="date"
                            value={lineDate}
                            onChange={(event) =>
                              bookingModalMode === "edit"
                                ? setBookingDate(event.target.value)
                                : updateBookingLine(line.id, {
                                    date: event.target.value,
                                  })
                            }
                            className={styles.dateTimeInput}
                          />
                        </div>
                      </label>

                      <label className={styles.fieldBlock}>
                        <span>Время начала</span>
                        <div className={styles.iconInputWrap}>
                          <img src="/schedule.svg" alt="" aria-hidden />
                          <AvailableTimeSelect
                            disabled={isAddingGroupParticipant}
                            date={lineDate}
                            specialistId={lineSpecialistId}
                            serviceIds={bookingModalMode === "edit" ? bookingLines.map((item) => item.serviceId).filter(Boolean).join(",") : line.serviceId}
                            phone={bookingPhone}
                            partnerEmail={partnerEmail}
                            excludeBookingId={bookingModalMode === "edit" ? editingBookingId : null}
                            value={lineStartTime}
                            onChange={(time) =>
                              bookingModalMode === "edit"
                                ? setBookingStartTime(time)
                                : updateBookingLine(line.id, {
                                    startTime: time,
                                  })
                            }
                            className={styles.dateTimeInput}
                          />
                        </div>
                      </label>
                    </div>

                    {lineDiscount && lineDiscount.discountPercent > 0 ? (
                      <p className={styles.discountHint}>
                        <span>С действующей подпиской на дату визита:</span>
                        <strong>{`${Math.round(lineDiscount.price * (1 - lineDiscount.discountPercent / 100)).toLocaleString("ru-RU")} т`}</strong>
                        <span>{`скидка ${lineDiscount.discountPercent}%`}</span>
                        <span>{`Без подписки — ${lineDiscount.price.toLocaleString("ru-RU")} т. Проверка подписки при сохранении.`}</span>
                      </p>
                    ) : null}
                  </div>
                );
              })}

              {selectedPassService ? <>
                <p className={styles.discountHint}>Цена {selectedPassService.pass_price_mode === "total" ? "за весь абонемент" : "за посещение"}: {Number(selectedPassService.price || 0).toLocaleString("ru-RU")} ₸. Итого: {(Number(selectedPassService.price || 0) * (selectedPassService.pass_price_mode === "total" ? 1 : selectedPassService.visit_count)).toLocaleString("ru-RU")} ₸.</p>
                <PassVisitEditor count={selectedPassService.visit_count} startDate={bookingLines[0]?.date || ""} startTime={bookingLines[0]?.startTime || ""} onStartTimeChange={(time) => updateBookingLine(bookingLines[0].id, { startTime: time })} specialistId={bookingLines[0]?.specialistId || ""} serviceId={String(selectedPassService.id)} phone={bookingPhone} partnerEmail={partnerEmail} visits={passVisits} onChange={setPassVisits} />
              </> : null}
              {bookingModalMode === "create" ? <p className={styles.discountHint}>Ручная запись — по полной стоимости, независимо от подписки и времени простоя.</p> : null}
              {!isAddingGroupParticipant && !selectedPassService && !editingPass ? <button
                type="button"
                className={styles.addMoreButton}
                onClick={addBookingLine}
              >
                <span>+</span>
                Добавить ещё
              </button> : isAddingGroupParticipant ? <p className={styles.discountHint}>Запись в выбранное групповое занятие. Свободное место проверяется при сохранении.</p> : null}

              {modalError ? (
                <p className={styles.modalError}>{modalError}</p>
              ) : null}

              <div className={styles.bookingFooter}>
                <button
                  type="button"
                  className={styles.cancelModalButton}
                  onClick={closeBookingModal}
                >
                  Отменить
                </button>
                <button
                  type="submit"
                  className={styles.submitModalButton}
                  disabled={!canSubmitBooking || isSubmittingBooking}
                >
                  {isSubmittingBooking
                    ? "Сохранение..."
                    : bookingModalMode === "edit"
                      ? "Сохранить"
                      : "Добавить запись"}
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}

      {detailsBooking && !detailsBooking.restaurant ? (
        <div
          className={styles.modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-label="Детали записи"
        >
          <section
            className={styles.detailsModal}
            style={bookingDetailsModalDrag.modalStyle}
          >
            <header
              className={styles.detailsHeader}
              {...bookingDetailsModalDrag.dragHandleProps}
            >
              <div className={styles.detailsTitle}>
                <img src="/modal_icon.svg" alt="" aria-hidden />
                <h3>Детали записи</h3>
              </div>
              <div className={styles.detailsHeaderActions}>
                <button
                  type="button"
                  className={styles.detailsMenuButton}
                  onClick={() => setIsDetailsMenuOpen((previous) => !previous)}
                  aria-label="Действия с записью"
                  aria-expanded={isDetailsMenuOpen}
                >
                  ⋯
                </button>
                {isDetailsMenuOpen ? (
                  <div className={styles.detailsMenu} role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsDetailsMenuOpen(false);
                        setDetailsBooking(null);
                        openEditBookingModal(detailsBooking);
                      }}
                    >
                      Редактировать
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className={styles.detailsMenuDanger}
                      onClick={() => {
                        setIsDetailsMenuOpen(false);
                        setIsDeleteConfirmOpen(true);
                      }}
                    >
                      {detailsBooking.booking_pass ? "Отменить посещение" : "Отменить запись"}
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  className={styles.closeModalButton}
                  onClick={() => {
                    setIsDetailsMenuOpen(false);
                    setDetailsBooking(null);
                  }}
                  aria-label="Закрыть"
                >
                  ×
                </button>
              </div>
            </header>

            <div className={styles.detailsBody}>
              {detailsBooking.booking_pass ? <section className={styles.passEditor}>
                <strong>Абонемент · посещение {detailsBooking.booking_pass.visit_number} из {detailsBooking.booking_pass.visit_count}</strong>
                <p>Посещено: {detailsBooking.booking_pass.completed_visits} из {detailsBooking.booking_pass.visit_count}. Стоимость пакета: {Number(detailsBooking.booking_pass.total_price).toLocaleString("ru-RU")} ₸.</p>
                {detailsBooking.booking_pass.visits.map((visit) => <button type="button" key={visit.id} className={styles.passVisitLink} onClick={() => {
                  const target = bookings.find((booking) => booking.id === visit.id);
                  if (target) openDetailsModal(target);
                  else setDetailsError("Посещение не загружено. Обновите расписание.");
                }}>#{visit.visit_number} · {new Date(visit.starts_at).toLocaleString("ru-RU")} · {getStatusLabel(visit.status)}</button>)}
                <p>Перенос и отмена изменяют только выбранное посещение. Стоимость сохраняется; неявка и отмена не учитываются в выручке.</p>
              </section> : null}
              {detailsBooking.group_session ? <GroupBookingDetails booking={detailsBooking} selectedIds={selectedParticipantIds} disabled={isUpdatingStatus} onToggle={(id) => setSelectedParticipantIds((current) => current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id])} /> : <>
              <div className={styles.clientSummary}>
                <div className={styles.clientAvatar}>
                  {detailsBooking.client_name
                    .trim()
                    .slice(0, 1)
                    .toUpperCase() || "К"}
                </div>
                <div>
                  <strong>{detailsBooking.client_name}</strong>
                  <span>{formatRuPhone(detailsBooking.client_phone)}</span>
                </div>
                <div className={styles.subscriptionStatus}>
                  <span>Подписка</span>
                  <strong>{detailsBooking.subscription_active ? "Активна" : "Нет"}</strong>
                </div>
              </div>

              <div className={styles.detailServices}>
                {detailsServices.map((service, index) => {
                  const minutesBeforeService = detailsServices
                    .slice(0, index)
                    .reduce(
                      (total, previousService) =>
                        total + previousService.durationMinutes,
                      0,
                    );
                  const serviceStart = addMinutesToTimeLabel(
                    detailsBooking.starts_at,
                    minutesBeforeService,
                  );
                  const serviceEnd = addMinutesToTimeLabel(
                    detailsBooking.starts_at,
                    minutesBeforeService + service.durationMinutes,
                  );

                  return (
                    <section
                      key={`${service.name}-${index}`}
                      className={styles.detailServiceCard}
                    >
                      <div>
                        <span>Услуга</span>
                        <strong>{service.name}</strong>
                      </div>
                      <div>
                        <span>Стоимость услуги</span>
                        <strong>
                          {service.price == null ? (
                            "-"
                          ) :
                            service.finalPrice != null &&
                            service.finalPrice < service.price ? (
                            <>
                              <s className={styles.oldPrice}>{`${service.price.toLocaleString("ru-RU")} т`}</s>
                              {`${service.finalPrice.toLocaleString("ru-RU")} т`}
                            </>
                          ) : service.discountPercent > 0 ? (
                            <>
                              <s
                                className={styles.oldPrice}
                              >{`${service.price.toLocaleString("ru-RU")} т`}</s>
                              {`${Math.round(service.price * (1 - service.discountPercent / 100)).toLocaleString("ru-RU")} т`}
                            </>
                          ) : (
                            `${service.price.toLocaleString("ru-RU")} т`
                          )}
                        </strong>
                      </div>
                      <div>
                        <span>Дата и время</span>
                        <strong>{`${formatDateTitle(new Date(detailsBooking.starts_at))}, ${serviceStart} - ${serviceEnd}`}</strong>
                      </div>
                      <div>
                        <span>Ресурс</span>
                        <strong className={styles.resourceValue}>
                          <b>
                            {detailsSpecialist?.photo_url ? (
                              <img src={detailsSpecialist.photo_url} alt="" />
                            ) : (
                              detailsSpecialist?.full_name
                                .slice(0, 1)
                                .toUpperCase() || "С"
                            )}
                          </b>
                          {detailsBooking.manager_name || "Не назначен"}
                        </strong>
                      </div>
                      <div>
                        <span>Статус</span>
                        <strong
                          className={
                            styles[
                              `detailStatus${getStatusTone(detailsBooking.status).charAt(0).toUpperCase()}${getStatusTone(detailsBooking.status).slice(1)}`
                            ]
                          }
                        >
                          {getStatusLabel(detailsBooking.status)}
                        </strong>
                      </div>
                    </section>
                  );
                })}
              </div>

              <div className={styles.totalRow}>
                <span>Общая сумма</span>
                {(() => {
                  const hasPriceSnapshot = Boolean(
                    detailsBooking.pricing_details?.length,
                  );
                  const snapshotTotal = Number(detailsBooking.base_price);
                  const snapshotDiscountedTotal = Number(
                    detailsBooking.final_price,
                  );
                  const total =
                    hasPriceSnapshot && Number.isFinite(snapshotTotal)
                      ? snapshotTotal
                      : detailsServices.reduce(
                          (sum, service) => sum + (service.price || 0),
                          0,
                        );
                  const discountedTotal =
                    hasPriceSnapshot && Number.isFinite(snapshotDiscountedTotal)
                      ? snapshotDiscountedTotal
                      : Math.round(
                          detailsServices.reduce(
                            (sum, service) =>
                              sum +
                              (service.price || 0) *
                                (1 - service.discountPercent / 100),
                            0,
                          ),
                        );

                  return discountedTotal < total ? (
                    <strong className={styles.totalWithDiscount}>
                      <b>{`${discountedTotal.toLocaleString("ru-RU")} т`}</b>
                      <s>{`${total.toLocaleString("ru-RU")} т`}</s>
                    </strong>
                  ) : (
                    <strong>{`${total.toLocaleString("ru-RU")} т`}</strong>
                  );
                })()}
              </div>
              <div className={styles.commentBlock}>
                <span>Комментарий</span>
                <p>Комментарий не добавлен</p>
              </div>
              </>}
              {detailsError ? <p className={styles.modalError} role="alert">{detailsError}</p> : null}
              {detailsBooking.group_session ? (
                <button type="button" className={styles.addMoreButton}
                  onClick={() => openGroupParticipantModal(detailsBooking)}
                  disabled={isUpdatingStatus || detailsBooking.group_session.available_places <= 0 ||
                    new Date(detailsBooking.starts_at).getTime() <= Date.now() ||
                    !detailsBooking.group_session.participants.some((participant) => getStatusTone(participant.status) === "warning")}
                >Добавить участника</button>
              ) : null}
            </div>

            <footer className={styles.detailsFooter}>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => void updateBookingStatus("no_show")}
                disabled={isUpdatingStatus || (Boolean(detailsBooking.group_session) && selectedParticipantIds.length === 0)}
              >
                {detailsBooking.group_session ? "Отметить неявку" : "Неявка"}
              </button>
              <button
                type="button"
                className={styles.completeButton}
                onClick={() => void updateBookingStatus("completed")}
                disabled={isUpdatingStatus || (Boolean(detailsBooking.group_session) && selectedParticipantIds.length === 0)}
              >
                {isUpdatingStatus ? "Сохранение..." : detailsBooking.group_session ? "Завершить визит" : "Оплачен"}
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {isDeleteConfirmOpen && detailsBooking ? (
        <div
          className={styles.modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-label="Удаление записи"
        >
          <section
            className={styles.confirmModal}
            style={deleteBookingModalDrag.modalStyle}
          >
            <header
              className={styles.confirmHeader}
              {...deleteBookingModalDrag.dragHandleProps}
            >
              <h3>{detailsBooking.booking_pass ? "Отменить посещение?" : "Отменить запись?"}</h3>
              <button
                type="button"
                className={styles.confirmCloseButton}
                onClick={() => setIsDeleteConfirmOpen(false)}
                aria-label="Закрыть"
              >
                ×
              </button>
            </header>
            <p>
              {detailsBooking.booking_pass ? "Посещение будет отменено, но останется в истории абонемента. Другие посещения не изменятся." : "Запись исчезнет из календаря, но останется в истории записей и клиента."}
            </p>
            {detailsError ? <p className={styles.modalError} role="alert">{detailsError}</p> : null}
            <div className={styles.confirmActions}>
              <button
                type="button"
                className={styles.noShowButton}
                onClick={() => setIsDeleteConfirmOpen(false)}
                disabled={isDeletingBooking}
              >
                Отменить
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => void deleteBooking()}
                disabled={isDeletingBooking}
              >
                {isDeletingBooking ? "Сохранение..." : detailsBooking.booking_pass ? "Отменить посещение" : "Отменить запись"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {isBulkScheduleOpen ? (
        <div
          className={styles.modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-label="Составить график работы"
        >
          <section
            className={styles.bulkScheduleModal}
            style={bulkScheduleModalDrag.modalStyle}
          >
            <header
              className={styles.bulkScheduleHeader}
              {...bulkScheduleModalDrag.dragHandleProps}
            >
              <div className={styles.detailsTitle}>
                <img src="/setting.svg" alt="" aria-hidden />
                <h3>Составить график работы</h3>
              </div>
              <button
                type="button"
                className={styles.closeModalButton}
                onClick={() => setIsBulkScheduleOpen(false)}
                aria-label="Закрыть"
              >
                ×
              </button>
            </header>
            <div className={styles.bulkScheduleBody}>
              <label className={styles.scheduleSpecialistSelect}>
                <span>
                  {isApplyingScheduleToAll
                    ? "График для всех специалистов"
                    : "Выберите специалиста"}
                </span>
                <select
                  value={scheduleSpecialistId}
                  onChange={(event) =>
                    changeScheduleSpecialist(event.target.value)
                  }
                >
                  <option value={ALL_SPECIALISTS_VALUE}>
                    Все специалисты
                  </option>
                  {activeSpecialists.map((specialist) => (
                    <option key={specialist.id} value={String(specialist.id)}>
                      {specialist.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <div className={styles.scheduleEditorLayout}>
                <section className={styles.scheduleCalendar}>
                  <header className={styles.scheduleCalendarHeader}>
                    <button
                      type="button"
                      onClick={() =>
                        setCalendarMonth(
                          (month) =>
                            new Date(
                              month.getFullYear(),
                              month.getMonth() - 1,
                              1,
                            ),
                        )
                      }
                      aria-label="Предыдущий месяц"
                    >
                      ‹
                    </button>
                    <strong>{`${RUS_MONTH[calendarMonth.getMonth()]} ${calendarMonth.getFullYear()}`}</strong>
                    <button
                      type="button"
                      onClick={() =>
                        setCalendarMonth(
                          (month) =>
                            new Date(
                              month.getFullYear(),
                              month.getMonth() + 1,
                              1,
                            ),
                        )
                      }
                      aria-label="Следующий месяц"
                    >
                      ›
                    </button>
                  </header>
                  <div className={styles.calendarWeekdays}>
                    {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => (
                      <span key={day}>{day}</span>
                    ))}
                  </div>
                  <div className={styles.scheduleCalendarDays}
                    onPointerMove={(event) => {
                      const selection = scheduleSelectionRef.current;
                      if (!selection) return;
                      const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-schedule-index]");
                      if (!element || !event.currentTarget.contains(element)) return;
                      const end = Number(element.dataset.scheduleIndex);
                      if (end !== selection.anchor) selection.moved = true;
                      setSelectedScheduleDateKeys(selectCalendarArea(calendarDays.map(formatDateInputValue), selection.anchor, end, selection.original, selection.additive));
                    }}
                    onPointerUp={() => {
                      const selection = scheduleSelectionRef.current;
                      if (selection && !selection.moved) {
                        const dateKey = formatDateInputValue(calendarDays[selection.anchor]);
                        setScheduleDateSelection(toggleCalendarDate(selection.original, dateKey), dateKey);
                      }
                      scheduleSelectionRef.current = null;
                    }}
                    onPointerCancel={() => {
                      if (scheduleSelectionRef.current) setScheduleDateSelection(scheduleSelectionRef.current.original, formatDateInputValue(selectedDate));
                      scheduleSelectionRef.current = null;
                    }}
                  >
                    {calendarDays.map((date, dateIndex) => {
                      const day = getScheduleForDate(bulkScheduleDraft, date);
                      const dateKey = formatDateInputValue(date);
                      const isSelected =
                        selectedScheduleDateKeys.includes(dateKey);
                      const hasPromotion = getPromotionWindows(day).length > 0;
                      return (
                        <button
                          key={dateKey}
                          type="button"
                          data-schedule-index={dateIndex}
                          aria-pressed={isSelected}
                          aria-label={`Выбрать ${date.toLocaleDateString("ru-RU")}`}
                          className={`${styles.scheduleCalendarDay} ${date.getMonth() === calendarMonth.getMonth() ? "" : styles.calendarDayMuted} ${isSelected ? styles.scheduleCalendarDaySelected : ""}`}
                          onPointerDown={(event) => {
                            if (event.button !== 0 || !event.isPrimary) return;
                            event.preventDefault();
                            setSelectedDate(date);
                            setBulkScheduleError("");
                            const keys = calendarDays.map(formatDateInputValue);
                            if (event.shiftKey && scheduleAnchorRef.current != null) {
                              const anchor = scheduleAnchorRef.current;
                              setSelectedScheduleDateKeys(keys.slice(Math.min(anchor, dateIndex), Math.max(anchor, dateIndex) + 1));
                              return;
                            }
                            scheduleAnchorRef.current = dateIndex;
                            scheduleSelectionRef.current = { anchor: dateIndex, original: selectedScheduleDateKeys, additive: event.ctrlKey || event.metaKey, moved: false };
                            setSelectedScheduleDateKeys(selectCalendarArea(keys, dateIndex, dateIndex, selectedScheduleDateKeys, event.ctrlKey || event.metaKey));
                            event.currentTarget.parentElement?.setPointerCapture(event.pointerId);
                          }}
                          onClick={(event) => {
                            if (event.detail === 0) {
                              scheduleAnchorRef.current = dateIndex;
                              toggleScheduleDate(date);
                            }
                          }}
                        >
                          <span>{date.getDate()}</span>
                          {hasPromotion ? (
                            <img
                              src="/subs_icon.svg"
                              alt=""
                              className={styles.scheduleCalendarPromotionIcon}
                              aria-hidden
                            />
                          ) : null}
                          <i
                            className={
                              day?.is_day_off
                                ? styles.dayOffDot
                                : styles.workingDayDot
                            }
                          />
                        </button>
                      );
                    })}
                  </div>
                  <p className={styles.scheduleLegend}>
                    <span>
                      <i className={styles.workingDayDot} />
                      Рабочий день
                    </span>
                    <span>
                      <i className={styles.dayOffDot} />
                      Выходной
                    </span>
                  </p>
                  {bulkScheduleError ? (
                    <p className={styles.scheduleFormError}>
                      {bulkScheduleError}
                    </p>
                  ) : null}
                </section>
                {(() => {
                  if (!selectedScheduleDateKeys.length) return <section className={`${styles.scheduleSettingsPanel} ${styles.scheduleDayEditor}`} role="status">{isScheduleRepeatChecked ? "Месяц заполнен по графику предыдущего. Чтобы поправить день, выберите его в календаре." : "Выберите дату или область дат в календаре."}</section>;
                  const day = getScheduleForDate(
                    bulkScheduleDraft,
                    selectedDate,
                  );
                  if (!day) return null;
                  return (
                    <section className={styles.scheduleDayEditor}>
                      <section className={styles.scheduleSettingsPanel}>
                        <div className={styles.scheduleDayStatus}>
                          <span>
                            {selectedScheduleDateKeys.length > 1
                              ? `Выбрано дней: ${selectedScheduleDateKeys.length}`
                              : formatDateTitle(selectedDate)}
                          </span>
                          <b
                            className={
                              day.is_day_off
                                ? styles.dayOffStatus
                                : styles.workingStatus
                            }
                          >
                            {day.is_day_off ? "Выходной" : "Рабочий"}
                          </b>
                          <button
                            type="button"
                            className={
                              day.is_day_off
                                ? styles.makeWorkingButton
                                : styles.makeDayOffButton
                            }
                            onClick={() => toggleSelectedDayOff(day)}
                          >
                            {day.is_day_off
                              ? "Сделать рабочим"
                              : "Сделать выходным"}
                          </button>
                        </div>
                      </section>
                      {!day.is_day_off ? (
                        <>
                          <section
                            className={`${styles.scheduleTimeSection} ${styles.scheduleSettingsPanel}`}
                          >
                            <h4>Рабочие часы</h4>
                            <label>
                              Начало работы
                              <input
                                type="time"
                                value={day.start_time}
                                onChange={(event) =>
                                  updateSelectedScheduleDays({
                                    start_time: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              Окончание работы
                              <input
                                type="time"
                                value={day.end_time}
                                onChange={(event) =>
                                  updateSelectedScheduleDays({
                                    end_time: event.target.value,
                                  })
                                }
                              />
                            </label>
                          </section>
                          <section
                            className={`${styles.scheduleTimeSection} ${styles.scheduleSettingsPanel} ${styles.promotionSection}`}
                          >
                            <div className={styles.promotionHeader}>
                              <h4>Акция специалиста</h4>
                              <label className={styles.promotionToggle}>
                                <span>Включена</span>
                                <input
                                  type="checkbox"
                                  checked={getPromotionWindows(day).length > 0}
                                  onChange={() => togglePromotion(day)}
                                />
                              </label>
                            </div>
                            {getPromotionWindows(day).length ? (
                              <div className={styles.promotionWindows}>
                                {getPromotionWindows(day).map((window, index) => (
                                  <div
                                    key={index}
                                    className={styles.promotionWindowRow}
                                  >
                                    <label>
                                      <span>Начало</span>
                                      <input
                                        type="time"
                                        value={window.start_time}
                                        onChange={(event) =>
                                          updatePromotionWindows(
                                            getPromotionWindows(day).map(
                                              (item, itemIndex) =>
                                                itemIndex === index
                                                  ? {
                                                      ...item,
                                                      start_time:
                                                        event.target.value,
                                                    }
                                                  : item,
                                            ),
                                          )
                                        }
                                      />
                                    </label>
                                    <label>
                                      <span>Окончание</span>
                                      <input
                                        type="time"
                                        value={window.end_time}
                                        onChange={(event) =>
                                          updatePromotionWindows(
                                            getPromotionWindows(day).map(
                                              (item, itemIndex) =>
                                                itemIndex === index
                                                  ? {
                                                      ...item,
                                                      end_time:
                                                        event.target.value,
                                                    }
                                                  : item,
                                            ),
                                          )
                                        }
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className={styles.removePromotionWindowButton}
                                      onClick={() =>
                                        updatePromotionWindows(
                                          getPromotionWindows(day).filter(
                                            (_, itemIndex) => itemIndex !== index,
                                          ),
                                        )
                                      }
                                      aria-label={`Удалить интервал акции ${index + 1}`}
                                      title="Удалить интервал"
                                    >
                                      <Trash2 size={15} aria-hidden />
                                    </button>
                                  </div>
                                ))}
                                <button
                                  type="button"
                                  className={styles.addPromotionWindowButton}
                                  onClick={() => addPromotionWindow(day)}
                                  disabled={!findNextPromotionWindow(day)}
                                >
                                  <Plus size={15} aria-hidden />
                                  <span>Добавить интервал</span>
                                </button>
                              </div>
                            ) : null}
                          </section>
                          <section
                            className={`${styles.scheduleTimeSection} ${styles.scheduleSettingsPanel}`}
                          >
                            <div className={styles.breakTitle}>
                              <h4>Перерывы</h4>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSelectedScheduleDays({
                                    breaks: [
                                      ...day.breaks,
                                      {
                                        name: "Перерыв",
                                        start_time: "15:00",
                                        end_time: "15:30",
                                      },
                                    ],
                                  })
                                }
                                aria-label="Добавить перерыв"
                              >
                                +
                              </button>
                            </div>
                            {day.breaks.map((scheduleBreak, index) => (
                              <div
                                className={styles.breakRow}
                                key={`${scheduleBreak.name}-${index}`}
                              >
                                <input
                                  value={scheduleBreak.name}
                                  onChange={(event) =>
                                    updateSelectedScheduleDays({
                                      breaks: day.breaks.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                name: event.target.value,
                                              }
                                            : item,
                                      ),
                                    })
                                  }
                                />
                                <input
                                  type="time"
                                  value={scheduleBreak.start_time}
                                  onChange={(event) =>
                                    updateSelectedScheduleDays({
                                      breaks: day.breaks.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                start_time: event.target.value,
                                              }
                                            : item,
                                      ),
                                    })
                                  }
                                />
                                <input
                                  type="time"
                                  value={scheduleBreak.end_time}
                                  onChange={(event) =>
                                    updateSelectedScheduleDays({
                                      breaks: day.breaks.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                end_time: event.target.value,
                                              }
                                            : item,
                                      ),
                                    })
                                  }
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateSelectedScheduleDays({
                                      breaks: day.breaks.filter(
                                        (_, itemIndex) => itemIndex !== index,
                                      ),
                                    })
                                  }
                                  aria-label="Удалить перерыв"
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                          </section>
                        </>
                      ) : (
                        <p
                          className={`${styles.dayOffNotice} ${styles.scheduleSettingsPanel}`}
                        >
                          Для выходного дня запись недоступна.
                        </p>
                      )}
                    </section>
                  );
                })()}
              </div>
            </div>
            <footer className={styles.bulkScheduleFooter}>
              <label className={styles.scheduleRepeatToggle}>
                <input
                  type="checkbox"
                  checked={isScheduleRepeatChecked}
                  onChange={toggleScheduleRepeat}
                  disabled={isSavingBulkSchedule}
                />
                <span>Повтор</span>
                <small>заполнить открытый месяц графиком предыдущего</small>
              </label>
              <button
                type="button"
                className={styles.noShowButton}
                onClick={() => setIsBulkScheduleOpen(false)}
              >
                Отменить
              </button>
              <button
                type="button"
                className={styles.completeButton}
                onClick={() => void submitBulkSchedule()}
                disabled={isSavingBulkSchedule || (!selectedScheduleDateKeys.length && !repeatedScheduleDateKeys.length)}
              >
                {isSavingBulkSchedule
                  ? "Сохранение..."
                  : isApplyingScheduleToAll
                    ? "Применить всем"
                    : "Применить график"}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}
