"use client";

import { useMemo, useState } from "react";
import { C, Card, CountUp, GrowBar, Item, LinkButton, Pill, Stagger, WeekBars, pctColor } from "@/components/ui";
import { useAdmin } from "../context";
import { FilterBar, Kpi, PageHeading, useScope } from "../ui";
import { aggregate, excessWeeks, weeklySeries } from "@/lib/domain/analytics";
import { ArrowRight, ChevronDown } from "lucide-react";

const n0 = (n: number) => Math.round(n).toLocaleString();

export default function AnalyticsPage() {
  const { go, dates, today } = useAdmin();
  const scope = useScope();
  const { agg, rows, period } = scope;

  const weeks = useMemo(() => weeklySeries(rows, dates, today, 6), [rows, dates, today]);
  const weeksOver = useMemo(() => excessWeeks(rows, dates, today, period), [rows, dates, today, period]);
  const depts = useMemo(
    () => scope.depts.map((name) => ({ name, a: aggregate(rows.filter((r) => r.employee.departments.includes(name))) }))
      .filter((d) => d.a.people > 0).sort((x, y) => (y.a.pct ?? -1) - (x.a.pct ?? -1)),
    [scope.depts, rows],
  );

  const [showAll, setShowAll] = useState(false);
  const LIMIT = 8;
  const shown = showAll ? depts : depts.slice(0, LIMIT);

  const answered = agg.requested - agg.unanswered;
  const without = agg.counted - agg.credited;

  return (
    <>
      <PageHeading title="Organisation analytics" sub="Understand patterns across the organisation, with the calculation always in view." />
      <FilterBar scope={scope} />

      <Stagger className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Item><Kpi label="Policy score" color={agg.pct === null ? undefined : pctColor(agg.pct)} valueNode={agg.pct === null ? "n/a" : <><CountUp value={agg.pct} />%</>}
          sub={`${n0(agg.credited)} of ${n0(agg.counted)} counted days met the policy`} /></Item>
        <Item><Kpi label="Check-ins answered" color={agg.coverage === null ? undefined : pctColor(agg.coverage)} valueNode={agg.coverage === null ? "n/a" : <><CountUp value={agg.coverage} />%</>}
          sub={`${n0(answered)} of ${n0(agg.requested)} requested check-ins`} /></Item>
        <Item><Kpi label="Extra home days" tone={agg.wfhOver > 0 ? "warn" : undefined} valueNode={<><CountUp value={Math.round(agg.wfhOver)} /> <span className="text-[26px]" style={{ fontWeight: 600 }}>days</span></>}
          sub={`Beyond one a week, across ${n0(weeksOver)} ${weeksOver === 1 ? "member-week" : "member-weeks"}`} /></Item>
        <Item><Kpi label="Anywhere days over the cap" tone={agg.wfaOverDays > 0 ? "warn" : undefined} valueNode={<><CountUp value={Math.round(agg.wfaOverDays)} /> <span className="text-[26px]" style={{ fontWeight: 600 }}>days</span></>}
          sub={`${agg.peopleOverWfa} ${agg.peopleOverWfa === 1 ? "person is" : "people are"} over their yearly allowance`} /></Item>
      </Stagger>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 mt-6 items-stretch">
        <Card className="!p-7">
          <div className="flex items-start justify-between gap-4">
            <h2 className="text-[22px] font-semibold tracking-tight">Policy score over time</h2>
            <Pill color={C.primary} bg={C.selected}>Weekly</Pill>
          </div>
          <p className="text-[13px] mt-2.5" style={{ color: C.muted }}>Like-for-like calendar weeks {"·"} current week is provisional</p>
          <div className="mt-8">{weeks.length ? <WeekBars points={weeks} /> : <p className="text-[13px]" style={{ color: C.muted }}>There are not enough complete weeks to draw a trend.</p>}</div>
        </Card>

        <Card className="!p-7 flex flex-col">
          <h2 className="text-[22px] font-semibold tracking-tight">How the score is worked out</h2>
          <p className="text-[13px] mt-2.5" style={{ color: C.muted }}>From the days people were asked, to the days that count.</p>
          <ol className="mt-6 space-y-5 text-[13px]">
            {([
              ["Days asked", agg.requested, C.muted, "Every check-in that was requested"],
              ["Set aside", agg.excluded, C.leave, "Leave and work-from-anywhere are not scored"],
              ["Counted", agg.counted, C.brand, "Days that can earn credit"],
              ["Met the policy", agg.credited, C.office, "Counted days that earned credit"],
            ] as const).map(([k, v, color, hint]) => (
              <li key={k}>
                <div className="flex items-baseline justify-between"><span style={{ color: C.text }} className="font-semibold">{k}</span><span className="text-[15px] font-semibold">{n0(v)}</span></div>
                <div className="mt-1.5"><GrowBar pct={agg.requested ? (v / agg.requested) * 100 : 0} color={color} height={6} /></div>
                <div className="mt-1 text-[12px]" style={{ color: C.muted }}>{hint}</div>
              </li>
            ))}
          </ol>
          <div className="mt-auto pt-5 text-[14px]" style={{ borderTop: `1px solid ${C.border}`, color: C.text2 }}>
            {agg.pct === null ? "No counted days in this period." : <>Policy score = {n0(agg.credited)} ÷ {n0(agg.counted)} = <span className="font-semibold" style={{ color: pctColor(agg.pct) }}>{agg.pct}%</span></>}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 mt-6 items-start">
        <Card className="!p-7">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-[22px] font-semibold tracking-tight">Department comparison</h2>
            {depts.length > LIMIT && <span className="text-[12px]" style={{ color: C.muted }}>{showAll ? `All ${depts.length}` : `Top ${LIMIT} of ${depts.length}`}, highest first</span>}
          </div>
          <p className="text-[12px] mt-2.5 flex flex-wrap gap-x-4 gap-y-1" style={{ color: C.muted }}>
            <span><span style={{ color: C.office }}>●</span> 80% and above</span><span><span style={{ color: C.warn }}>●</span> 60–79%</span><span><span style={{ color: C.bad }}>●</span> under 60%</span>
          </p>
          <div className="mt-6 space-y-4">
            {depts.length === 0 && <p className="text-[13px]" style={{ color: C.muted }}>No departments in this scope.</p>}
            {shown.map(({ name, a }, i) => (
              <button key={name} onClick={() => go({ page: "teams", team: name })} className="w-full grid grid-cols-[170px_minmax(0,1fr)_48px] items-center gap-5 text-left rounded-lg hover:bg-[#F7F9F8] -mx-2 px-2 py-1 transition-colors">
                <span className="min-w-0"><span className="block text-[13px] truncate" style={{ color: C.text }}>{name}</span><span className="block text-[11px]" style={{ color: C.muted }}>{a.people} {a.people === 1 ? "person" : "people"}</span></span>
                <GrowBar pct={a.pct ?? 0} color={pctColor(a.pct)} delay={i * 0.05} />
                <span className="text-[13px] font-semibold text-right" style={{ color: pctColor(a.pct) }}>{a.pct === null ? "n/a" : `${a.pct}%`}</span>
              </button>
            ))}
          </div>
          {depts.length > LIMIT && (
            <button onClick={() => setShowAll((v) => !v)} className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-semibold rounded-md" style={{ color: C.primary }}>
              {showAll ? "Show fewer" : `Show all ${depts.length} departments`}
              <ChevronDown size={14} style={{ transform: showAll ? "rotate(180deg)" : undefined, transition: "transform .2s" }} />
            </button>
          )}
        </Card>

        <Card tone="tint" className="!p-7 flex flex-col">
          <h2 className="text-[22px] font-semibold tracking-tight">{n0(without)} days without credit</h2>
          <ul className="mt-6 space-y-4 text-[13px]" style={{ color: C.text2 }}>
            {([
              ["unanswered days", agg.unanswered, C.warn],
              ["home days above the weekly limit", agg.wfhOver, C.home],
              ["anywhere days above the yearly allowance", agg.wfaOverDays, C.bad],
            ] as const).map(([k, v, color]) => (
              <li key={k}>
                <div className="flex items-baseline justify-between gap-3"><span><span className="font-semibold" style={{ color: C.text }}>{n0(v)}</span> {k}</span>
                  <span className="text-[12px]" style={{ color: C.muted }}>{without > 0 ? `${Math.round((v / without) * 100)}%` : ""}</span></div>
                <div className="mt-1.5"><GrowBar pct={without > 0 ? (v / without) * 100 : 0} color={color} height={5} track="#DDE9E5" /></div>
              </li>
            ))}
          </ul>
          <p className="text-[12px] mt-8 leading-relaxed" style={{ color: C.muted }}>These are attendance measures, not a measure of performance.</p>
          <div className="pt-6"><LinkButton onClick={() => go({ page: "attention" })}>Review exceptions <ArrowRight size={14} /></LinkButton></div>
        </Card>
      </div>
    </>
  );
}
