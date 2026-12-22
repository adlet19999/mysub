import Link from "next/link";
import {
  ArrowRight, CalendarDays, Car, Check, ChevronDown, Clock3, Coffee, CreditCard, Crown, Droplets, Dumbbell,
  GraduationCap, HeartPulse, Mail, MapPin, Mountain, Phone, Sparkles, Store, TrendingUp, Users, Utensils,
} from "lucide-react";
import type { Metadata } from "next";
import { COMPANY } from "../lib/company";
import { AudienceTabs } from "./AudienceTabs";
import { SiteFooter } from "./SiteChrome";
import { SiteHeader } from "./SiteHeader";
import styles from "./site.module.css";

// Статистика берётся из базы при каждом открытии страницы, а не на этапе сборки.
export const dynamic = "force-dynamic";

const BACKEND_BASE_URL = process.env.BACKEND_BASE_URL || "http://127.0.0.1:8000";
const TITLE = "MySub — единая подписка на услуги и онлайн-запись к партнёрам";
const DESCRIPTION =
  "MySub объединяет кафе и рестораны, спорт, салоны красоты, кружки и курсы: клиенты записываются онлайн и получают цены для подписчиков, а партнёры ведут расписание в удобном кабинете.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, type: "website", locale: "ru_RU", siteName: COMPANY.brand },
  ...(COMPANY.metaDomainVerification
    ? { other: { "facebook-domain-verification": COMPANY.metaDomainVerification } }
    : {}),
};

type Stats = { partners: number; services: number; subscriptions: number; bookings: number };
type CategoriesPayload = { categories: { id: number; name: string }[] };
type SubscriptionPlan = {
  id: number;
  name: string;
  monthly_price: string | number;
  duration_months: number;
  description: string;
};
type PlansPayload = { data: SubscriptionPlan[] };

const PLAN_THEMES = [
  styles.planThemeEmerald,
  styles.planThemeMagenta,
  styles.planThemeIndigo,
  styles.planThemeSunset,
  styles.planThemeGold,
];

