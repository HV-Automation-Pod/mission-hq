"use client";

/**
 * The pieces the admin pages share: a page heading, the filter bar, a metric
 * card, the empty and error states, and `useScope`, which turns the route's
 * filters and period into the rows and totals every page draws.
 */

import { useMemo } from "react";
import { AlertCircle, Inbox, RefreshCw } from "lucide-react";
import { C, Button, CountUp, LinkButton, Select, Tooltip, focusRing } from "@/components/ui";
import { useAdmin } from "./context";
import { PeriodPicker } from "./PeriodPicker";
import { HistoryNote } from "./HistoryNote";
import {
  ALL, aggregate, departmentsOf, earliestOf, inScope, periodsFor, resolvePeriod, rowFor, siteOf, type Aggregate, type Period, type PersonRow,
} from "@/lib/domain/analytics";

export function PageHeading({ title, sub, aside }: { title: string; sub?: React.ReactNode; aside?: React.ReactNode }) {
  const { route } = useAdmin();
  return (
    <div className="mb-7 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 flex-1 basis-[320px]">
        <h1 className="text-[32px] font-semibold leading-tight tracking-tight">{title}</h1>
        {sub && <p className="text-[14px] mt-3 max-w-[640px]" style={{ color: C.text2 }}>{sub}</p>}
      </div>
      {/* On the title's own row, at the right: how far back the data reaches, on every page that has figures. */}
      <div className="ml-auto flex flex-col items-end gap-3">
        {route.page !== "administration" && <HistoryNote />}
        {aside}
      </div>
    </div>
  );
}

/** The scope of the page: who it is about, over which period. */
/**
 * `allByDefault`: with no period chosen, show everything loaded instead of the
 * newest month. For the screens that chase unanswered days, where an older gap
 * that quietly disappears on the 1st of the month is a worse failure than a
 * longer list. Choosing a period narrows them like any other screen.
 */
export function useScope(day?: string, opts?: { allByDefault?: boolean }) {
  const { employees, dates, today, people, filters, route, history } = useAdmin();
  const periods = useMemo(() => periodsFor(dates, today, history.full), [dates, today, history.full]);
  const earliest = earliestOf(dates);
  const chosen = resolvePeriod(periods, route.period, today, earliest);
  // "All by default" means the quarter, not everything: that never changes by itself when earlier months load.
  const period: Period = chosen ?? (opts?.allByDefault ? (periods.find((p) => p.key === "last90") ?? periods[periods.length - 1]) : periods[0]);
  const chosenDay = day ?? today;

  const everyone = useMemo(
    // Unanswered days: every loaded one until the admin picks a period, which then narrows them. An old gap must not
    // vanish just because the page opens on this month; the "All loaded" tag says which one a count is.
    () => employees.map((e) => rowFor(e, people.get(e.email), dates, period, chosenDay, today, chosen)),
    // `chosen` is a fresh object each render; its ends are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [employees, people, dates, period, chosenDay, today, chosen?.from, chosen?.to],
  );
  const rows = useMemo(
    () => everyone.filter((r) => inScope(r.employee, r.person, filters)),
    [everyone, filters],
  );
  const agg: Aggregate = useMemo(() => aggregate(rows), [rows]);
  const depts = useMemo(() => departmentsOf(everyone), [everyone]);
  const sites = useMemo(
    () => Array.from(new Set(employees.map((e) => siteOf(people.get(e.email))))).sort(),
    [employees, people],
  );
  return { periods, period, everyone, rows, agg, depts, sites, today, day: chosenDay, earliest };
}

export type Scope = ReturnType<typeof useScope>;

/** Period, department and site, with a way back to "everything". */
export function FilterBar({ scope, showPeriod = true, leading, compact = false, periodOnly = false }: { scope: Scope; showPeriod?: boolean; leading?: React.ReactNode; compact?: boolean; /** Just the period, for a page about one person, where a department or location means nothing. */ periodOnly?: boolean }) {
  const { route, setFilter, history } = useAdmin();
  const dirty = (!periodOnly && (route.dept !== ALL || route.site !== ALL)) || (showPeriod && route.period !== "") || (!periodOnly && !!route.day);
  return (
    // `compact` is for a dialog: three equal-ish columns on one row instead of fixed widths that wrap unevenly.
    <div className={compact ? "grid grid-cols-1 sm:grid-cols-[1.05fr_1.3fr_1fr] items-end gap-3 mb-5" : "flex flex-wrap items-end gap-4 mb-6"}>
      {leading}
      {showPeriod && (
        // Only a quarter is loaded to start with, because the first screen should be quick.
        // Asking for more is one click, and then the calendar and every earlier month open up.
        <PeriodPicker className={compact ? "min-w-0" : "w-[290px]"} period={scope.period} periods={scope.periods} min={scope.earliest ?? scope.today} today={scope.today}
          onChange={(key) => setFilter({ period: key })}
          canLoadEarlier={!history.full} loadingEarlier={history.loading} onLoadEarlier={() => void history.load()} onLoadAll={async () => {
            // Asking for everything also means looking at everything: apply the "All time" period once it is in.
            const ok = await history.load(true);
            if (ok) setFilter({ period: "all" });
            return ok;
          }} />
      )}
      {!periodOnly && <Select label="Department" hideLabel className={compact ? "min-w-0" : "w-[220px]"} value={route.dept} onChange={(v) => setFilter({ dept: v })}
        options={[{ value: ALL, label: "All departments" }, ...scope.depts.map((d) => ({ value: d, label: d }))]} />}
      {!periodOnly && <Select label="Location" hideLabel className={compact ? "min-w-0" : "w-[190px]"} value={route.site} onChange={(v) => setFilter({ site: v })}
        options={[{ value: ALL, label: "All locations" }, ...scope.sites.map((s) => ({ value: s, label: s }))]} />}
      {dirty && (
        <div className={compact ? "sm:col-span-3 flex justify-end -mt-1" : "h-11 flex items-center ml-auto"}>
          <LinkButton onClick={() => setFilter({ dept: ALL, site: ALL, period: "", day: null })}>Reset filters</LinkButton>
        </div>
      )}
    </div>
  );
}

