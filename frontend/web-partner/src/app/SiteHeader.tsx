"use client";

import Link from "next/link";
import { Menu, X } from "lucide-react";
import { useState } from "react";
import { COMPANY } from "../lib/company";
import styles from "./site.module.css";

const NAV_LINKS = [
  { href: "/#plans", label: "Тарифы" },
  { href: "/#features", label: "Возможности" },
  { href: "/#how", label: "Как это работает" },
  { href: "/#categories", label: "Категории" },
  { href: "/#faq", label: "Вопросы" },
  { href: "/#company", label: "О компании" },
];

export function SiteHeader() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const closeMenu = () => setIsMenuOpen(false);

  return (
    <header className={styles.header}>
      <div className={`${styles.container} ${styles.headerRow}`}>
        <Link href="/" className={styles.logoLink} aria-label={`${COMPANY.brand} — на главную`} onClick={closeMenu}>
          <img src="/logo.svg" alt={COMPANY.brand} width={124} height={44} />
        </Link>
        <nav id="site-nav" className={`${styles.nav} ${isMenuOpen ? styles.navOpen : ""}`} aria-label="Разделы сайта">
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} onClick={closeMenu}>{link.label}</Link>
          ))}
          <Link href="/partner" className={styles.navLogin} onClick={closeMenu}>Войти в кабинет</Link>
        </nav>
        <div className={styles.headerActions}>
          <Link href="/partner" className={styles.ghostButton}>Войти</Link>
          <Link href="/partner/register" className={styles.primaryButton}>Стать партнёром</Link>
        </div>
        <button
          type="button"
          className={styles.burger}
          aria-label={isMenuOpen ? "Закрыть меню" : "Открыть меню"}
          aria-expanded={isMenuOpen}
          aria-controls="site-nav"
          onClick={() => setIsMenuOpen((value) => !value)}
        >
          {isMenuOpen ? <X size={22} aria-hidden /> : <Menu size={22} aria-hidden />}
        </button>
      </div>
    </header>
  );
}