function formatMonths(months: number): string {
  const mod100 = months % 100;
  const mod10 = months % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${months} месяцев`;
  if (mod10 === 1) return `${months} месяц`;
  if (mod10 >= 2 && mod10 <= 4) return `${months} месяца`;
  return `${months} месяцев`;
}

function planDays(months: number): number {
  if (months === 12) return 365;
  if (months === 24) return 730;
  return months * 30;
}

function formatKzt(value: number): string {
  return `${Math.round(value).toLocaleString("ru-RU")} ₸`;
}

const STAT_LABELS: { key: keyof Stats; label: string; hint: string }[] = [
  { key: "partners", label: "Партнёры", hint: "проверенные компании" },
  { key: "services", label: "Услуги в каталоге", hint: "доступны для записи" },
  { key: "subscriptions", label: "Активные подписки", hint: "действуют сейчас" },
  { key: "bookings", label: "Записи клиентов", hint: "оформлено в сервисе" },
];

const HERO_POINTS = ["Онлайн-запись 24/7", "Цены для подписчиков", "Умный кабинет для бизнеса"];

const HERO_SLOTS = [
  { time: "10:00", title: "Языковой курс", place: "Кружки и курсы", badge: "−20%" },
  { time: "13:30", title: "Бизнес-ланч", place: "Кафе и рестораны", badge: "Столик" },
  { time: "18:00", title: "Тренировка в зале", place: "Спорт", badge: "−15%" },
];

const FAQ = [
  {
    question: "Что такое MySub?",
    answer: "Это сервис подписки и онлайн-записи. Клиенты находят услуги рядом и записываются в пару касаний, а бизнес получает кабинет для расписания, услуг и работы с клиентами.",
  },
  {
    question: "Как стать партнёром?",
    answer: "Зарегистрируйтесь на сайте, выберите категорию бизнеса, добавьте услуги и настройте график специалистов. После этого клиенты смогут записываться к вам онлайн.",
  },
  {
    question: "Сколько стоит подключение?",
    answer: "Условия зависят от тарифного плана. Актуальные тарифы доступны в кабинете партнёра после регистрации.",
  },
  {
    question: "Как клиент записывается на услугу?",
    answer: "Клиент входит по номеру телефона, выбирает партнёра, услугу и свободное время. Запись сразу появляется в расписании партнёра.",
  },
  {
    question: "Можно ли удалить аккаунт и данные?",
    answer: "Да. Порядок описан на странице «Удаление данных», ссылка на неё есть внизу сайта.",
  },
];

function categoryIcon(name: string) {
  if (/авто/i.test(name)) return Car;
  if (/кафе|ресторан/i.test(name)) return Coffee;
  if (/медицин/i.test(name)) return HeartPulse;
  if (/спорт/i.test(name)) return Dumbbell;
  if (/кружк|курс/i.test(name)) return GraduationCap;
  if (/красот/i.test(name)) return Sparkles;
  if (/мойк/i.test(name)) return Droplets;
  if (/туризм|отдых|досуг/i.test(name)) return Mountain;
  return Store;
}

async function loadJson<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${BACKEND_BASE_URL}${path}`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

export default async function HomePage() {
  const [stats, categoriesPayload, plansPayload] = await Promise.all([
    loadJson<Stats>("/api/v1/common/public-stats/"),
    loadJson<CategoriesPayload>("/api/v1/common/business-categories/"),
    loadJson<PlansPayload>("/api/v1/mobile/subscriptions/plans/"),
  ]);
  const categories = categoriesPayload?.categories ?? [];
  const plans = [...(plansPayload?.data ?? [])].sort(
    (left, right) => left.duration_months - right.duration_months || Number(left.monthly_price) - Number(right.monthly_price),
  );
  const popularPlanId =
    plans.find((plan) => plan.duration_months === 12)?.id ??
    (plans.length >= 3 ? plans[Math.floor(plans.length / 2)].id : null);

  return (
    <div className={styles.site}>
      <SiteHeader />
      <main>
        <section className={styles.hero}>
          <div className={styles.heroGridPattern} aria-hidden />
          <div className={`${styles.container} ${styles.heroGrid}`}>
            <div className={styles.heroCopy}>
              <p className={styles.eyebrowLight}>
                <Sparkles size={14} aria-hidden /> Клубная подписка и онлайн-запись
              </p>
              <h1>
                Одна подписка —{" "}
                <span className={styles.goldText}>услуги рядом с вами</span>
              </h1>
              <p className={styles.heroLead}>
                Кафе и рестораны, спорт, салоны красоты, кружки и курсы в одном приложении.
                Записывайтесь за минуту и пользуйтесь специальными ценами {COMPANY.brand}.
              </p>
              <div className={styles.heroActions}>
                <Link href="/partner/register" className={styles.goldButton}>
                  Стать партнёром <ArrowRight size={18} aria-hidden />
                </Link>
                <Link href="/#how" className={styles.outlineButton}>Как это работает</Link>
              </div>
              <ul className={styles.heroPoints}>
                {HERO_POINTS.map((point) => <li key={point}><Check size={15} aria-hidden /> {point}</li>)}
              </ul>
            </div>

            <div className={styles.heroVisual} aria-hidden>
              <div className={styles.heroStage}>
                <div className={styles.passCard}>
                  <div className={styles.passTop}>
                    <span className={styles.passBrand}>
                      <Crown size={18} /> {COMPANY.brand} Pass
                    </span>
                    <span className={styles.passStatus}>Active</span>
                  </div>
                  <div className={styles.passBottom}>
                    <div>
                      <small>Клубный доступ</small>
                      <strong>Все категории города</strong>
                    </div>
                    <span className={styles.passChip} />
                  </div>
                </div>

                <div className={styles.previewCard}>
                  <div className={styles.previewHead}>
                    <span>Ближайшие записи</span>
                    <b>Сегодня</b>
                  </div>
                  {HERO_SLOTS.map((slot) => (
                    <div key={slot.time} className={styles.previewSlot}>
                      <time>{slot.time}</time>
                      <div>
                        <strong>{slot.title}</strong>
                        <small>{slot.place}</small>
                      </div>
                      <em>{slot.badge}</em>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {stats ? (
          <section className={styles.statsSection} aria-label={`${COMPANY.brand} в цифрах`}>
            <div className={styles.container}>
              <div className={styles.stats}>
                {STAT_LABELS.map((item) => (
                  <div key={item.key} className={styles.statItem}>
                    <strong>{stats[item.key].toLocaleString("ru-RU")}</strong>
                    <span>{item.label}</span>
                    <small>{item.hint}</small>
                  </div>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        {plans.length ? (
          <section id="plans" className={styles.plansSection}>
            <div className={styles.container}>
              <header className={styles.sectionHead}>
                <p className={styles.eyebrowLight}>
                  <Sparkles size={14} aria-hidden /> Тарифы подписок
                </p>
                <h2 className={styles.plansTitle}>Выберите свою подписку {COMPANY.brand}</h2>
                <p className={styles.plansLead}>
                  Актуальные тарифы на все категории услуг. Чем длиннее период — тем выгоднее стоимость месяца.
                </p>
              </header>

              <div className={styles.plansGrid}>
                {plans.map((plan, index) => {
                  const monthly = Number(plan.monthly_price) || 0;
                  const total = monthly * plan.duration_months;
                  const days = planDays(plan.duration_months);
                  const isPopular = plan.id === popularPlanId;
                  const themeClass = PLAN_THEMES[index % PLAN_THEMES.length];

                  return (
                    <article
                      key={plan.id}
                      className={`${styles.planCard} ${themeClass} ${isPopular ? styles.planCardPopular : ""}`}
                    >
                      {isPopular ? (
                        <div className={styles.planRibbon}>
                          <Sparkles size={14} aria-hidden /> Самый популярный
                        </div>
                      ) : null}

                      <div className={styles.planBanner} aria-hidden>
                        <span className={styles.planDays}>{days}</span>
                        <span className={styles.planDaysLabel}>дней</span>
                      </div>

                      <div className={styles.planBody}>
                        <div className={styles.planHeading}>
                          <h3>{plan.name}</h3>
                          <span className={styles.planDuration}>{formatMonths(plan.duration_months)}</span>
                        </div>

                        <div className={styles.planPriceRow}>
                          <strong>{formatKzt(monthly)}</strong>
                          <span>в месяц</span>
                        </div>
                        <p className={styles.planTotal}>
                          {formatKzt(total)} за {formatMonths(plan.duration_months)}
                        </p>

                        <ul className={styles.planFeatures}>
                          {plan.description ? (
                            <li><Check size={16} aria-hidden /> {plan.description}</li>
                          ) : null}
                          {stats && stats.partners > 0 ? (
                            <li><Store size={16} aria-hidden /> {stats.partners.toLocaleString("ru-RU")} партнёров в каталоге</li>
                          ) : null}
                          {stats && stats.services > 0 ? (
                            <li><CalendarDays size={16} aria-hidden /> {stats.services.toLocaleString("ru-RU")} услуг для онлайн-записи</li>
                          ) : null}
                          <li><Crown size={16} aria-hidden /> Доступ ко всем категориям сервиса</li>
                        </ul>

                        <div className={styles.planActions}>
                          <Link href="/#company" className={styles.planPrimaryBtn}>
                            Оформить подписку
                          </Link>
                          <Link href="/#how" className={styles.planSecondaryBtn}>
                            Как это работает
                          </Link>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}

        <section id="features" className={styles.section}>
          <div className={styles.container}>
            <header className={styles.sectionHead}>
              <p className={styles.eyebrow}>Возможности</p>
              <h2>Платформа, в которой продумана каждая деталь</h2>
              <p>Удобный клиентский опыт и полноценный кабинет для управления расписанием, командой и продажами.</p>
            </header>

            <div className={styles.bentoGrid}>
              <article className={`${styles.bentoCard} ${styles.bentoWide} ${styles.bentoDark}`}>
                <span className={styles.bentoIconDark}><CalendarDays size={22} aria-hidden /></span>
                <h3>Онлайн-запись без звонков</h3>
                <p>
                  Клиенты видят свободные окна специалистов в реальном времени и записываются сами.
                  Меньше пропущенных обращений — выше загрузка.
                </p>
                <div className={styles.miniSlots} aria-hidden>
                  <span>10:00</span>
                  <span>11:30</span>
                  <span className={styles.miniSlotActive}>14:00</span>
                  <span>16:30</span>
                  <span>18:00</span>
                </div>
              </article>

              <article className={styles.bentoCard}>
                <span className={styles.featureIcon}><CreditCard size={22} aria-hidden /></span>
                <h3>Единая подписка</h3>
                <p>Одна подписка открывает цены для подписчиков у всех партнёров сервиса и стимулирует повторные визиты.</p>
              </article>

              <article className={styles.bentoCard}>
                <span className={styles.featureIcon}><Clock3 size={22} aria-hidden /></span>
                <h3>Гибкий график</h3>
                <p>Рабочие дни, перерывы, акции по часам и повтор расписания на следующий месяц в один клик.</p>
              </article>

              <article className={`${styles.bentoCard} ${styles.bentoWide} ${styles.bentoGold}`}>
                <span className={styles.featureIcon}><Users size={22} aria-hidden /></span>
                <h3>Группы, абонементы и бронирование столиков</h3>
                <p>
                  Платформа подстраивается под формат бизнеса: групповые занятия с набором участников,
                  абонементы на несколько посещений или бронь столиков в ресторанах.
                </p>
                <div className={styles.bentoTags} aria-hidden>
                  <span><Utensils size={14} /> Столики</span>
                  <span><Users size={14} /> Группы</span>
                  <span><TrendingUp size={14} /> Статистика и роли</span>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section id="how" className={`${styles.section} ${styles.sectionTinted}`}>
          <div className={styles.container}>
            <header className={styles.sectionHead}>
              <p className={styles.eyebrow}>Как это работает</p>
              <h2>Три шага до первой записи</h2>
            </header>
            <AudienceTabs />
          </div>
        </section>

        {categories.length ? (
          <section id="categories" className={styles.section}>
            <div className={styles.container}>
              <header className={styles.sectionHead}>
                <p className={styles.eyebrow}>Категории</p>
                <h2>Услуги на каждый день</h2>
                <p>Актуальные направления бизнеса, доступные для подключения и записи в {COMPANY.brand}.</p>
              </header>
              <ul className={styles.categoryGrid}>
                {categories.map((category) => {
                  const Icon = categoryIcon(category.name);
                  return (
                    <li key={category.id} className={styles.categoryCard}>
                      <span className={styles.featureIcon}><Icon size={22} aria-hidden /></span>
                      <span>{category.name}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        ) : null}

        <section id="faq" className={`${styles.section} ${styles.sectionTinted}`}>
          <div className={styles.container}>
            <header className={styles.sectionHead}>
              <p className={styles.eyebrow}>Вопросы и ответы</p>
              <h2>Коротко о главном</h2>
            </header>
            <div className={styles.faq}>
              {FAQ.map((item) => (
                <details key={item.question} className={styles.faqItem}>
                  <summary>{item.question} <ChevronDown size={20} aria-hidden /></summary>
                  <p>{item.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.container}>
            <div className={styles.cta}>
              <div className={styles.ctaCopy}>
                <p className={styles.eyebrowLight}>Для бизнеса</p>
                <h2>Подключите компанию к {COMPANY.brand}</h2>
                <p>Добавьте услуги, настройте график и принимайте записи онлайн уже сегодня.</p>
              </div>
              <div className={styles.heroActions}>
                <Link href="/partner/register" className={styles.goldButton}>
                  Стать партнёром <ArrowRight size={18} aria-hidden />
                </Link>
                <Link href="/partner" className={styles.outlineButton}>Войти в кабинет</Link>
              </div>
            </div>
          </div>
        </section>

        <section id="company" className={`${styles.section} ${styles.sectionTinted}`}>
          <div className={styles.container}>
            <header className={styles.sectionHead}>
              <p className={styles.eyebrow}>О компании</p>
              <h2>{COMPANY.legalName}</h2>
              <p>
                {COMPANY.brand} помогает клиентам находить услуги рядом с домом, а бизнесу — получать новых
                клиентов и вести расписание без бумажных журналов.
              </p>
            </header>
            <div className={styles.companyGrid}>
              <article className={styles.card}>
                <h3>Контакты</h3>
                <ul className={styles.contactList}>
                  <li><Phone size={18} aria-hidden /> <a href={`tel:${COMPANY.phoneHref}`}>{COMPANY.phone}</a></li>
                  <li><Mail size={18} aria-hidden /> <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a></li>
                  <li><MapPin size={18} aria-hidden /> {COMPANY.legalAddress}</li>
                  <li><Clock3 size={18} aria-hidden /> {COMPANY.workingHours}</li>
                </ul>
              </article>
              <article className={styles.card}>
                <h3>Реквизиты</h3>
                <dl className={styles.requisites}>
                  <div><dt>Наименование</dt><dd>{COMPANY.legalName}</dd></div>
                  <div><dt>БИН</dt><dd>{COMPANY.bin}</dd></div>
                  <div><dt>Юридический адрес</dt><dd>{COMPANY.legalAddress}</dd></div>
                </dl>
              </article>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
