"use client";

import { useEffect, useRef, useState } from "react";
import { SelectDropdown } from "../../../../components/SelectDropdown";
import { readApiResponse } from "../../../../lib/apiResponse";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.trim() || "/api/v1";
const TENANT = process.env.NEXT_PUBLIC_TENANT_SLUG ?? "public";

type Props = {
  date: string;
  specialistId: string;
  serviceIds: string;
  phone: string;
  partnerEmail: string;
  excludeBookingId?: number | null;
  excludeSessionId?: number;
  reserveGroup?: boolean;
  required?: boolean;
  preserveUnavailableValue?: boolean;
  restaurant?: boolean;
  partySize?: number;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
};

export default function AvailableTimeSelect(props: Props) {
  const { date, specialistId, serviceIds, phone, partnerEmail, excludeBookingId, value, onChange, disabled, className } = props;
  const [result, setResult] = useState<{ key: string; slots: string[]; error: string }>({ key: "", slots: [], error: "" });
  const [retry, setRetry] = useState(0);
  const changeRef = useRef(onChange);
  const valueRef = useRef(value);
  changeRef.current = onChange;
  valueRef.current = value;
  const params = new URLSearchParams({ date, specialist_id: specialistId, service_ids: serviceIds });
  if (phone.replace(/\D/g, "").length === 11) params.set("client_phone", phone);
  if (excludeBookingId) params.set("exclude_booking_id", String(excludeBookingId));
  if (props.reserveGroup) params.set("reserve_group", "1");
  if (props.excludeSessionId) params.set("exclude_session_id", String(props.excludeSessionId));
  if (props.restaurant) params.set("party_size", String(props.partySize || ""));
  const query = params.toString();
  const key = `${partnerEmail}:${query}`;
  const ready = Boolean(date && (props.restaurant ? props.partySize : specialistId) && serviceIds && partnerEmail);

  useEffect(() => {
    if (!ready || disabled) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${API_BASE}/partner/bookings/availability/?${query}`, {
          headers: { "X-Partner-Email": partnerEmail, "X-Tenant": TENANT },
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = await readApiResponse(response, "Не удалось получить свободное время");
        if (!payload || typeof payload !== "object" || !("slots" in payload)
          || !Array.isArray(payload.slots) || !payload.slots.every((slot): slot is string => typeof slot === "string")) {
          throw new Error("Некорректный ответ сервера со свободным временем");
        }
        if (controller.signal.aborted) return;
        setResult({ key, slots: payload.slots, error: "" });
        if (!props.preserveUnavailableValue && valueRef.current && !payload.slots.includes(valueRef.current)) changeRef.current("");
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult({ key, slots: [], error: error instanceof Error ? error.message : "Не удалось получить свободное время" });
      }
    })();
    return () => controller.abort();
  }, [ready, disabled, query, key, partnerEmail, retry, props.preserveUnavailableValue]);

  if (disabled) {
    return (
      <SelectDropdown
        className={className}
        ariaLabel="Свободное время"
        disabled
        value={value}
        onChange={() => {}}
        options={[{ value, label: value || "Не выбрано" }]}
      />
    );
  }
  const loaded = ready && result.key === key;
  const unavailable = loaded && !result.error && Boolean(value) && !result.slots.includes(value) && props.preserveUnavailableValue;
  const placeholder = !ready
    ? "Выберите услугу, специалиста и дату"
    : !loaded
      ? "Загрузка..."
      : result.error
        ? "Ошибка загрузки"
        : result.slots.length
          ? "Выберите время"
          : "Нет свободного времени";
  const options = [
    ...(loaded && !result.error ? result.slots.map((slot) => ({ value: slot, label: slot })) : []),
    ...(unavailable ? [{ value, label: `${value} — недоступно`, disabled: true }] : []),
  ];
  return <>
    <SelectDropdown
      className={className}
      ariaLabel="Свободное время"
      disabled={!loaded || Boolean(result.error)}
      value={loaded && (unavailable || result.slots.includes(value)) ? value : ""}
      placeholder={placeholder}
      onChange={onChange}
      options={options}
    />
    {unavailable ? <span role="alert">{value} недоступно в этот день. Выберите другое время.</span> : null}
    {loaded && result.error ? <span role="alert">{result.error} <button type="button" onClick={() => {
      setResult({ key: "", slots: [], error: "" });
      setRetry((current) => current + 1);
    }}>Повторить загрузку времени</button></span> : null}
  </>;
}
