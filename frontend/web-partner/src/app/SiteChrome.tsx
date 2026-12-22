import Link from "next/link";
import { Mail, MapPin, Phone } from "lucide-react";
import { COMPANY } from "../lib/company";
import { SiteHeader } from "./SiteHeader";
import styles from "./site.module.css";

const LEGAL_TABS = [
  { href: "/privacy", label: "Политика конфиденциальности" },
  { href: "/offer", label: "Публичная оферта" },
  { href: "/data-deletion", label: "Удаление данных" },
];

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={`${styles.container} ${styles.footerGrid}`}>
        <div>
          <p className={styles.footerBrand}>{COMPANY.brand}</p>
          <p>Сервис подписки и онлайн-записи к партнёрам.</p>
          <p>{COMPANY.legalName} · БИН {COMPANY.bin}</p>
        </div>
        <div>
          <h3>Контакты</h3>
          <p><Phone size={15} aria-hidden /> <a href={`tel:${COMPANY.phoneHref}`}>{COMPANY.phone}</a></p>
          <p><Mail size={15} aria-hidden /> <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a></p>
          <p><MapPin size={15} aria-hidden /> {COMPANY.legalAddress}</p>
        </div>
        <div>
          <h3>Документы</h3>
          {LEGAL_TABS.map((tab) => <p key={tab.href}><Link href={tab.href}>{tab.label}</Link></p>)}
        </div>
        <div>
          <h3>Партнёрам</h3>
          <p><Link href="/partner/register">Стать партнёром</Link></p>
          <p><Link href="/partner">Кабинет партнёра</Link></p>
        </div>
      </div>
      <div className={`${styles.container} ${styles.copyright}`}>
        <span>© {new Date().getFullYear()} {COMPANY.legalName}. Все права защищены.</span>
        <span>{COMPANY.workingHours}</span>
      </div>
    </footer>
  );
}

export type LegalSection = { title: string; paragraphs: string[] };

export function LegalPage({ path, title, sections }: { path: string; title: string; sections: LegalSection[] }) {
  return (
    <div className={styles.site}>
      <SiteHeader />
      <main className={styles.legalMain}>
        <div className={`${styles.container} ${styles.legal}`}>
          <nav className={styles.legalTabs} aria-label="Документы">
            {LEGAL_TABS.map((tab) => (
              <Link
                key={tab.href}
                href={tab.href}
                className={tab.href === path ? styles.legalTabActive : styles.legalTab}
                aria-current={tab.href === path ? "page" : undefined}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
          <article className={styles.legalCard}>
            <h1>{title}</h1>
            <p className={styles.legalMeta}>Редакция от {COMPANY.legalUpdatedAt}</p>
            {sections.map((section, index) => (
              <section key={section.title}>
                <h2>{index + 1}. {section.title}</h2>
                {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              </section>
            ))}
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
