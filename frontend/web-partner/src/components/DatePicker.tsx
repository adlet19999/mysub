"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./DatePicker.module.css";

const RUS_MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDisplayDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : "";
}

type DatePickerProps = {
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
};

export function DatePicker({
  value,
  onChange,
  min,
  max,
  placeholder = "дд.мм.гггг",
  ariaLabel = "Выбор даты",
  disabled = false,
  allowClear = false,
  className = "",
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => {
    const base = parseIsoDate(value) ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const todayIso = toIsoDate(new Date());
  const todayAllowed = (!min || todayIso >= min) && (!max || todayIso <= max);

  function openPicker() {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }
    const base = parseIsoDate(value) ?? new Date();
    setViewMonth(new Date(base.getFullYear(), base.getMonth(), 1));
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const popWidth = 288;
      const popHeight = 330;
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= popHeight + 12 ? rect.bottom + 6 : Math.max(12, rect.top - popHeight - 6);
      const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - popWidth - 12));
      setCoords({ top, left });
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function handleScrollOrResize() {
      setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", handleScrollOrResize);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [open]);

  const calendarDays = useMemo(() => {
    const start = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
    const gridStart = new Date(start);
    gridStart.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, idx) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + idx);
      return date;
    });
  }, [viewMonth]);

  function selectDate(iso: string) {
    onChange(iso);
    setOpen(false);
  }

  const display = formatDisplayDate(value);

  return (
    <div className={`${styles.root} ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.trigger} ${open ? styles.triggerOpen : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={openPicker}
      >
        <span className={display ? styles.valueText : styles.placeholder}>{display || placeholder}</span>
        <CalendarDays size={16} className={styles.icon} aria-hidden />
      </button>

      {open && coords && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popoverRef}
              className={styles.popover}
              style={{ top: coords.top, left: coords.left }}
              role="dialog"
              aria-label={ariaLabel}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <header className={styles.header}>
                <button
                  type="button"
                  className={styles.navBtn}
                  aria-label="Предыдущий месяц"
                  onClick={() => setViewMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                >
                  <ChevronLeft size={16} aria-hidden />
                </button>
                <strong>{`${RUS_MONTHS[viewMonth.getMonth()]} ${viewMonth.getFullYear()}`}</strong>
                <button
                  type="button"
                  className={styles.navBtn}
                  aria-label="Следующий месяц"
                  onClick={() => setViewMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                >
                  <ChevronRight size={16} aria-hidden />
                </button>
              </header>

              <div className={styles.weekdays}>
                {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
              </div>

              <div className={styles.days}>
                {calendarDays.map((date) => {
                  const iso = toIsoDate(date);
                  const isCurrentMonth = date.getMonth() === viewMonth.getMonth();
                  const isSelected = iso === value;
                  const isToday = iso === todayIso;
                  const isDisabled = Boolean((min && iso < min) || (max && iso > max));
                  return (
                    <button
                      key={iso}
                      type="button"
                      disabled={isDisabled}
                      className={[
                        styles.day,
                        !isCurrentMonth ? styles.dayMuted : "",
                        isToday ? styles.dayToday : "",
                        isSelected ? styles.daySelected : "",
                      ].filter(Boolean).join(" ")}
                      onClick={() => selectDate(iso)}
                    >
                      {date.getDate()}
                    </button>
                  );
                })}
              </div>

              {todayAllowed || (allowClear && value) ? (
                <footer className={styles.footer}>
                  {todayAllowed ? (
                    <button
                      type="button"
                      className={styles.todayBtn}
                      onClick={() => selectDate(todayIso)}
                    >
                      Сегодня
                    </button>
                  ) : null}
                  {allowClear && value ? (
                    <button
                      type="button"
                      className={styles.clearBtn}
                      onClick={() => selectDate("")}
                    >
                      Очистить
                    </button>
                  ) : null}
                </footer>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
