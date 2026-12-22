"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Download, Plus, RotateCcw, SlidersHorizontal, Trash2, X,
} from "lucide-react";
import { DatePicker } from "../../../../components/DatePicker";
import { SelectDropdown } from "../../../../components/SelectDropdown";
import { AnalyticsChart, type ChartPoint, type ChartType } from "./Charts";
import styles from "./page.module.css";

type GroupBy = "day" | "week" | "month";
type DatasetKey = "timeline" | "by_service" | "by_specialist" | "by_status" | "by_weekday" | "by_hour" | "by_source";
type MetricKey = "revenue" | "bookings" | "completed" | "cancelled";
type KpiMetricKey =
  | "revenue"
  | "total_bookings"
  | "completed_bookings"
  | "cancelled_bookings"
  | "no_show_bookings"
  | "average_check"
  | "unique_clients"
  | "mobile_bookings"
  | "completion_rate";

type ChartWidgetConfig = {
  id: string;
  kind: "chart";
  title: string;
  dataset: DatasetKey;
  metric: MetricKey;
  chartType: ChartType;
  wide: boolean;
};

type KpiWidgetConfig = {
  id: string;
  kind: "kpi";
  title: string;
  kpiMetric: KpiMetricKey;
  accent?: boolean;
};

type DashboardWidget = ChartWidgetConfig | KpiWidgetConfig;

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
  widgets?: DashboardWidget[];
};

const API_BASE = process.env.NEXT_PUBLIC_API_BASE?.trim() || "/api/v1";
const TENANT_DEFAULT = process.env.NEXT_PUBLIC_TENANT_SLUG ?? "public";

const CHART_TYPE_OPTIONS: { key: ChartType; label: string }[] = [
  { key: "bar", label: "Столбчатая" },
  { key: "line", label: "Линейная" },
  { key: "area", label: "Линейная с заливкой" },
  { key: "pie", label: "Круговая (Пирог)" },
  { key: "horizontal", label: "Горизонтальная" },
];

const DATASET_OPTIONS: { key: DatasetKey; label: string; metrics: MetricKey[] }[] = [
  { key: "timeline", label: "По времени (дни / недели / месяцы)", metrics: ["revenue", "bookings", "completed", "cancelled"] },
  { key: "by_service", label: "В срезе услуг", metrics: ["revenue", "bookings", "completed"] },
  { key: "by_specialist", label: "В срезе специалистов", metrics: ["revenue", "bookings", "completed"] },
  { key: "by_status", label: "По статусам записей", metrics: ["bookings"] },
  { key: "by_weekday", label: "По дням недели (Пн–Вс)", metrics: ["bookings", "revenue"] },
  { key: "by_hour", label: "По часам (пиковая нагрузка)", metrics: ["bookings"] },
  { key: "by_source", label: "По источникам (Приложение / Вручную)", metrics: ["bookings"] },
];

const KPI_OPTIONS: { key: KpiMetricKey; label: string; hint: string }[] = [
  { key: "revenue", label: "Общая выручка", hint: "По завершённым записям" },
  { key: "total_bookings", label: "Общее количество записей", hint: "Все записи за период" },
  { key: "completed_bookings", label: "Завершённые записи", hint: "Состоявшиеся визиты" },
  { key: "cancelled_bookings", label: "Отменённые записи", hint: "Отмены за период" },
  { key: "no_show_bookings", label: "Неявки", hint: "Клиент не пришёл" },
  { key: "average_check", label: "Средний чек", hint: "На 1 завершённый визит" },
  { key: "unique_clients", label: "Уникальные клиенты", hint: "Разных клиентов за период" },
  { key: "mobile_bookings", label: "Записи из приложения", hint: "Оформлено клиентами онлайн" },
  { key: "completion_rate", label: "Процент выполнения", hint: "Доля завершённых записей" },
];

const METRIC_LABELS: Record<MetricKey, string> = {
  revenue: "Выручка (₸)",
  bookings: "Количество записей",
  completed: "Завершённые",
  cancelled: "Отменённые",
};

