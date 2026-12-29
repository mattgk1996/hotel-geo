import { formatINR } from "@/lib/money";

const inrShort = (n: number) =>
  n >= 1e7 ? `₹${(n / 1e7).toFixed(1)}Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(1)}L` : n >= 1e3 ? `₹${(n / 1e3).toFixed(1)}k` : `₹${Math.round(n)}`;

const shortDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Horizontal bars for one series with each row's share (single hue; the title names the measure, so no legend). */
export function BarList({ items, empty = "No data in this range.", max = 8 }: { items: { label: string; value: number }[]; empty?: string; max?: number }) {
  if (!items.length) return <p className="text-sm text-zinc-500">{empty}</p>;
  const shown = items.length > max ? [...items.slice(0, max - 1), { label: `${items.length - max + 1} others`, value: items.slice(max - 1).reduce((a, b) => a + b.value, 0) }] : items;
  const top = Math.max(...shown.map((i) => i.value), 1);
  const total = items.reduce((a, b) => a + b.value, 0) || 1;
  return (
    <ul className="flex flex-col gap-2.5">
      {shown.map((i) => {
        const pct = Math.round((i.value / total) * 100);
        return (
          <li key={i.label} title={`${i.label}: ${formatINR(i.value)} (${pct}%)`} className="text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-zinc-700 dark:text-zinc-300">{i.label}</span>
              <span className="shrink-0 tabular-nums">
                {formatINR(i.value)} <span className="inline-block w-9 text-right text-xs text-zinc-500">{pct}%</span>
              </span>
            </div>
            <div className="mt-1 h-2 rounded bg-zinc-100 dark:bg-zinc-800/60">
              <div className="h-2 rounded" style={{ width: `${Math.max(1, (i.value / top) * 100)}%`, background: "var(--series-spend)" }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export type Series = { name: string; color: string; values: number[] };

/** Daily totals as lines on one rupee axis: legend, hover crosshair with a per-day tooltip, and a table view. */
export function TrendChart({ days, series, label }: { days: string[]; series: Series[]; label: string }) {
  const W = 640, H = 220, L = 48, R = 12, T = 10, B = 24;
  const top = niceMax(Math.max(...series.flatMap((s) => s.values), 1));
  const step = (W - L - R) / Math.max(days.length - 1, 1);
  const x = (i: number) => L + i * step;
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const path = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const ticks = [0, top / 4, top / 2, (3 * top) / 4, top];
  const labelIdx = [...new Set([0, Math.round((days.length - 1) / 3), Math.round((2 * (days.length - 1)) / 3), days.length - 1])];

  return (
    <div>
      {series.length > 1 && (
        <div className="mb-2 flex gap-4 text-xs text-zinc-600 dark:text-zinc-400">
          {series.map((s) => (
            <span key={s.name} className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded" style={{ background: s.color }} /> {s.name} · {formatINR(s.values.reduce((a, b) => a + b, 0))}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--chart-grid)" strokeWidth={1} />
            <text x={L - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--chart-ink)">{inrShort(t)}</text>
          </g>
        ))}
        {labelIdx.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"} fontSize={10} fill="var(--chart-ink)">
            {shortDay(days[i])}
          </text>
        ))}
        {series.map((s) => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {days.map((d, i) => (
          <g key={d} className="group">
            <line x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke="var(--chart-ink)" strokeWidth={1} strokeDasharray="2 3" className="opacity-0 group-hover:opacity-100" />
            {series.map((s) => (
              <circle key={s.name} cx={x(i)} cy={y(s.values[i])} r={4} fill={s.color} stroke="var(--background)" strokeWidth={2} className="opacity-0 group-hover:opacity-100" />
            ))}
            <rect x={x(i) - step / 2} y={T} width={step} height={H - T - B} fill="transparent">
              <title>{[shortDay(d), ...series.map((s) => `${s.name} ${formatINR(s.values[i])}`)].join("\n")}</title>
            </rect>
          </g>
        ))}
      </svg>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-zinc-500">Show as table</summary>
        <table className="mt-2 w-full tabular-nums">
          <thead className="text-left text-zinc-500">
            <tr><th className="font-normal">Date</th>{series.map((s) => <th key={s.name} className="text-right font-normal">{s.name}</th>)}</tr>
          </thead>
          <tbody>
            {days.map((d, i) => (
              <tr key={d} className="border-t border-zinc-200 dark:border-zinc-800">
                <td>{shortDay(d)}</td>{series.map((s) => <td key={s.name} className="text-right">{formatINR(s.values[i])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** Rounds an axis maximum up (1, 2, 4, 6, 8 or 10 × a power of ten) so the quarter gridlines land on round rupees. */
function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 4, 6, 8, 10].find((m) => m * p >= v) ?? 10) * p;
}
