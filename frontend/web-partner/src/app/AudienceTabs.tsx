"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import styles from "./site.module.css";

const AUDIENCES = [
  {
    id: "customers",
    label: "Клиентам",
    lead: "Одна подписка вместо десятка абонементов: выбирайте, куда пойти сегодня.",
    steps: [
      { title: "Оформите подписку", text: "Зарегистрируйтесь по номеру телефона и выберите подходящий план." },
      { title: "Выберите услугу и время", text: "В каталоге видно свободное время специалистов — запись занимает минуту." },
      { title: "Приходите на запись", text: "Получайте услуги по цене для подписчиков и следите за историей посещений." },
    ],
    action: null,
  },
  {
    id: "partners",
    label: "Партнёрам",
    lead: "Новые клиенты и порядок в расписании без бумажных журналов и звонков.",
    steps: [
      { title: "Зарегистрируйте бизнес", text: "Укажите категорию, добавьте услуги, цены и фотографии." },
      { title: "Настройте график", text: "Задайте рабочие дни, перерывы и акции для каждого специалиста." },
      { title: "Принимайте записи", text: "Клиенты записываются сами, а вы видите расписание и статистику в кабинете." },
    ],
    action: { href: "/partner/register", label: "Стать партнёром" },
  },
];

export function AudienceTabs() {
  const [activeId, setActiveId] = useState(AUDIENCES[0].id);
  const active = AUDIENCES.find((item) => item.id === activeId) ?? AUDIENCES[0];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const index = AUDIENCES.findIndex((item) => item.id === activeId);
    const next = AUDIENCES[(index + (event.key === "ArrowRight" ? 1 : AUDIENCES.length - 1)) % AUDIENCES.length];
    setActiveId(next.id);
    document.getElementById(`audience-tab-${next.id}`)?.focus();
  }

  return (
    <div>
      <div className={styles.tabList} role="tablist" aria-label="Для кого" onKeyDown={onKeyDown}>
        {AUDIENCES.map((item) => (
          <button
            key={item.id}
            id={`audience-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={item.id === activeId}
            aria-controls="audience-panel"
            tabIndex={item.id === activeId ? 0 : -1}
            className={item.id === activeId ? styles.tabActive : styles.tab}
            onClick={() => setActiveId(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div id="audience-panel" role="tabpanel" aria-labelledby={`audience-tab-${active.id}`}>
        <p className={styles.tabLead}>{active.lead}</p>
        <ol className={styles.steps}>
          {active.steps.map((step, index) => (
            <li key={step.title} className={styles.stepCard}>
              <span className={styles.stepNumber}>{String(index + 1).padStart(2, "0")}</span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </li>
          ))}
        </ol>
        {active.action ? (
          <div className={styles.tabAction}>
            <Link href={active.action.href} className={styles.primaryButton}>
              {active.action.label} <ArrowRight size={18} aria-hidden />
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  );
}
