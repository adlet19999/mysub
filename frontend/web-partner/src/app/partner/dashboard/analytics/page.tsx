"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Download, Plus, RotateCcw, SlidersHorizontal, Trash2, X,
} from "lucide-react";
import { AnalyticsChart, type ChartPoint, type ChartType } from "./Charts";
import styles from "./page.module.css";

type GroupBy = "day" | "week" | "month";
type DatasetKey = "timeline" | "by_service" | "by_specialist" | "by_status" | "by_weekday" | "by_hour" | "by_source";
type MetricKey = "revenue" | "bookings" | "completed" | "cancelled";

type ChartWidgetConfig = {
  id: string;
  title: string;
  dataset: DatasetKey;
  metric: MetricKey;
  chartType: ChartType;
  wide: boolean;
};

type AnalyticsPayload = {
  period: { date_from: string; date_to: string; group_by: GroupBy };
  summary: {
    total_bookings: number;
    completed_bookings: number;
    cancelled_bookings: number;
    no_show_bookings: number;
    revenue: number;
    average_check: number;
    unique_clients: number;
    mobile_bookings: number;
    manual_bookings: number;
    completion_rate: number;
  };
  timeline: { period: string; label: string; revenue: number; bookings: number; completed: number; cancelled: number }[];
  by_service: { name: string; bookings: number; completed: number; revenue: number }[];
  by_specialist: { name: string; bookings: number; completed: number; revenue: number }[];
  by_status: { key: string; label: string; count: number }[];
  by_source: { key: string; label: string; count: number }[];
  by_weekday: { key: string; label: string; bookings: number; revenue: number }[];
  by_hour: { hour: string; bookings: number }[];
  filters: { specialists: string[]; services: string[] };
};

const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.trim() || "/api/v1";
const TENANT_DEFAULT = process.env.NEXT_PUBLIC_TENANT_SLUG ?? "public";

const CHART_TYPE_OPTIONS: { key: ChartType; label: string }[] = [
  { key: "area", label: "Область" },
  { key: "line", label: "Линия" },
  { key: "bar", label: "Столбцы" },
  { key: "horizontal", label: "Горизонтальная" },
  { key: "pie", label: "Круговая (Pie)" },
];

const DATASET_OPTIONS: { key: DatasetKey; label: string; metrics: MetricKey[] }[] = [
  { key: "timeline", label: "Динамика по времени", metrics: ["revenue", "bookings", "completed", "cancelled"] },
  { key: "by_service", label: "По услугам", metrics: ["revenue", "bookings", "completed"] },
  { key: "by_specialist", label: "По специалистам", metrics: ["revenue", "bookings", "completed"] },
  { key: "by_status", label: "По статусам", metrics: ["bookings"] },
  { key: "by_weekday", label: "По дням недели", metrics: ["bookings", "revenue"] },
  { key: "by_hour", label: "По часам (пики)", metrics: ["bookings"] },
  { key: "by_source", label: "Источники записей", metrics: ["bookings"] },
];

const METRIC_LABELS: Record<MetricKey, string> = {
  revenue: "Выручка (₸)",
  bookings: "Записи",
  completed: "Завершённые",
  cancelled: "Отменённые",
};

const DEFAULT_WIDGETS: ChartWidgetConfig[] = [
  { id: "w-timeline-rev", title: "Динамика выручки", dataset: "timeline", metric: "revenue", chartType: "area", wide: true },
  { id: "w-status-pie", title: "Распределение по статусам", dataset: "by_status", metric: "bookings", chartType: "pie", wide: false },
  { id: "w-services-bar", title: "Топ услуг по выручке", dataset: "by_service", metric: "revenue", chartType: "horizontal", wide: false },
  { id: "w-weekday-bar", title: "Нагрузка по дням недели", dataset: "by_weekday", metric: "bookings", chartType: "bar", wide: false },
  { id: "w-hours-line", title: "Пиковые часы записей", dataset: "by_hour", metric: "bookings", chartType: "line", wide: false },
];

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function daysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return toIsoDate(date);
}