function formatKpiValue(summary: AnalyticsPayload["summary"], key: KpiMetricKey): string {
  if (key === "revenue" || key === "average_check") return formatMoney(summary[key]);
  if (key === "completion_rate") return `${summary.completion_rate}%`;
  return summary[key].toLocaleString("ru-RU");
}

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

  const [widgets, setWidgets] = useState<DashboardWidget[]>([]);
  const [layoutLoaded, setLayoutLoaded] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newKind, setNewKind] = useState<"chart" | "kpi">("chart");
  const [newTitle, setNewTitle] = useState("");
  const [newDataset, setNewDataset] = useState<DatasetKey>("by_service");
  const [newMetric, setNewMetric] = useState<MetricKey>("revenue");
  const [newChartType, setNewChartType] = useState<ChartType>("bar");
  const [newWide, setNewWide] = useState(false);
  const [newKpiMetric, setNewKpiMetric] = useState<KpiMetricKey>("revenue");
  const [newKpiAccent, setNewKpiAccent] = useState(false);

  const storageKey = useMemo(
    () => (partnerEmail ? `partner_analytics_layout_v2:${partnerEmail}` : ""),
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

  async function saveLayoutToServer(nextWidgets: DashboardWidget[]) {
    if (!partnerEmail) return;
    try {
      const response = await fetch(`${API_BASE}/partner/analytics/layout/`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Tenant": TENANT_DEFAULT,
          "X-Partner-Email": partnerEmail,
        },
        body: JSON.stringify({ widgets: nextWidgets }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        setError(payload?.message || "Не удалось сохранить раскладку дашборда");
      }
    } catch {
      setError("Не удалось сохранить раскладку дашборда");
    }
  }

  function persistLayout(nextWidgets: DashboardWidget[]) {
    setWidgets(nextWidgets);
    if (storageKey && typeof window !== "undefined") {
      localStorage.setItem(storageKey, JSON.stringify({ widgets: nextWidgets }));
    }
    void saveLayoutToServer(nextWidgets);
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
        if (!layoutLoaded) {
          const serverWidgets = Array.isArray(payload.widgets) ? payload.widgets : [];
          if (serverWidgets.length > 0) {
            setWidgets(serverWidgets);
          } else if (storageKey && typeof window !== "undefined") {
            try {
              const localRaw = localStorage.getItem(storageKey);
              const localParsed = localRaw ? (JSON.parse(localRaw) as { widgets?: DashboardWidget[] }) : null;
              if (Array.isArray(localParsed?.widgets) && localParsed.widgets.length > 0) {
                setWidgets(localParsed.widgets);
                void saveLayoutToServer(localParsed.widgets);
              } else {
                setWidgets([]);
              }
            } catch {
              setWidgets([]);
            }
          }
          setLayoutLoaded(true);
        }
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

  function updateChartWidget(id: string, patch: Partial<ChartWidgetConfig>) {
    persistLayout(
      widgets.map((item) => (item.id === id && item.kind === "chart" ? { ...item, ...patch } : item)),
    );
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

  function openAddModal(kind: "chart" | "kpi") {
    setNewKind(kind);
    setNewTitle("");
    setIsAddOpen(true);
  }

  function handleDatasetChange(nextDataset: DatasetKey) {
    setNewDataset(nextDataset);
    const allowed = DATASET_OPTIONS.find((item) => item.key === nextDataset)?.metrics ?? ["bookings"];
    if (!allowed.includes(newMetric)) setNewMetric(allowed[0]);
  }

  function addWidget() {
    if (newKind === "kpi") {
      const kpiMeta = KPI_OPTIONS.find((item) => item.key === newKpiMetric);
      const nextKpi: KpiWidgetConfig = {
        id: `kpi-${Date.now()}`,
        kind: "kpi",
        title: newTitle.trim() || kpiMeta?.label || "Показатель",
        kpiMetric: newKpiMetric,
        accent: newKpiAccent,
      };
      persistLayout([...widgets, nextKpi]);
      setNewTitle("");
      setIsAddOpen(false);
      return;
    }

    const datasetLabel = DATASET_OPTIONS.find((item) => item.key === newDataset)?.label ?? "График";
    const title = newTitle.trim() || `${datasetLabel} — ${METRIC_LABELS[newMetric]}`;
    const nextChart: ChartWidgetConfig = {
      id: `chart-${Date.now()}`,
      kind: "chart",
      title,
      dataset: newDataset,
      metric: newMetric,
      chartType: newChartType,
      wide: newWide,
    };
    persistLayout([...widgets, nextChart]);
    setNewTitle("");
    setIsAddOpen(false);
  }

  const allowedNewMetrics = DATASET_OPTIONS.find((item) => item.key === newDataset)?.metrics ?? ["bookings"];
  const kpiWidgets = widgets.filter((item): item is KpiWidgetConfig => item.kind === "kpi");
  const chartWidgets = widgets.filter((item): item is ChartWidgetConfig => item.kind === "chart");

  return (
    <section className={styles.page}>
      <header className={styles.header}>
        <div>
          <h2 className={styles.title}>Аналитика</h2>
          <p className={styles.subtitle}>Соберите свой дашборд из карточек и графиков и выгружайте отчёты в Excel</p>
        </div>

        <div className={styles.headerActions}>
          <button type="button" className={styles.secondaryBtn} onClick={() => openAddModal("kpi")}>
            <Plus size={16} aria-hidden /> Карточка
          </button>
          <button type="button" className={styles.secondaryBtn} onClick={() => openAddModal("chart")}>
            <Plus size={16} aria-hidden /> График / Пирог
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
          <div className={styles.filterField}>
            <span>С даты</span>
            <DatePicker ariaLabel="С даты" value={dateFrom} onChange={setDateFrom} />
          </div>
          <div className={styles.filterField}>
            <span>По дату</span>
            <DatePicker ariaLabel="По дату" value={dateTo} onChange={setDateTo} />
          </div>
          <div className={styles.filterField}>
            <span>Группировка</span>
            <SelectDropdown
              ariaLabel="Группировка"
              value={groupBy}
              onChange={(val) => setGroupBy(val as GroupBy)}
              options={[
                { value: "day", label: "По дням" },
                { value: "week", label: "По неделям" },
                { value: "month", label: "По месяцам" },
              ]}
            />
          </div>
          <div className={styles.filterField}>
            <span>Специалист</span>
            <SelectDropdown
              ariaLabel="Специалист"
              value={specialist}
              onChange={setSpecialist}
              options={[
                { value: "", label: "Все специалисты" },
                ...(data?.filters.specialists ?? []).map((item) => ({ value: item, label: item })),
              ]}
            />
          </div>
          <div className={styles.filterField}>
            <span>Услуга</span>
            <SelectDropdown
              ariaLabel="Услуга"
              value={service}
              onChange={setService}
              options={[
                { value: "", label: "Все услуги" },
                ...(data?.filters.services ?? []).map((item) => ({ value: item, label: item })),
              ]}
            />
          </div>
          <div className={styles.filterField}>
            <span>Статус</span>
            <SelectDropdown
              ariaLabel="Статус"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: "all", label: "Все статусы" },
                { value: "completed", label: "Завершённые" },
                { value: "booked", label: "Запланированные" },
                { value: "cancelled", label: "Отменённые" },
                { value: "no_show", label: "Неявки" },
              ]}
            />
          </div>
        </div>

        {widgets.length > 0 ? (
          <div className={styles.toolbarBottom}>
            <span className={styles.widgetCounter}>Виджетов на дашборде: {widgets.length}</span>
            <button type="button" className={styles.resetBtn} onClick={() => persistLayout([])}>
              <RotateCcw size={14} aria-hidden /> Очистить дашборд
            </button>
          </div>
        ) : null}
      </section>

      {error ? <p className={styles.errorBanner} role="alert">{error}</p> : null}

      {loading && !data ? (
        <div className={styles.loadingCard}>Загружаем данные...</div>
      ) : !widgets.length ? (
        <section className={styles.emptyDashboard}>
          <h3>Ваш дашборд пока пуст</h3>
          <p>
            По умолчанию здесь ничего нет — соберите аналитику под свои задачи: добавьте карточки
            общей выручки или записей и графики (столбчатый, линейный, круговой) в нужном срезе.
          </p>
          <div className={styles.emptyActions}>
            <button type="button" className={styles.primaryBtn} onClick={() => openAddModal("chart")}>
              <Plus size={16} aria-hidden /> Добавить график или пирог
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={() => openAddModal("kpi")}>
              <Plus size={16} aria-hidden /> Добавить карточку показателя
            </button>
          </div>
        </section>
      ) : (
        <>
          {kpiWidgets.length > 0 && data ? (
            <section className={styles.kpiCustomGrid} aria-label="Карточки показателей">
              {kpiWidgets.map((widget) => {
                const fullIndex = widgets.findIndex((item) => item.id === widget.id);
                const meta = KPI_OPTIONS.find((item) => item.key === widget.kpiMetric);
                return (
                  <article
                    key={widget.id}
                    className={`${styles.kpiCard} ${widget.accent ? styles.kpiHighlight : ""}`}
                  >
                    <div className={styles.kpiTop}>
                      <span>{widget.title}</span>
                      <button
                        type="button"
                        className={styles.kpiDeleteBtn}
                        title="Удалить карточку"
                        onClick={() => removeWidget(widget.id)}
                      >
                        <X size={14} aria-hidden />
                      </button>
                    </div>
                    <strong>{formatKpiValue(data.summary, widget.kpiMetric)}</strong>
                    <div className={styles.kpiFooter}>
                      <small>{meta?.hint}</small>
                      <div className={styles.kpiOrderBtns}>
                        <button
                          type="button"
                          className={styles.kpiDeleteBtn}
                          disabled={fullIndex <= 0}
                          onClick={() => moveWidget(fullIndex, -1)}
                          title="Раньше"
                        >
                          <ArrowLeft size={12} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className={styles.kpiDeleteBtn}
                          disabled={fullIndex >= widgets.length - 1}
                          onClick={() => moveWidget(fullIndex, 1)}
                          title="Позже"
                        >
                          <ArrowRight size={12} aria-hidden />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          ) : null}

          {chartWidgets.length > 0 ? (
            <section className={styles.chartsGrid} aria-label="Графики дашборда">
              {chartWidgets.map((widget) => {
                const fullIndex = widgets.findIndex((item) => item.id === widget.id);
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
                          <div className={styles.controlSelectWrap}>
                            <SelectDropdown
                              size="sm"
                              ariaLabel="Метрика графика"
                              value={widget.metric}
                              onChange={(val) => updateChartWidget(widget.id, { metric: val as MetricKey })}
                              options={allowedMetrics.map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
                            />
                          </div>
                        ) : null}

                        <div className={styles.controlSelectWrap}>
                          <SelectDropdown
                            size="sm"
                            ariaLabel="Тип графика"
                            value={widget.chartType}
                            onChange={(val) => updateChartWidget(widget.id, { chartType: val as ChartType })}
                            options={CHART_TYPE_OPTIONS.map((opt) => ({ value: opt.key, label: opt.label }))}
                          />
                        </div>

                        <button
                          type="button"
                          className={styles.iconBtn}
                          title={widget.wide ? "В половину ширины" : "На всю ширину"}
                          onClick={() => updateChartWidget(widget.id, { wide: !widget.wide })}
                        >
                          <SlidersHorizontal size={14} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          title="Переместить раньше"
                          disabled={fullIndex <= 0}
                          onClick={() => moveWidget(fullIndex, -1)}
                        >
                          <ArrowLeft size={14} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          title="Переместить позже"
                          disabled={fullIndex >= widgets.length - 1}
                          onClick={() => moveWidget(fullIndex, 1)}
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
            </section>
          ) : null}
        </>
      )}

      {isAddOpen ? (
        <div className={styles.modalOverlay} role="dialog" aria-modal="true" aria-label="Добавить виджет">
          <div className={styles.modal}>
            <header className={styles.modalHeader}>
              <h3>Новый виджет</h3>
              <button type="button" className={styles.iconBtn} onClick={() => setIsAddOpen(false)} aria-label="Закрыть">
                <X size={18} aria-hidden />
              </button>
            </header>

            <div className={styles.modalBody}>
              <div className={styles.kindSwitch} role="tablist" aria-label="Тип виджета">
                <button
                  type="button"
                  role="tab"
                  aria-selected={newKind === "chart"}
                  className={newKind === "chart" ? styles.kindTabActive : styles.kindTab}
                  onClick={() => setNewKind("chart")}
                >
                  График / Пирог
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={newKind === "kpi"}
                  className={newKind === "kpi" ? styles.kindTabActive : styles.kindTab}
                  onClick={() => setNewKind("kpi")}
                >
                  Карточка показателя
                </button>
              </div>

              <label>
                <span>Название (необязательно)</span>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={newKind === "kpi" ? "Например: Выручка за месяц" : "Например: Выручка по мастерам"}
                />
              </label>

              {newKind === "kpi" ? (
                <>
                  <div className={styles.modalField}>
                    <span>Показатель</span>
                    <SelectDropdown
                      ariaLabel="Показатель"
                      value={newKpiMetric}
                      onChange={(val) => setNewKpiMetric(val as KpiMetricKey)}
                      options={KPI_OPTIONS.map((opt) => ({ value: opt.key, label: opt.label }))}
                    />
                  </div>

                  <label className={styles.toggleKpi}>
                    <input type="checkbox" checked={newKpiAccent} onChange={(e) => setNewKpiAccent(e.target.checked)} />
                    <span>Выделить карточку цветом (акцентная)</span>
                  </label>
                </>
              ) : (
                <>
                  <div className={styles.modalField}>
                    <span>Срез данных</span>
                    <SelectDropdown
                      ariaLabel="Срез данных"
                      value={newDataset}
                      onChange={(val) => handleDatasetChange(val as DatasetKey)}
                      options={DATASET_OPTIONS.map((opt) => ({ value: opt.key, label: opt.label }))}
                    />
                  </div>

                  <div className={styles.modalField}>
                    <span>Показатель</span>
                    <SelectDropdown
                      ariaLabel="Показатель"
                      value={newMetric}
                      onChange={(val) => setNewMetric(val as MetricKey)}
                      options={allowedNewMetrics.map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
                    />
                  </div>

                  <div className={styles.modalField}>
                    <span>Тип визуализации</span>
                    <SelectDropdown
                      ariaLabel="Тип визуализации"
                      value={newChartType}
                      onChange={(val) => setNewChartType(val as ChartType)}
                      options={CHART_TYPE_OPTIONS.map((opt) => ({ value: opt.key, label: opt.label }))}
                    />
                  </div>

                  <label className={styles.toggleKpi}>
                    <input type="checkbox" checked={newWide} onChange={(e) => setNewWide(e.target.checked)} />
                    <span>На всю ширину экрана</span>
                  </label>
                </>
              )}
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
