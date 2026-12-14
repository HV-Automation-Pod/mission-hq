"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { addDays, addMonths, endOfMonth, format, isSameDay, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { CalendarDays, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { Button, C, Popover, focusRing } from "@/components/ui";
import { customPeriodKey, rangeLabel, type Period } from "@/lib/domain/analytics";

/**
 * The period filter: ready-made ranges on the left, a calendar on the right.
 *
 * The months and "whole period" cover the usual questions; the calendar answers
 * the rest ("15 September to 5 October"), across any months the data reaches.
 * Press on a start day and drag to the end day, or click a start day and then an
 * end day. Either way that only SELECTS the range; nothing changes on the page
 * until Apply, and Cancel (or clicking away) leaves the filter as it was. The
 * ready-made ranges on the left select in the same way. Choosing the same day
 * twice is a single day. An end before the start is swapped.
 *
 * KEYBOARD (calendar): arrows move a day or a week, PageUp/PageDown a month,
 * Home/End the ends of the week, Enter or Space chooses, Escape closes.
 */
const WEEK = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const iso = (d: Date) => format(d, "yyyy-MM-dd");

export function PeriodPicker({ period, periods, min, today, onChange, canLoadEarlier, loadingEarlier, onLoadEarlier, onLoadAll, className = "" }: {
  period: Period;
  /** The ready-made ones, newest month first, "all" last. */
  periods: Period[];
  /** The first day the loaded data reaches. */
  min: string;
  today: string;
  onChange: (key: string) => void;
  canLoadEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** Everything in one go, for when three months at a time would be a chore. */
  onLoadAll: () => Promise<boolean>;
  className?: string;
}) {
  const fid = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => startOfMonth(parseISO(period.to)));
  const [focus, setFocus] = useState<Date>(() => parseISO(period.to));
  // The first day of a range being drawn, until its end day is chosen.
  const [start, setStart] = useState<string | null>(null);
  // The chosen range, waiting for Apply.
  const [draft, setDraft] = useState<{ key: string; from: string; to: string } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  // A press that began a range, so the click that follows it is not taken as the end day.
  const pressed = useRef<string | null>(null);

  const todayDate = parseISO(today);
  const lo = min > today ? today : min;

  const quick = useMemo(() => {
    const last = (n: number, label: string) => {
      const from = iso(addDays(parseISO(today), -(n - 1)));
      const f = from < lo ? lo : from;
      return { key: customPeriodKey(f, today), label, from: f, to: today };
    };
    const out: { key: string; label: string; from: string; to: string }[] = [last(7, "Last 7 days"), last(30, "Last 30 days")];
    for (const p of periods) out.push({ key: p.key, label: p.key === "all" || p.key === "last90" ? p.label.split(" \u00b7 ")[0] : format(parseISO(p.from), "MMMM yyyy"), from: p.from, to: p.to });
    return out;
  }, [periods, today, lo]);

  const close = useCallback(() => { setAnchor(null); setOpen(false); setStart(null); setDraft(null); setHover(null); pressed.current = null; }, []);
  const openPicker = () => {
    const to = parseISO(period.to);
    setMonth(startOfMonth(to)); setFocus(to); setStart(null); setDraft(null); setHover(null); setOpen(true);
  };
  const apply = () => { if (!draft) return; onChange(draft.key); close(); trigger.current?.focus(); };
  const cancel = () => { close(); trigger.current?.focus(); };
  // A range is chosen: it waits for Apply.
  const complete = (a: string, b: string) => {
    const key = customPeriodKey(a, b);
    setDraft({ key, from: a < b ? a : b, to: a < b ? b : a });
    setStart(null); setHover(null);
  };
  // A ready-made range: shown on the calendar, applied with the button.
  // With Shift held, the range runs from the last one chosen in the list to this one, so two months take
  // everything between them. Shift-clicking again re-measures from the same first choice.
  const [anchor, setAnchor] = useState<{ from: string; to: string } | null>(null);
  const choosePreset = (p: { key: string; from: string; to: string }, shift = false) => {
    const base = shift ? (anchor ?? draft ?? { from: period.from, to: period.to }) : null;
    if (base) {
      const a = base.from < p.from ? base.from : p.from;
      const b = base.to > p.to ? base.to : p.to;
      setDraft({ key: customPeriodKey(a, b), from: a, to: b });
      setStart(null); setHover(null);
      const to = parseISO(b); setMonth(startOfMonth(to)); setFocus(to);
      return;
    }
    setAnchor({ from: p.from, to: p.to });
    setDraft(p); setStart(null); setHover(null);
    const to = parseISO(p.to); setMonth(startOfMonth(to)); setFocus(to);
  };

  const blocked = useCallback((d: Date) => { const s = iso(d); return s < lo || s > today; }, [lo, today]);
  const choose = (d: Date) => {
    if (blocked(d)) return;
    const s = iso(d);
    // The click that ends a press which already began the range is not an end day.
    if (pressed.current !== null) { const same = pressed.current === s; pressed.current = null; if (same) return; }
    if (start === null) { setStart(s); setHover(s); return; }
    complete(start, s);
  };
  // Press to begin, release on another day to finish. A press on the same day
  // falls through to the click, so click-then-click still works.
  const press = (e: React.MouseEvent, d: Date) => {
    if (e.button !== 0 || start !== null || blocked(d)) return;
    const s = iso(d);
    pressed.current = s; setStart(s); setHover(s);
  };
  const release = (d: Date) => {
    const began = pressed.current;
    if (began === null || blocked(d)) return;
    const s = iso(d);
    if (s !== began) { pressed.current = null; complete(began, s); }
  };

  // What the calendar paints: the range being drawn, or the one in force.
  const [from, to] = start !== null
    ? (() => { const e = hover ?? start; return start <= e ? [start, e] : [e, start]; })()
    : draft ? [draft.from, draft.to] : [period.from, period.to];

  const days = useMemo(() => {
    const first = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
    const out: Date[] = [];
    for (let d = first; d <= endOfMonth(month) || out.length % 7 !== 0; d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  useEffect(() => { if (open) grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus(); }, [open, focus]);

  const move = (d: Date) => {
    const t = d < parseISO(lo) ? parseISO(lo) : d > todayDate ? todayDate : d;
    setFocus(t);
    if (start !== null) setHover(iso(t));
    if (t.getMonth() !== month.getMonth() || t.getFullYear() !== month.getFullYear()) setMonth(startOfMonth(t));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === "Escape") { e.preventDefault(); e.stopPropagation(); close(); trigger.current?.focus(); return; }
    // Keys that belong to the lists and buttons beside the grid are left alone.
    if (!(e.target as HTMLElement).closest('[role="grid"]')) return;
    if (k === "ArrowLeft") { e.preventDefault(); move(addDays(focus, -1)); }
    else if (k === "ArrowRight") { e.preventDefault(); move(addDays(focus, 1)); }
    else if (k === "ArrowUp") { e.preventDefault(); move(addDays(focus, -7)); }
    else if (k === "ArrowDown") { e.preventDefault(); move(addDays(focus, 7)); }
    else if (k === "PageUp") { e.preventDefault(); move(addMonths(focus, -1)); }
    else if (k === "PageDown") { e.preventDefault(); move(addMonths(focus, 1)); }
    else if (k === "Home") { e.preventDefault(); move(startOfWeek(focus, { weekStartsOn: 1 })); }
    else if (k === "End") { e.preventDefault(); move(addDays(startOfWeek(focus, { weekStartsOn: 1 }), 6)); }
  };

  // Going back past the first loaded day loads three more months instead of stopping there.
  const atEdge = endOfMonth(addMonths(month, -1)) < parseISO(lo);
  const canPrev = !atEdge || (canLoadEarlier && !loadingEarlier);
  const wantBack = useRef(false);
  // Which of the two load buttons was pressed, so only that one says it is loading.
  const [loadingWhich, setLoadingWhich] = useState<"more" | "all" | null>(null);
  const back = () => { if (!atEdge) { setMonth(addMonths(month, -1)); return; } wantBack.current = true; onLoadEarlier(); };
  // Once they have arrived, carry on to the month that was asked for.
  useEffect(() => {
    if (loadingEarlier || !wantBack.current) return;
    wantBack.current = false;
    setMonth((m) => (endOfMonth(addMonths(m, -1)) >= parseISO(lo) ? addMonths(m, -1) : m));
  }, [loadingEarlier, lo]);
  const canNext = addMonths(month, 1) <= todayDate;
  const width = typeof window === "undefined" ? 600 : Math.min(600, window.innerWidth - 16);

  const status = start !== null
    ? hover && hover !== start
      ? `${format(parseISO(from), "d MMM")} \u2192 ${format(parseISO(to), "d MMM yyyy")}. Choose the end day.`
      : `Starting ${format(parseISO(start), "d MMM yyyy")}. Choose the end day.`
    : draft
      ? `Selected: ${rangeLabel(draft.from, draft.to)}. Press Apply to filter.`
      : "Drag across days, or click a start day and then an end day. In the list, Shift-click a second month to take everything between.";

  return (
    <div className={className}>
      <label htmlFor={fid} className="sr-only">Period</label>
      <button ref={trigger} id={fid} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : openPicker())}
        className={`w-full h-11 pl-4 pr-3 flex items-center justify-between gap-3 text-[14px] text-left rounded-[10px] transition-colors hover:border-[#B4C4C0] ${focusRing}`}
        style={{ background: C.surface, border: `1px solid ${open ? C.primary : C.border}`, minHeight: 44, color: C.text }}>
        <span className="truncate">{period.label}</span>
        <CalendarDays size={16} className="flex-shrink-0" style={{ color: C.muted }} />
      </button>

      <Popover open={open} anchor={trigger} onClose={close} label="Choose a period" minWidth={width}>
        <div className="flex flex-col sm:flex-row min-h-0 overflow-y-auto overscroll-contain" onKeyDown={onKey}>
          <div className="sm:w-[190px] flex-shrink-0 flex flex-col sm:border-r border-b sm:border-b-0" style={{ borderColor: C.border }}>
          <ul className="py-2 select-none sm:max-h-[360px] sm:overflow-y-auto sm:overscroll-contain" aria-label="Ready-made periods">
            {quick.map((q) => {
              const on = q.key === (draft?.key ?? period.key);
              return (
                <li key={q.key}>
                  <button type="button" onClick={(e) => choosePreset(q, e.shiftKey)} aria-current={on || undefined}
                    className={`mx-1.5 px-3 h-9 flex items-center gap-2 rounded-lg text-[13px] text-left hover:bg-[#EEF3F1] ${focusRing}`}
                    style={{ width: "calc(100% - 12px)", background: on ? C.selected : undefined, fontWeight: on ? 600 : 400 }}>
                    <span className="w-4 flex-shrink-0" aria-hidden>{on && <Check size={14} style={{ color: C.primary }} />}</span>
                    <span className="truncate">{q.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {/* Outside the scrolling list, so they are never out of sight at the bottom of it. */}
          {canLoadEarlier && (
            <div className="py-2 border-t" style={{ borderColor: C.border }}>
              {([["more", "Load 3 earlier months", onLoadEarlier], ["all", "Load all time", onLoadAll]] as const).map(([id, label, run]) => (
                <button key={id} type="button" onClick={async () => { setLoadingWhich(id); const ok = await run(); if (id === "all" && ok) close(); }} disabled={loadingEarlier}
                  className={`mx-1.5 px-3 h-9 flex items-center gap-2 rounded-lg text-[13px] text-left hover:bg-[#EEF3F1] disabled:opacity-60 ${focusRing}`}
                  style={{ width: "calc(100% - 12px)", color: C.primary }}>
                  <span className="truncate">{loadingEarlier && loadingWhich === id ? "Loading…" : label}</span>
                </button>
              ))}
            </div>
          )}
          </div>

          <div className="p-4 flex-1 min-w-0">
            <div className="flex items-center justify-between mb-2">
              <button type="button" onClick={back} disabled={!canPrev} aria-label="Previous month"
                className={`w-9 h-9 rounded-lg flex items-center justify-center disabled:opacity-30 hover:bg-[#EEF3F1] ${focusRing}`} style={{ color: C.text2 }}><ChevronLeft size={18} /></button>
              <div className="text-[15px] font-semibold" aria-live="polite">{format(month, "MMMM yyyy")}</div>
              <button type="button" onClick={() => setMonth(addMonths(month, 1))} disabled={!canNext} aria-label="Next month"
                className={`w-9 h-9 rounded-lg flex items-center justify-center disabled:opacity-30 hover:bg-[#EEF3F1] ${focusRing}`} style={{ color: C.text2 }}><ChevronRight size={18} /></button>
            </div>
            <div ref={grid} role="grid" className="select-none" aria-label={format(month, "MMMM yyyy")} onMouseLeave={() => start !== null && setHover(start)}>
              <div className="grid grid-cols-7 mb-1" role="row">
                {WEEK.map((w) => <div key={w} role="columnheader" className="h-8 flex items-center justify-center text-[11px] tracking-wide" style={{ color: C.muted }}>{w.toUpperCase()}</div>)}
              </div>
              <div className="grid grid-cols-7 gap-y-1" role="rowgroup">
                {days.map((d) => {
                  const s = iso(d);
                  const inMonth = d.getMonth() === month.getMonth();
                  const dis = blocked(d);
                  const isEdge = !dis && (s === from || s === to);
                  const inside = !dis && s > from && s < to;
                  const isFocus = isSameDay(d, focus);
                  const isToday = s === today;
                  return (
                    <div key={s} role="presentation" className="relative">
                      {/* The band behind a range, joined across the cells so it reads as one stretch. */}
                      {!dis && s >= from && s <= to && from !== to && (
                        <span aria-hidden className="absolute inset-y-0" style={{ background: C.selected, left: s === from ? "50%" : 0, right: s === to ? "50%" : 0 }} />
                      )}
                      <button type="button" role="gridcell" aria-selected={isEdge || inside} aria-disabled={dis} tabIndex={isFocus ? 0 : -1}
                        aria-label={format(d, "EEEE d MMMM yyyy")} onClick={() => choose(d)} onMouseDown={(e) => press(e, d)} onMouseUp={() => release(d)} onMouseEnter={() => start !== null && !dis && setHover(s)}
                        className={`relative w-full h-10 rounded-lg text-[13px] flex items-center justify-center ${dis ? "cursor-not-allowed" : isEdge ? "" : inside ? "" : "hover:bg-[#EEF3F1]"} ${focusRing}`}
                        style={{
                          background: isEdge ? C.primary : "transparent",
                          // An out-of-month day that can be chosen is only a shade lighter, never faded below readable contrast.
                          color: isEdge ? "#fff" : dis ? "#B7C3C0" : inMonth ? C.text : C.muted,
                          fontWeight: isEdge || isToday ? 600 : 400,
                          boxShadow: isToday && !isEdge ? `inset 0 0 0 1.5px ${C.primary}` : undefined,
                        }}>
                        {d.getDate()}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="mt-3 pt-3" style={{ borderTop: `1px solid ${C.border}` }}>
              <div className="text-[12px] min-h-[34px]" style={{ color: C.muted }} aria-live="polite">{status}</div>
              <div className="mt-3 flex justify-end gap-2.5">
                <Button variant="outline" onClick={cancel} className="!min-h-[40px] !px-4 !text-[13px]">Cancel</Button>
                <Button onClick={apply} disabled={!draft || start !== null} className="!min-h-[40px] !px-4 !text-[13px]">Apply</Button>
              </div>
            </div>
          </div>
        </div>
      </Popover>
    </div>
  );
}
