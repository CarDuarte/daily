// Small, dependency-free charts. Marks follow one spec: thin bars (max 24px) with a 4px
// rounded data end, hairline grid, values in text colors, a hover/focus readout, and a
// table view for every chart.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, ChartColumn, Minus, Table2 } from 'lucide-react';
import { fillOf } from '../lib/colors';

export interface TableData {
  columns: string[];
  rows: (string | number)[][];
}

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function ChartCard({
  title,
  subtitle,
  table,
  children,
  className = '',
}: {
  title: string;
  subtitle?: string;
  table?: TableData;
  children: ReactNode;
  className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`card chart-card ${className}`}>
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p className="card-sub">{subtitle}</p>}
        </div>
        {table && (
          <button type="button" className="btn ghost sm" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
            {asTable ? <ChartColumn size={14} /> : <Table2 size={14} />}
            {asTable ? 'Chart' : 'Table'}
          </button>
        )}
      </header>
      {asTable && table ? <DataTable data={table} /> : children}
    </section>
  );
}

export function DataTable({ data }: { data: TableData }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {data.columns.map((c, i) => (
              <th key={i} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) =>
                j === 0 ? (
                  <th key={j} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={j}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Round axis ticks: steps of 1, 2, 2.5 or 5 times a power of ten. */
export function niceScale(maxValue: number, tickCount = 4): { max: number; ticks: number[] } {
  if (!(maxValue > 0)) return { max: 1, ticks: [0, 0.5, 1] };
  const rough = maxValue / tickCount;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power;
  const max = Math.ceil(maxValue / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { max, ticks };
}

function columnPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export interface ColumnDatum {
  key: string;
  label: string;
  detail: string;
  value: number;
}

/** One series of vertical columns, e.g. hours per day. */
export function ColumnChart({
  data,
  formatTick,
  formatValue,
  highlightKey,
  ariaLabel,
  height = 190,
}: {
  data: ColumnDatum[];
  formatTick: (value: number) => string;
  formatValue: (value: number) => string;
  highlightKey?: string;
  ariaLabel: string;
  height?: number;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const axisWidth = 40;
  const xBand = 24;
  const topPad = 20;
  const plotWidth = Math.max(0, width - axisWidth);
  const plotHeight = height - xBand - topPad;
  const { max, ticks } = niceScale(Math.max(0, ...data.map((d) => d.value)));
  const slot = data.length ? plotWidth / data.length : 0;
  const barWidth = Math.max(4, Math.min(24, slot * 0.6));
  const baseline = topPad + plotHeight;
  const y = (v: number) => baseline - (v / max) * plotHeight;
  const labelEvery = slot < 34 ? 2 : 1;
  const hovered = active === null ? null : data[active];

  return (
    <div className="column-chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={ariaLabel}>
          {ticks.map((t) => (
            <g key={t} aria-hidden="true">
              <line x1={axisWidth} x2={width} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis-line' : 'grid-line'} />
              <text x={axisWidth - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tick">
                {formatTick(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = axisWidth + slot * i + slot / 2;
            const h = (d.value / max) * plotHeight;
            const showLabel = (data.length - 1 - i) % labelEvery === 0;
            return (
              <g key={d.key}>
                {h > 0 && <path d={columnPath(cx - barWidth / 2, baseline - h, barWidth, h)} className={`column${d.key === highlightKey ? ' now' : ''}${active === i ? ' active' : ''}`} />}
                {d.key === highlightKey && d.value > 0 && active !== i && (
                  <text x={cx} y={baseline - h - 6} textAnchor="middle" className="direct-label" aria-hidden="true">
                    {formatValue(d.value)}
                  </text>
                )}
                {showLabel && (
                  <text x={cx} y={height - 6} textAnchor="middle" className={`tick${d.key === highlightKey ? ' strong' : ''}`} aria-hidden="true">
                    {d.label}
                  </text>
                )}
                <rect
                  x={axisWidth + slot * i}
                  y={topPad - 10}
                  width={slot}
                  height={plotHeight + 10}
                  className="hit"
                  tabIndex={0}
                  role="img"
                  aria-label={`${d.detail}: ${formatValue(d.value)}`}
                  onPointerEnter={() => setActive(i)}
                  onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                />
              </g>
            );
          })}
        </svg>
      )}
      {hovered && active !== null && (
        <div className="chart-tip" style={{ left: axisWidth + slot * active + slot / 2, top: y(hovered.value) - 10 }} aria-hidden="true">
          <strong>{formatValue(hovered.value)}</strong>
          <span>{hovered.detail}</span>
        </div>
      )}
    </div>
  );
}

export interface BarItem {
  key: string;
  label: ReactNode;
  text: string;
  value: number;
}

/** Horizontal bars for one measure across categories, each value labeled at the bar's tip. */
export function BarList({ items, format }: { items: BarItem[]; format: (value: number) => string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="bar-list">
      {items.map((item) => (
        <li key={item.key} className="bar-row" aria-label={`${item.text}: ${format(item.value)}`}>
          <span className="bar-label">{item.label}</span>
          <span className="bar-track" aria-hidden="true">
            <span className="bar-fill" style={{ width: `${(item.value / max) * 100}%` }} />
          </span>
          <span className="bar-value num">{format(item.value)}</span>
        </li>
      ))}
    </ul>
  );
}

export interface Segment {
  key: string;
  label: string;
  value: number;
  color: string;
}

/** Part-to-whole bar with a legend; segments show their share on hover or focus. */
export function StackedBar({ segments, unit = '' }: { segments: Segment[]; unit?: string }) {
  const [active, setActive] = useState<{ key: string; x: number } | null>(null);
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const shown = segments.filter((s) => s.value > 0);
  const share = (v: number) => (total ? Math.round((v / total) * 100) : 0);
  const current = active ? shown.find((s) => s.key === active.key) : null;
  return (
    <div className="stacked">
      <div className="stacked-bar">
        {shown.map((s) => (
          <span
            key={s.key}
            className={`seg${active?.key === s.key ? ' active' : ''}`}
            style={{ flexGrow: s.value, background: fillOf(s.color) }}
            tabIndex={0}
            role="img"
            aria-label={`${s.label}: ${s.value}${unit} (${share(s.value)}%)`}
            onPointerEnter={(e) => setActive({ key: s.key, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2 })}
            onPointerLeave={() => setActive(null)}
            onFocus={(e) => setActive({ key: s.key, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2 })}
            onBlur={() => setActive(null)}
          />
        ))}
        {!shown.length && <span className="seg empty" />}
        {current && active && (
          <div className="chart-tip" style={{ left: active.x, top: -8 }} aria-hidden="true">
            <strong>
              {current.value}
              {unit} · {share(current.value)}%
            </strong>
            <span>{current.label}</span>
          </div>
        )}
      </div>
      <ul className="legend">
        {segments.map((s) => (
          <li key={s.key}>
            <span className="legend-key" style={{ background: fillOf(s.color) }} aria-hidden="true" />
            <span>{s.label}</span>
            <span className="num">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface Delta {
  text: string;
  trend: 'up' | 'down' | 'flat';
  good: boolean | null;
}

export function deltaOf(current: number, previous: number, unit: (n: number) => string, period: string, upIsGood = true): Delta {
  const diff = current - previous;
  if (diff === 0) return { text: `Same as ${period}`, trend: 'flat', good: null };
  return {
    text: `${diff > 0 ? '+' : '−'}${unit(Math.abs(diff))} vs ${period}`,
    trend: diff > 0 ? 'up' : 'down',
    good: diff > 0 === upIsGood,
  };
}

export function StatTile({ label, value, delta, note }: { label: string; value: string; delta?: Delta; note?: ReactNode }) {
  const tone = !delta || delta.good === null ? 'neutral' : delta.good ? 'good' : 'bad';
  const Arrow = delta?.trend === 'up' ? ArrowUpRight : delta?.trend === 'down' ? ArrowDownRight : Minus;
  return (
    <div className="stat-tile">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {delta && (
        <span className={`stat-delta ${tone}`}>
          <Arrow size={14} aria-hidden="true" />
          {delta.text}
        </span>
      )}
      {note && <span className="stat-note">{note}</span>}
    </div>
  );
}
