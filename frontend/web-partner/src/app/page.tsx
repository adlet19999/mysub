import Link from "next/link";
import {
  ArrowRight, CalendarDays, Car, Check, ChevronDown, Clock3, Coffee, CreditCard, Droplets, Dumbbell,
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
const TITLE = "MySub — подписка на услуги и онлайн-запись к партнёрам";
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

const STAT_LABELS: { key: keyof Stats; label: string }[] = [
  { key: "partners", label: "Партнёры" },
  { key: "services", label: "Услуги в каталоге" },
  { key: "subscriptions", label: "Активные подписки" },
  { key: "bookings", label: "Записи клиентов" },
];

const HERO_POINTS = ["Онлайн-запись без звонков", "Цены для подписчиков", "Кабинет для бизнеса"];

const HERO_SLOTS = [
  { time: "10:00", title: "Языковой курс", place: "Кружки и курсы", badge: "−20%" },
  { time: "13:30", title: "Бизнес-ланч", place: "Кафе и рестораны", badge: "Столик" },
  { time: "18:00", title: "Тренировка в зале", place: "Спорт", badge: "−15%" },
];

const FEATURES = [
  { icon: CalendarDays, title: "Онлайн-запись", text: "Клиенты сами выбирают услугу, специалиста и свободное время — без звонков и переписок." },
  { icon: CreditCard, title: "Единая подписка", text: "Одна подписка открывает цены для подписчиков у всех партнёров сервиса." },
  { icon: Clock3, title: "График специалистов", text: "Рабочие дни, перерывы и акции по часам настраиваются в календаре за пару минут." },
  { icon: Users, title: "Группы и абонементы", text: "Групповые занятия с набором участников и абонементы на несколько посещений." },
  { icon: Utensils, title: "Бронирование столиков", text: "Для кафе и ресторанов: бронь на дату, время и нужное число гостей." },
  { icon: TrendingUp, title: "Статистика и команда", text: "Записи, посещения и выручка в одном кабинете. Доступ можно выдать менеджерам." },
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
  const [stats, categoriesPayload] = await Promise.all([
    loadJson<Stats>("/api/v1/common/public-stats/"),
    loadJson<CategoriesPayload>("/api/v1/common/business-categories/"),
  ]);
  const categories = categoriesPayload?.categories ?? [];

  return (
    <div className={styles.site}>
      <SiteHeader />
      <main>
        <section className={styles.hero}>
          <div className={`${styles.container} ${styles.heroGrid}`}>
            <div>
              <p className={styles.eyebrowLight}>Сервис подписки и онлайн-записи</p>
              <h1>Одна подписка — услуги рядом с вами</h1>
              <p className={styles.heroLead}>
                Кафе и рестораны, спорт, салоны красоты, кружки и курсы. Записывайтесь онлайн и получайте
                цены для подписчиков {COMPANY.brand}.
              </p>
              <div className={styles.heroActions}>
                <Link href="/partner/register" className={styles.lightButton}>
                  Стать партнёром <ArrowRight size={18} aria-hidden />
                </Link>
                <Link href="/#how" className={styles.outlineButton}>Как это работает</Link>
              </div>
              <ul className={styles.heroPoints}>
                {HERO_POINTS.map((point) => <li key={point}><Check size={16} aria-hidden /> {point}</li>)}
              </ul>
            </div>
            <div className={styles.heroVisual} aria-hidden>
              <div className={styles.previewCard}>
                <div className={styles.previewHead}>
                  <span>Мои записи</span>
                  <b>Подписка активна</b>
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
        </section>

        {stats ? (
          <section className={styles.statsSection} aria-label={`${COMPANY.brand} в цифрах`}>
            <div className={`${styles.container} ${styles.stats}`}>
              {STAT_LABELS.map((item) => (
                <div key={item.key} className={styles.statItem}>
                  <strong>{stats[item.key].toLocaleString("ru-RU")}</strong>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section id="features" className={styles.section}>
          <div className={styles.container}>
            <header className={styles.sectionHead}>
              <p className={styles.eyebrow}>Возможности</p>
              <h2>Всё для записи и работы с клиентами</h2>
              <p>Один сервис закрывает путь клиента от выбора услуги до визита, а бизнесу даёт понятный кабинет.</p>
            </header>
            <div className={styles.featureGrid}>
              {FEATURES.map((feature) => (
                <article key={feature.title} className={styles.featureCard}>
                  <span className={styles.featureIcon}><feature.icon size={22} aria-hidden /></span>
                  <h3>{feature.title}</h3>
                  <p>{feature.text}</p>
                </article>
              ))}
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
              </header>
              <ul className={styles.categoryGrid}>
                {categories.map((category) => {
                  const Icon = categoryIcon(category.name);
                  return (
                    <li key={category.id} className={styles.categoryCard}>
                      <span className={styles.featureIcon}><Icon size={22} aria-hidden /></span>
                      {category.name}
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
              <div>
                <h2>Подключите бизнес к {COMPANY.brand}</h2>
                <p>Добавьте услуги, настройте график и принимайте записи онлайн уже сегодня.</p>
              </div>
              <div className={styles.heroActions}>
                <Link href="/partner/register" className={styles.lightButton}>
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