function formatMoney(value: number): string {
  return `${Math.round(value).toLocaleString("ru-RU")} ₸`;
}

function extractPoints(data: AnalyticsPayload, widget: ChartWidgetConfig): { points: ChartPoint[]; isCurrency: boolean } {
  const isCurrency = widget.metric === "revenue";
  switch (widget.dataset) {
    case "timeline":
      return {
        isCurrency,
        points: data.timeline.map((item) => ({
          label: item.label,
          value: item[widget.metric] ?? 0,
        })),
      };
    case "by_service":
      return {
        isCurrency,
        points: data.by_service.map((item) => ({
          label: item.name,
          value: widget.metric === "revenue" ? item.revenue : widget.metric === "completed" ? item.completed : item.bookings,
        })),
      };
    case "by_specialist":
      return {
        isCurrency,
        points: data.by_specialist.map((item) => ({
          label: item.name,
          value: widget.metric === "revenue" ? item.revenue : widget.metric === "completed" ? item.completed : item.bookings,
        })),
      };
    case "by_status":
      return {
        isCurrency: false,
        points: data.by_status.map((item) => ({ label: item.label, value: item.count })),
      };
    case "by_source":
      return {
        isCurrency: false,
        points: data.by_source.map((item) => ({ label: item.label, value: item.count })),
      };
    case "by_weekday":
      return {
        isCurrency,
        points: data.by_weekday.map((item) => ({
          label: item.label,
          value: widget.metric === "revenue" ? item.revenue : item.bookings,
        })),
      };
    case "by_hour":
      return {
        isCurrency: false,
        points: data.by_hour.map((item) => ({ label: item.hour, value: item.bookings })),
      };
  }
}

