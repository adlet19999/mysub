"use client";

import { useState } from "react";
import styles from "./page.module.css";

export type ChartType = "bar" | "line" | "area" | "pie" | "horizontal";

export type ChartPoint = {
  label: string;
  value: number;
  sublabel?: string;
};

const PALETTE = [
  "#165b46",
  "#c9ae72",
  "#2563eb",
  "#0d9488",
  "#d97706",
  "#7c3aed",
  "#e11d48",
  "#475569",
];

function formatValue(value: number, isCurrency: boolean): string {
  const rounded = Math.round(value);
  return isCurrency ? `${rounded.toLocaleString("ru-RU")} ₸` : rounded.toLocaleString("ru-RU");
}

function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(".0", "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(".0", "")}K`;
  return String(Math.round(value));
}

export function AnalyticsChart({
  type,
  data,
  isCurrency,
  chartId,
}: {
  type: ChartType;
  data: ChartPoint[];
  isCurrency: boolean;
  chartId: string;
}) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (!data.length || data.every((item) => item.value === 0)) {
    return <div className={styles.emptyChart}>Нет данных за выбранный период</div>;
  }

  if (type === "horizontal") {
    const visible = data.slice(0, 10);
    const maxVal = Math.max(...visible.map((item) => item.value), 1);
    const total = visible.reduce((acc, item) => acc + item.value, 0) || 1;
    return (
      <div className={styles.horizontalList}>
        {visible.map((item, idx) => {
          const widthPercent = Math.max((item.value / maxVal) * 100, item.value > 0 ? 4 : 0);
          const share = Math.round((item.value / total) * 100);
          return (
            <div key={`${item.label}-${idx}`} className={styles.horizontalRow}>
              <div className={styles.horizontalMeta}>
                <span className={styles.horizontalLabel} title={item.label}>{item.label}</span>
                <span className={styles.horizontalValue}>
                  <strong>{formatValue(item.value, isCurrency)}</strong>
                  <small>{share}%</small>
                </span>
              </div>
              <div className={styles.horizontalTrack}>
                <div
                  className={styles.horizontalFill}
                  style={{ width: `${widthPercent}%`, background: PALETTE[idx % PALETTE.length] }}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (type === "pie") {
    const nonZero = data.filter((item) => item.value > 0).slice(0, 8);
    const total = nonZero.reduce((acc, item) => acc + item.value, 0) || 1;
    const radius = 64;
    const circumference = 2 * Math.PI * radius;
    let accumulated = 0;

    return (
      <div className={styles.pieWrap}>
        <div className={styles.pieSvgBox}>
          <svg viewBox="0 0 180 180" className={styles.pieSvg} role="img" aria-label="Круговая диаграмма">
            <circle cx="90" cy="90" r={radius} fill="none" stroke="#eef2f0" strokeWidth="26" />
            {nonZero.map((item, idx) => {
              const fraction = item.value / total;
              const dash = fraction * circumference;
              const offset = -accumulated * circumference;
              accumulated += fraction;
              const isActive = hoveredIndex === idx;
              return (
                <circle
                  key={`${item.label}-${idx}`}
                  cx="90"
                  cy="90"
                  r={radius}
                  fill="none"
                  stroke={PALETTE[idx % PALETTE.length]}
                  strokeWidth={isActive ? 30 : 26}
                  strokeDasharray={`${dash} ${circumference}`}
                  strokeDashoffset={offset}
                  transform="rotate(-90 90 90)"
                  className={styles.pieSlice}
                  onMouseEnter={() => setHoveredIndex(idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                />
              );
            })}
          </svg>
          <div className={styles.pieCenter}>
            <strong>
              {hoveredIndex !== null && nonZero[hoveredIndex]
                ? formatCompact(nonZero[hoveredIndex].value)
                : formatCompact(total)}
            </strong>
            <span>
              {hoveredIndex !== null && nonZero[hoveredIndex]
                ? `${Math.round((nonZero[hoveredIndex].value / total) * 100)}%`
                : isCurrency ? "₸ всего" : "всего"}
            </span>
          </div>
        </div>

        <ul className={styles.pieLegend}>
          {nonZero.map((item, idx) => {
            const share = Math.round((item.value / total) * 100);
            return (
              <li
                key={`${item.label}-${idx}`}
                className={hoveredIndex === idx ? styles.pieLegendActive : ""}
                onMouseEnter={() => setHoveredIndex(idx)}
                onMouseLeave={() => setHoveredIndex(null)}
              >
                <span className={styles.legendDot} style={{ background: PALETTE[idx % PALETTE.length] }} />
                <span className={styles.legendName} title={item.label}>{item.label}</span>
                <span className={styles.legendVal}>{formatValue(item.value, isCurrency)}</span>
                <small className={styles.legendPct}>{share}%</small>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  // Cartesian charts: bar, line, area
  const width = 640;
  const height = 250;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const maxVal = Math.max(...data.map((item) => item.value), 1);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const stepX = data.length > 1 ? plotW / (data.length - 1) : plotW / 2;
  const labelStride = Math.max(1, Math.ceil(data.length / 8));

  const points = data.map((item, idx) => {
    const x =
      type === "bar"
        ? padLeft + (plotW / data.length) * (idx + 0.5)
        : data.length === 1
          ? padLeft + plotW / 2
          : padLeft + idx * stepX;
    const y = padTop + plotH - (item.value / maxVal) * plotH;
    return { x, y, ...item };
  });

  const linePath = points.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";
  const barWidth = Math.max(8, Math.min(36, (plotW / Math.max(data.length, 1)) * 0.62));
  const gradientId = `area-grad-${chartId}`;
  const activePoint = hoveredIndex !== null ? points[hoveredIndex] : null;

  return (
    <div className={styles.cartesianWrap}>
      {activePoint ? (
        <div className={styles.chartTooltip}>
          <span>{activePoint.label}</span>
          <strong>{formatValue(activePoint.value, isCurrency)}</strong>
        </div>
      ) : null}

      <svg viewBox={`0 0 ${width} ${height}`} className={styles.cartesianSvg} role="img" aria-label="График">
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#165b46" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#165b46" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {ticks.map((ratio) => {
          const y = padTop + plotH - ratio * plotH;
          return (
            <g key={ratio}>
              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="#edf1ef" strokeWidth="1" />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" className={styles.axisText}>
                {formatCompact(maxVal * ratio)}
              </text>
            </g>
          );
        })}

        {type === "area" && areaPath ? <path d={areaPath} fill={`url(#${gradientId})`} /> : null}

        {(type === "line" || type === "area") && linePath ? (
          <path d={linePath} fill="none" stroke="#165b46" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" />
        ) : null}

        {type === "bar"
          ? points.map((p, idx) => {
              const barH = Math.max(2, padTop + plotH - p.y);
              const isActive = hoveredIndex === idx;
              return (
                <rect
                  key={`${p.label}-${idx}`}
                  x={p.x - barWidth / 2}
                  y={p.y}
                  width={barWidth}
                  height={barH}
                  rx="5"
                  fill={isActive ? "#c9ae72" : "#165b46"}
                  className={styles.barRect}
                  onMouseEnter={() => setHoveredIndex(idx)}
                  onMouseLeave={() => setHoveredIndex(null)}
                />
              );
            })
          : points.map((p, idx) => {
              const isActive = hoveredIndex === idx;
              return (
                <g key={`${p.label}-${idx}`}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isActive ? 6 : data.length <= 20 ? 4 : 2.5}
                    fill={isActive ? "#c9ae72" : "#165b46"}
                    stroke="#fff"
                    strokeWidth="2"
                  />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r="14"
                    fill="transparent"
                    style={{ cursor: "pointer" }}
                    onMouseEnter={() => setHoveredIndex(idx)}
                    onMouseLeave={() => setHoveredIndex(null)}
                  />
                </g>
              );
            })}

        {points.map((p, idx) => {
          if (idx % labelStride !== 0 && idx !== points.length - 1) return null;
          return (
            <text key={`lbl-${p.label}-${idx}`} x={p.x} y={height - 10} textAnchor="middle" className={styles.axisText}>
              {p.label.length > 10 ? `${p.label.slice(0, 9)}…` : p.label}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
