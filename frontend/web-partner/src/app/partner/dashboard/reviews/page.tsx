"use client";

import { useEffect, useMemo, useState } from "react";
import { Search, Star } from "lucide-react";
import styles from "./page.module.css";

type PartnerReview = {
  id: number;
  booking_id: number;
  rating: number;
  comment: string;
  language: string;
  created_at: string;
  service_name: string;
  specialist_name: string;
  visit_starts_at: string | null;
  author_name: string;
};

type ReviewsPayload = {
  summary: {
    rating: number | null;
    total: number;
    distribution: Record<string, number>;
  };
  reviews: PartnerReview[];
};

const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.trim() || "/api/v1";
const TENANT_DEFAULT = process.env.NEXT_PUBLIC_TENANT_SLUG ?? "public";

function formatDateTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("ru-RU", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date);
}

function RatingStars({ rating }: { rating: number }) {
  return (
    <span className={styles.stars} aria-label={`Оценка ${rating} из 5`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          size={16}
          className={star <= rating ? styles.starFilled : styles.starEmpty}
          fill={star <= rating ? "currentColor" : "none"}
        />
      ))}
    </span>
  );
}

export default function PartnerReviewsPage() {
  const [partnerEmail, setPartnerEmail] = useState("");
  const [authResolved, setAuthResolved] = useState(false);
  const [data, setData] = useState<ReviewsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ratingFilter, setRatingFilter] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const raw = localStorage.getItem("partner_auth_user");
    if (!raw) {
      setAuthResolved(true);
      setLoading(false);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as { email?: string; username?: string };
      const email = (parsed.email || parsed.username || "").trim().toLowerCase();
      if (email) setPartnerEmail(email);
    } catch {
      // ignore corrupted payload
    } finally {
      setAuthResolved(true);
    }
  }, []);

  async function loadReviews() {
    if (!partnerEmail) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}/partner/reviews/`, {
        headers: {
          "Content-Type": "application/json",
          "X-Tenant": TENANT_DEFAULT,
          "X-Partner-Email": partnerEmail,
        },
        cache: "no-store",
      });
      const payload = (await response.json()) as ReviewsPayload & { message?: string };
      if (!response.ok) {
        setError(payload.message || "Не удалось загрузить отзывы");
        return;
      }
      setData(payload);
    } catch {
      setError("Не удалось подключиться к серверу");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!authResolved) return;
    void loadReviews();
  }, [authResolved, partnerEmail]);

  const filteredReviews = useMemo(() => {
    const items = data?.reviews ?? [];
    const query = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (ratingFilter !== null && item.rating !== ratingFilter) return false;
      if (!query) return true;
      return (
        item.comment.toLowerCase().includes(query) ||
        item.author_name.toLowerCase().includes(query) ||
        item.service_name.toLowerCase().includes(query) ||
        item.specialist_name.toLowerCase().includes(query)
      );
    });
  }, [data, ratingFilter, searchQuery]);

  const summary = data?.summary;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Отзывы</h1>
          <p className={styles.subtitle}>
            Опубликованные отзывы клиентов о вашем заведении после модерации администратором
          </p>
        </div>
        <button type="button" className={styles.refreshButton} onClick={() => void loadReviews()} disabled={loading}>
          Обновить
        </button>
      </header>

      {loading ? <div className={styles.stateBox}>Загружаем отзывы...</div> : null}

      {!loading && error ? (
        <div className={styles.stateBox}>
          <p>{error}</p>
          <button type="button" className={styles.refreshButton} onClick={() => void loadReviews()}>
            Повторить
          </button>
        </div>
      ) : null}

      {!loading && !error && summary ? (
        <>
          <section className={styles.summaryGrid}>
            <article className={styles.ratingCard}>
              <span className={styles.ratingLabel}>Средний рейтинг</span>
              <div className={styles.ratingValueRow}>
                <strong>{summary.rating !== null ? summary.rating.toFixed(1) : "—"}</strong>
                <RatingStars rating={Math.round(summary.rating ?? 0)} />
              </div>
              <small>Всего одобренных отзывов: {summary.total}</small>
            </article>

            <article className={styles.distributionCard}>
              {[5, 4, 3, 2, 1].map((star) => {
                const count = summary.distribution[String(star)] || 0;
                const percent = summary.total > 0 ? Math.round((count / summary.total) * 100) : 0;
                return (
                  <button
                    key={star}
                    type="button"
                    className={`${styles.distRow} ${ratingFilter === star ? styles.distRowActive : ""}`}
                    onClick={() => setRatingFilter((current) => (current === star ? null : star))}
                  >
                    <span className={styles.distStar}>{star} ★</span>
                    <span className={styles.distTrack}>
                      <span className={styles.distFill} style={{ width: `${percent}%` }} />
                    </span>
                    <span className={styles.distCount}>{count}</span>
                  </button>
                );
              })}
            </article>
          </section>

          <section className={styles.controls}>
            <div className={styles.filterPills}>
              <button
                type="button"
                className={ratingFilter === null ? styles.pillActive : styles.pill}
                onClick={() => setRatingFilter(null)}
              >
                Все ({summary.total})
              </button>
              {[5, 4, 3, 2, 1].map((star) => (
                <button
                  key={star}
                  type="button"
                  className={ratingFilter === star ? styles.pillActive : styles.pill}
                  onClick={() => setRatingFilter(star)}
                >
                  {star} ★ ({summary.distribution[String(star)] || 0})
                </button>
              ))}
            </div>

            <label className={styles.searchBox}>
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Поиск по тексту, услуге, мастеру..."
              />
            </label>
          </section>

          {filteredReviews.length ? (
            <section className={styles.list}>
              {filteredReviews.map((review) => (
                <article key={review.id} className={styles.card}>
                  <div className={styles.cardHead}>
                    <div className={styles.authorBlock}>
                      <span className={styles.avatar}>{review.author_name.slice(0, 1).toUpperCase()}</span>
                      <div>
                        <strong>{review.author_name}</strong>
                        <small>{formatDateTime(review.created_at)}</small>
                      </div>
                    </div>
                    <RatingStars rating={review.rating} />
                  </div>

                  <div className={styles.metaRow}>
                    <span>Услуга: <b>{review.service_name}</b></span>
                    {review.specialist_name ? <span>Специалист: <b>{review.specialist_name}</b></span> : null}
                    <span>Визит: <b>{formatDateTime(review.visit_starts_at)}</b></span>
                  </div>

                  <p className={review.comment ? styles.comment : styles.commentEmpty}>
                    {review.comment || "Клиент оставил оценку без комментария."}
                  </p>
                </article>
              ))}
            </section>
          ) : (
            <div className={styles.stateBox}>
              {summary.total === 0
                ? "Одобренных отзывов пока нет. Новые отзывы клиентов появляются здесь после проверки администратором."
                : "По выбранному фильтру отзывов не найдено."}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
