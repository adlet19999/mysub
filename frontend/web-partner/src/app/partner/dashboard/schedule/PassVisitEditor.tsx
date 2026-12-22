"use client";

import { Dispatch, SetStateAction, useEffect, useState } from "react";
import { applyDefaultVisitTime, changeVisitTime, RecurringVisit } from "../../../../lib/recurringVisits";
import AvailableTimeSelect from "./AvailableTimeSelect";
import { DatePicker } from "../../../../components/DatePicker";
import styles from "./page.module.css";

export type PassVisit = RecurringVisit;

type Props = {
  count: number;
  startDate: string;
  startTime: string;
  onStartTimeChange?: (time: string) => void;
  specialistId: string;
  serviceId: string;
  phone: string;
  partnerEmail: string;
  visits: PassVisit[];
  onChange: Dispatch<SetStateAction<PassVisit[]>>;
  variant?: "pass" | "group";
};

export default function PassVisitEditor(props: Props) {
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [error, setError] = useState("");
  const { startTime, onChange } = props;
  useEffect(() => {
    if (startTime) onChange((visits) => applyDefaultVisitTime(visits, startTime));
  }, [startTime, onChange]);
  function generate() {
    if (!Number.isInteger(props.count) || props.count < 1 || props.count > 365) {
      setError("Количество занятий должно быть от 1 до 365");
      return;
    }
    if (!props.startDate) {
      setError("Сначала выберите дату первого посещения");
      return;
    }
    const date = new Date(`${props.startDate}T12:00:00`);
    if (Number.isNaN(date.getTime())) {
      setError("Укажите корректную дату первого занятия");
      return;
    }
    const days = weekdays.length ? weekdays : [date.getDay()];
    const visits: PassVisit[] = [];
    while (visits.length < props.count) {
      if (days.includes(date.getDay())) {
        visits.push({ date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`, time: props.startTime });
      }
      date.setDate(date.getDate() + 1);
    }
    props.onChange(visits);
    setError("");
  }
  function update(index: number, patch: Partial<PassVisit>) {
    props.onChange((visits) => patch.time !== undefined ? changeVisitTime(visits, index, patch.time) : visits.map((visit, current) => current === index ? { ...visit, ...patch } : visit));
    if (patch.time && (index === 0 || props.visits.every((visit) => !visit.time))) props.onStartTimeChange?.(patch.time);
  }
  const isGroup = props.variant === "group";
  return <section className={styles.passEditor} aria-label={isGroup ? "Расписание группы" : "Посещения абонемента"}>
    <strong>{isGroup ? "Занятия группы" : "Абонемент · посещений"}: {props.count}</strong>
    <p>Время первого занятия заполняется на остальные даты автоматически. Отдельное занятие можно изменить вручную.</p>
    <div className={styles.passWeekdays}>{["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((label, index) => {
      const day = (index + 1) % 7;
      return <label key={day}><input type="checkbox" checked={weekdays.includes(day)} onChange={() => setWeekdays((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day])} />{label}</label>;
    })}</div>
    <button type="button" className={styles.addMoreButton} onClick={generate}>Заполнить даты ({props.count})</button>
    {error ? <p role="alert">{error}</p> : null}
    {props.visits.map((visit, index) => <div className={styles.passVisitRow} key={index}>
      <span>#{index + 1}</span>
      <DatePicker ariaLabel={`Дата посещения ${index + 1}`} value={visit.date} onChange={(nextDate) => update(index, { date: nextDate })} />
      <AvailableTimeSelect preserveUnavailableValue reserveGroup={isGroup} date={visit.date} value={visit.time} onChange={(time) => update(index, { time })} specialistId={props.specialistId} serviceIds={props.serviceId} phone={props.phone} partnerEmail={props.partnerEmail} />
    </div>)}
    <p>{isGroup ? "Группа создаётся без участников. Время занятий будет занято специалистом; клиентов можно добавить позже." : "Все посещения сохраняются вместе. Конфликт хотя бы одной даты отменяет создание всего абонемента. Неявка не удаляет посещение; его можно перенести."}</p>
  </section>;
}