/** A headline number. A button when it leads somewhere. */
export function Kpi({ label, value, sub, numeric, format, onClick, tone, valueNode, badge }: {
  label: string; value?: string | number; sub?: string; numeric?: number; format?: (n: number) => string; onClick?: () => void;
  tone?: "warn"; valueNode?: React.ReactNode;
  /** A small tag in the card's corner, such as what a count covers. */
  badge?: React.ReactNode;
}) {
  const inner = (
    <>
      <div className="flex items-start justify-between gap-2 text-[13px]" style={{ color: C.text2 }}><span>{label}</span>{badge}</div>
      <div className="text-[44px] leading-none font-semibold tracking-tight mt-4" style={{ color: tone === "warn" ? C.warn : C.text }}>
        {valueNode ?? (numeric !== undefined ? <CountUp value={numeric} format={format} /> : value)}
      </div>
      {sub && <div className="text-[12px] mt-3.5" style={{ color: C.muted }}>{sub}</div>}
    </>
  );
  const box = "rounded-2xl p-5 text-left w-full h-full";
  const style = { background: C.surface, border: `1px solid ${C.border}` };
  return onClick ? (
    <button onClick={onClick} className={`lift-card ${box} ${focusRing}`} style={style}>
      {inner}
    </button>
  ) : <div className={box} style={{ ...style, boxShadow: "var(--shadow-xs), var(--shadow-sm)" }}>{inner}</div>;
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="rounded-2xl py-14 px-6 text-center" style={{ background: C.surface, border: `1px dashed ${C.border}` }}>
      <span className="mx-auto w-11 h-11 rounded-full flex items-center justify-center" style={{ background: C.inset, color: C.muted }}><Inbox size={20} /></span>
      <div className="text-[16px] font-semibold mt-4">{title}</div>
      {body && <p className="text-[13px] mt-1.5 max-w-[420px] mx-auto" style={{ color: C.text2 }}>{body}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

/** Unavailable is not empty, and never zero. */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-2xl py-12 px-6 text-center" style={{ background: C.warnSoft, border: "1px solid #EBD9A8" }}>
      <span className="mx-auto w-11 h-11 rounded-full flex items-center justify-center" style={{ background: "#FCEBC8", color: C.warn }}><AlertCircle size={20} /></span>
      <div className="text-[16px] font-semibold mt-4">This could not be loaded</div>
      <p className="text-[13px] mt-1.5 max-w-[460px] mx-auto" style={{ color: C.text2 }}>{message}</p>
      {onRetry && <div className="mt-5 flex justify-center"><Button variant="outline" onClick={onRetry}><RefreshCw size={15} /> Try again</Button></div>}
    </div>
  );
}

/** A segmented row of chips; the active one is filled. */
export function ChipTabs<T extends string>({ value, onChange, items, label }: {
  value: T; onChange: (v: T) => void; items: { id: T; label: string; count?: number; /** A small icon after the label, with what it means on hover. */ tag?: { icon: React.ReactNode; hint: string } }[]; label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-2">
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button key={it.id} role="tab" aria-selected={on} onClick={() => onChange(it.id)}
            className={`h-9 px-4 rounded-full text-[12px] font-medium transition-colors ${focusRing}`}
            style={on ? { background: C.selected, color: C.primary } : { background: C.inset, color: C.text2 }}>
            {it.label}{it.count !== undefined && <span className="ml-1.5 font-semibold">{it.count}</span>}
            {it.tag && <Tooltip label={it.tag.hint} side="bottom" width={230}><span className="ml-1.5 inline-flex align-middle opacity-70">{it.tag.icon}</span></Tooltip>}
          </button>
        );
      })}
    </div>
  );
}

export type { PersonRow };

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(from: Date | string | null | undefined, now = Date.now()): string {
  if (!from) return "";
  const minutes = Math.max(0, Math.round((now - new Date(from).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