export default function PartnerAnalyticsPage() {
  const [partnerEmail, setPartnerEmail] = useState("");
  const [dateFrom, setDateFrom] = useState(() => daysAgo(29));
  const [dateTo, setDateTo] = useState(() => toIsoDate(new Date()));
  const [groupBy, setGroupBy] = useState<GroupBy>("day");
  const [specialist, setSpecialist] = useState("");
  const [service, setService] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");

  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState<"" | "xlsx" | "csv">("");

  const [widgets, setWidgets] = useState<ChartWidgetConfig[]>(DEFAULT_WIDGETS);
  const [showKpis, setShowKpis] = useState(true);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDataset, setNewDataset] = useState<DatasetKey>("by_specialist");
  const [newMetric, setNewMetric] = useState<MetricKey>("revenue");
  const [newChartType, setNewChartType] = useState<ChartType>("bar");
  const [newWide, setNewWide] = useState(false);

  const storageKey = useMemo(
    () => (partnerEmail ? `partner_analytics_layout_v1:${partnerEmail}` : ""),
    [partnerEmail],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const raw = localStorage.getItem("partner_auth_user");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { email?: string; username?: string };
      const email = (parsed.email || parsed.username || "").trim().toLowerCase();
      if (email) setPartnerEmail(email);
    } catch {
      // ignore invalid auth storage
    }
  }, []);

  useEffect(() => {
    if (!storageKey || typeof window === "undefined") return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (!saved) return;
      const parsed = JSON.parse(saved) as { widgets?: ChartWidgetConfig[]; showKpis?: boolean };
      if (Array.isArray(parsed.widgets) && parsed.widgets.length > 0) setWidgets(parsed.widgets);
      if (typeof parsed.showKpis === "boolean") setShowKpis(parsed.showKpis);
    } catch {
      // ignore invalid saved layout
    }
  }, [storageKey]);

  function persistLayout(nextWidgets: ChartWidgetConfig[], nextShowKpis = showKpis) {
    setWidgets(nextWidgets);
    setShowKpis(nextShowKpis);
    if (storageKey && typeof window !== "undefined") {
      localStorage.setItem(storageKey, JSON.stringify({ widgets: nextWidgets, showKpis: nextShowKpis }));
    }
  }

  function buildQueryParams() {
    const params = new URLSearchParams({
      date_from: dateFrom,
      date_to: dateTo,
      group_by: groupBy,
      status: statusFilter,
      source: sourceFilter,
    });
    if (specialist) params.set("specialist", specialist);
    if (service) params.set("service", service);
    return params;
  }

  useEffect(() => {
    if (!partnerEmail) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const response = await fetch(`${API_BASE}/partner/analytics/?${buildQueryParams().toString()}`, {
          headers: { "X-Tenant": TENANT_DEFAULT, "X-Partner-Email": partnerEmail },
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await response.json()) as AnalyticsPayload & { message?: string };
        if (!response.ok) throw new Error(payload.message || "Не удалось загрузить аналитику");
        setData(payload);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "Не удалось загрузить аналитику");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [partnerEmail, dateFrom, dateTo, groupBy, specialist, service, statusFilter, sourceFilter]);

  function applyPreset(days: number, nextGroup: GroupBy) {
    setDateFrom(daysAgo(days - 1));
    setDateTo(toIsoDate(new Date()));
    setGroupBy(nextGroup);
  }

  async function downloadReport(fileFormat: "xlsx" | "csv") {
    if (!partnerEmail || exporting) return;
    setExporting(fileFormat);
    setError("");
    try {
      const params = buildQueryParams();
      params.set("file_format", fileFormat);
      const response = await fetch(`${API_BASE}/partner/analytics/export/?${params.toString()}`, {
        headers: { "X-Tenant": TENANT_DEFAULT, "X-Partner-Email": partnerEmail },
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || "Не удалось выгрузить отчёт");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `mysub-analytics-${dateFrom}_${dateTo}.${fileFormat}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось выгрузить отчёт");
    } finally {
      setExporting("");
    }
  }

  function updateWidget(id: string, patch: Partial<ChartWidgetConfig>) {
    persistLayout(widgets.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function moveWidget(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= widgets.length) return;
    const next = [...widgets];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    persistLayout(next);
  }

  function removeWidget(id: string) {
    persistLayout(widgets.filter((item) => item.id !== id));
  }

  function handleDatasetChange(nextDataset: DatasetKey) {
    setNewDataset(nextDataset);
    const allowed = DATASET_OPTIONS.find((item) => item.key === nextDataset)?.metrics ?? ["bookings"];
    if (!allowed.includes(newMetric)) setNewMetric(allowed[0]);
  }

  function addWidget() {
    const datasetLabel = DATASET_OPTIONS.find((item) => item.key === newDataset)?.label ?? "График";
    const title = newTitle.trim() || `${datasetLabel}: ${METRIC_LABELS[newMetric]}`;
    const next: ChartWidgetConfig = {
      id: `w-${Date.now()}`,
      title,
      dataset: newDataset,
      metric: newMetric,
      chartType: newChartType,
      wide: newWide,
    };
    persistLayout([...widgets, next]);
    setNewTitle("");
    setIsAddOpen(false);
  }

  const allowedNewMetrics = DATASET_OPTIONS.find((item) => item.key === newDataset)?.metrics ?? ["bookings"];

  return (
    <section className={styles.page}>
      <header className={styles.header}>
        <div>
          <h2 className={styles.title}>Аналитика</h2>
          <p className={styles.subtitle}>Настраивайте графики под свой бизнес и выгружайте отчёты в Excel</p>
        </div>

        <div className={styles.headerActions}>
          <button type="button" className={styles.secondaryBtn} onClick={() => setIsAddOpen(true)}>
            <Plus size={16} aria-hidden /> Добавить график
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => void downloadReport("csv")}
            disabled={Boolean(exporting) || loading}
          >
            <Download size={16} aria-hidden /> {exporting === "csv" ? "Выгрузка..." : "CSV"}
          </button>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={() => void downloadReport("xlsx")}
            disabled={Boolean(exporting) || loading}
          >
            <Download size={16} aria-hidden /> {exporting === "xlsx" ? "Формируем..." : "Скачать Excel"}
          </button>
        </div>
      </header>

      <section className={styles.toolbar} aria-label="Фильтры аналитики">
        <div className={styles.presets}>
          <button type="button" onClick={() => applyPreset(7, "day")}>7 дней</button>
          <button type="button" onClick={() => applyPreset(30, "day")}>30 дней</button>
          <button type="button" onClick={() => applyPreset(90, "week")}>90 дней</button>
          <button type="button" onClick={() => applyPreset(365, "month")}>Год</button>
        </div>

        <div className={styles.filterGrid}>
          <label>
            <span>С даты</span>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </label>
          <label>
            <span>По дату</span>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </label>
          <label>
            <span>Группировка</span>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
              <option value="day">По дням</option>
              <option value="week">По неделям</option>
              <option value="month">По месяцам</option>
            </select>
          </label>
          <label>
            <span>Специалист</span>
            <select value={specialist} onChange={(e) => setSpecialist(e.target.value)}>
              <option value="">Все специалисты</option>
              {(data?.filters.specialists ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label>
            <span>Услуга</span>
            <select value={service} onChange={(e) => setService(e.target.value)}>
              <option value="">Все услуги</option>
              {(data?.filters.services ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label>
            <span>Статус</span>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">Все статусы</option>
              <option value="completed">Завершённые</option>
              <option value="booked">Запланированные</option>
              <option value="cancelled">Отменённые</option>
              <option value="no_show">Неявки</option>
            </select>
          </label>
        </div>

        <div className={styles.toolbarBottom}>
          <label className={styles.toggleKpi}>
            <input
              type="checkbox"
              checked={showKpis}
              onChange={(e) => persistLayout(widgets, e.target.checked)}
            />
            <span>Показывать сводные карточки KPI</span>
          </label>

          <button
            type="button"
            className={styles.resetBtn}
            onClick={() => persistLayout(DEFAULT_WIDGETS, true)}
          >
            <RotateCcw size={14} aria-hidden /> Сбросить дашборд
          </button>
        </div>
      </section>

      {error ? <p className={styles.errorBanner} role="alert">{error}</p> : null}

      {showKpis && data ? (
        <section className={styles.kpiGrid} aria-label="Ключевые показатели">
          <article className={`${styles.kpiCard} ${styles.kpiHighlight}`}>
            <span>Выручка</span>
            <strong>{formatMoney(data.summary.revenue)}</strong>
            <small>По завершённым записям</small>
          </article>
          <article className={styles.kpiCard}>
            <span>Всего записей</span>
            <strong>{data.summary.total_bookings.toLocaleString("ru-RU")}</strong>
            <small>Завершено: {data.summary.completed_bookings}</small>
          </article>
          <article className={styles.kpiCard}>
            <span>Средний чек</span>
            <strong>{formatMoney(data.summary.average_check)}</strong>
            <small>На 1 завершённый визит</small>
          </article>
          <article className={styles.kpiCard}>
            <span>Выполнение</span>
            <strong>{data.summary.completion_rate}%</strong>
            <small>Отмен: {data.summary.cancelled_bookings} · Неявок: {data.summary.no_show_bookings}</small>
          </article>
          <article className={styles.kpiCard}>
            <span>Уникальные клиенты</span>
            <strong>{data.summary.unique_clients.toLocaleString("ru-RU")}</strong>
            <small>За выбранный период</small>
          </article>
          <article className={styles.kpiCard}>
            <span>Из приложения</span>
            <strong>{data.summary.mobile_bookings.toLocaleString("ru-RU")}</strong>
            <small>Вручную: {data.summary.manual_bookings}</small>
          </article>
        </section>
      ) : null}

      {loading && !data ? (
        <div className={styles.loadingCard}>Загружаем аналитику...</div>
      ) : (
        <section className={styles.chartsGrid} aria-label="Графики дашборда">
          {widgets.map((widget, index) => {
            const datasetMeta = DATASET_OPTIONS.find((item) => item.key === widget.dataset);
            const allowedMetrics = datasetMeta?.metrics ?? ["bookings"];
            const extracted = data ? extractPoints(data, widget) : { points: [], isCurrency: false };

            return (
              <article
                key={widget.id}
                className={`${styles.chartCard} ${widget.wide ? styles.chartCardWide : ""}`}
              >
                <header className={styles.chartHeader}>
                  <div className={styles.chartTitleWrap}>
                    <h3>{widget.title}</h3>
                    <span className={styles.chartSub}>{datasetMeta?.label}</span>
                  </div>

                  <div className={styles.chartControls}>
                    {allowedMetrics.length > 1 ? (
                      <select
                        aria-label="Метрика графика"
                        value={widget.metric}
                        onChange={(e) => updateWidget(widget.id, { metric: e.target.value as MetricKey })}
                      >
                        {allowedMetrics.map((m) => <option key={m} value={m}>{METRIC_LABELS[m]}</option>)}
                      </select>
                    ) : null}

                    <select
                      aria-label="Тип графика"
                      value={widget.chartType}
                      onChange={(e) => updateWidget(widget.id, { chartType: e.target.value as ChartType })}
                    >
                      {CHART_TYPE_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
                    </select>

                    <button
                      type="button"
                      className={styles.iconBtn}
                      title={widget.wide ? "Сделать в половину ширины" : "Растянуть на всю ширину"}
                      onClick={() => updateWidget(widget.id, { wide: !widget.wide })}
                    >
                      <SlidersHorizontal size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={styles.iconBtn}
                      title="Переместить раньше"
                      disabled={index === 0}
                      onClick={() => moveWidget(index, -1)}
                    >
                      <ArrowLeft size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={styles.iconBtn}
                      title="Переместить позже"
                      disabled={index === widgets.length - 1}
                      onClick={() => moveWidget(index, 1)}
                    >
                      <ArrowRight size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                      title="Удалить график"
                      onClick={() => removeWidget(widget.id)}
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                </header>

                <AnalyticsChart
                  chartId={widget.id}
                  type={widget.chartType}
                  data={extracted.points}
                  isCurrency={extracted.isCurrency}
                />
              </article>
            );
          })}

          {!widgets.length ? (
            <div className={styles.emptyDashboard}>
              <p>На дашборде пока нет графиков.</p>
              <button type="button" className={styles.primaryBtn} onClick={() => setIsAddOpen(true)}>
                <Plus size={16} aria-hidden /> Добавить первый график
              </button>
            </div>
          ) : null}
        </section>
      )}

      {isAddOpen ? (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true" aria-label="Добавить график">
          <div className={styles.modal}>
            <header className={styles.modalHeader}>
              <h3>Новый график</h3>
              <button type="button" className={styles.iconBtn} onClick={() => setIsAddOpen(false)} aria-label="Закрыть">
                <X size={18} aria-hidden />
              </button>
            </header>

            <div className={styles.modalBody}>
              <label>
                <span>Название графика (необязательно)</span>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Например: Выручка по мастерам"
                />
              </label>

              <label>
                <span>Разрез данных</span>
                <select value={newDataset} onChange={(e) => handleDatasetChange(e.target.value as DatasetKey)}>
                  {DATASET_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
                </select>
              </label>

              <label>
                <span>Показатель</span>
                <select value={newMetric} onChange={(e) => setNewMetric(e.target.value as MetricKey)}>
                  {allowedNewMetrics.map((m) => <option key={m} value={m}>{METRIC_LABELS[m]}</option>)}
                </select>
              </label>

              <label>
                <span>Тип графика</span>
                <select value={newChartType} onChange={(e) => setNewChartType(e.target.value as ChartType)}>
                  {CHART_TYPE_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
                </select>
              </label>

              <label className={styles.toggleKpi}>
                <input type="checkbox" checked={newWide} onChange={(e) => setNewWide(e.target.checked)} />
                <span>На всю ширину экрана</span>
              </label>
            </div>

            <footer className={styles.modalFooter}>
              <button type="button" className={styles.secondaryBtn} onClick={() => setIsAddOpen(false)}>Отмена</button>
              <button type="button" className={styles.primaryBtn} onClick={addWidget}>Добавить на дашборд</button>
            </footer>
          </div>
        </div>
      ) : null}
    </section>
  );
}
