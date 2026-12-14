"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchReportDirectory } from "@/lib/api/admin";
import { ArrowRight, ChevronDown } from "lucide-react";
import { format, parseISO } from "date-fns";
import { needsReview } from "@/lib/domain/access-types";
import { C, Avatar, Button, Card, Item, LinkButton, Pill, Stagger, Tooltip } from "@/components/ui";
import { useAdmin, type AttentionTab } from "../context";
import { ChipTabs, EmptyState, FilterBar, PageHeading, useScope } from "../ui";
import { plural } from "@/lib/domain/analytics";
import { fmtDays } from "@/lib/domain/policy";

const PAGE = 8;
let lastQueue = { key: "", page: 0 };

export default function AttentionPage() {
  const { route, setFilter, go, openMember, openDialog, admin, today } = useAdmin();
  const scope = useScope(undefined, { allByDefault: true });
  const tab = route.attention;
  // So the export dialog opens with the HRBP list already in hand.
  useEffect(() => { fetchReportDirectory().catch(() => { /* the dialog reports it if it matters */ }); }, []);
  // Coming Back from a record lands on the page of the queue you left, not page 1.
  const queueKey = `${tab}|${route.dept}|${route.site}|${route.period}`;
  const [page, setPage] = useState(() => (lastQueue.key === queueKey ? lastQueue.page : 0));
  const seen = useRef(queueKey);
  useEffect(() => { lastQueue = { key: queueKey, page }; }, [queueKey, page]);
  useEffect(() => { if (seen.current !== queueKey) { seen.current = queueKey; setPage(0); } }, [queueKey]);

  // People who have left are never asked, so nothing here is theirs to answer.
  // (`missing` is already cut to the period when one is chosen; see `rowFor`.)
  const active = useMemo(() => scope.rows.filter((r) => !r.left), [scope.rows]);
  const missing = useMemo(
    () => active.filter((r) => r.missing.length > 0).sort((a, b) => a.missing[0].localeCompare(b.missing[0]) || a.name.localeCompare(b.name)),
    [active],
  );
  const waiting = useMemo(() => active.filter((r) => r.dayStatus === "Pending").sort((a, b) => a.name.localeCompare(b.name)), [active]);
  const wfa = useMemo(() => active.filter((r) => r.wfaOver).sort((a, b) => ((b.wfaUsed ?? 0) - (b.wfaCap ?? 0)) - ((a.wfaUsed ?? 0) - (a.wfaCap ?? 0))), [active]);
  const directory = (admin?.triage ?? []).filter(needsReview);
  const missingDays = missing.reduce((n, r) => n + r.missing.length, 0);

  const items: { id: AttentionTab; label: string; count: number }[] = [
    { id: "missing", label: "Past missing", count: missingDays }, { id: "waiting", label: "Waiting today", count: waiting.length },
    { id: "wfa", label: "WFA over limit", count: wfa.length }, { id: "directory", label: "Directory", count: directory.length },
  ];
  const list = tab === "missing" ? missing : tab === "waiting" ? waiting : tab === "wfa" ? wfa : [];
  const total = tab === "directory" ? directory.length : list.length;
  // A shorter list (another period, a refresh that drops rows) can leave `page` past the end.
  const lastPage = Math.max(0, Math.ceil(total / PAGE) - 1);
  const shownPage = Math.min(page, lastPage);
  const from = shownPage * PAGE;

  const heading = tab === "missing" ? `${missingDays.toLocaleString()} unanswered ${missingDays === 1 ? "day" : "days"} across ${plural(missing.length, "person", "people")}`
    : tab === "waiting" ? `${plural(waiting.length, "person", "people")} still waiting today`
    : tab === "wfa" ? `${plural(wfa.length, "person", "people")} over the annual WFA allowance`
    : `${plural(directory.length, "account")} to review`;
  const sub = tab === "missing" ? `${scope.period.label} · Oldest unanswered first. Dates outside the member window can be corrected by an admin.`
    : tab === "waiting" ? "Asked today and not yet answered. These are not misses until the day is over."
    : tab === "wfa" ? "Days beyond the annual cap stay in the denominator without office credit."
    : "Slack accounts with no matching Zoho employee record.";

  return (
    <>
      <PageHeading title="Needs attention" sub="A focused queue of records to review. Resolve the context before making a correction." />
      <FilterBar scope={scope} />
      <ChipTabs<AttentionTab> label="Queues" value={tab} onChange={(v) => setFilter({ attention: v })} items={items} />

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 mt-7 items-start">
        <Card className="!p-7">
          <h2 className="text-[24px] font-semibold tracking-tight">{heading}</h2>
          <p className="text-[13px] mt-2.5" style={{ color: C.muted }}>{sub}</p>

          {total === 0 ? (
            <div className="mt-6"><EmptyState title="Nothing in this queue" body={tab === "missing" ? `No unanswered days in ${scope.period.label} for this scope.` : "Everything in this scope is accounted for."} /></div>
          ) : (
            <Stagger key={`${tab}-${shownPage}`} className="mt-4">
              {tab === "directory"
                ? directory.slice(from, from + PAGE).map((t) => (
                  <Item key={t.email}>
                    <Row name={t.full_name || t.slack_name || t.email} sub={t.email}
                      detail={t.exited ? "Exited in Zoho" : t.possible_zoho_match ? "Possible email mismatch" : "No Zoho match"}
                      pill={<Pill color={C.warn} bg={C.warnSoft}>Review</Pill>}
                      cta="Review account" onClick={() => go({ page: "administration", tab: "directory" })} />
                  </Item>))
                : list.slice(from, from + PAGE).map((r) => (
                  <Item key={r.employee.email}>
                    <Row name={r.name} sub={r.employee.department || "No department"}
                      detail={tab === "missing" ? <MissingDays days={r.missing} onOpen={(d) => openMember(r.employee.email, d)} /> : tab === "waiting" ? `Waiting on ${format(parseISO(today), "d MMMM")}` : `${fmtDays(r.wfaUsed ?? 0)} of ${fmtDays(r.wfaCap ?? 0)} days used`}
                      pill={tab === "missing" ? <Pill color={C.warn} bg={C.warnSoft}>{plural(r.missing.length, "day")}</Pill>
                        : tab === "waiting" ? <Pill color={C.warn} bg={C.warnSoft}>Waiting</Pill>
                        : <Pill color={C.bad} bg={C.badSoft}>{fmtDays((r.wfaUsed ?? 0) - (r.wfaCap ?? 0))} over</Pill>}
                      cta="Open record" onClick={() => openMember(r.employee.email, tab === "missing" ? r.missing[0] : null)} />
                  </Item>))}
            </Stagger>
          )}

          {total > PAGE && (
            <div className="flex items-center justify-between mt-6 pt-5" style={{ borderTop: `1px solid ${C.border}` }}>
              <span className="text-[13px]" style={{ color: C.muted }}>Showing {from + 1}{"–"}{Math.min(from + PAGE, total)} of {total.toLocaleString()} {total === 1 ? "person" : "people"}</span>
              <div className="flex gap-3">
                <Button variant="outline" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)}>Previous</Button>
                <Button variant="outline" disabled={from + PAGE >= total} onClick={() => setPage(shownPage + 1)}>Next people</Button>
              </div>
            </div>
          )}
        </Card>

        <div className="space-y-6 min-w-0">
          <Card tone="tint" className="!p-7">
            <h2 className="text-[24px] font-semibold tracking-tight">A missing answer is a gap.</h2>
            <p className="text-[14px] mt-5 leading-relaxed" style={{ color: C.text2 }}>It does not tell you where the person worked. Check with the member before choosing a work location.</p>
            <p className="text-[13px] mt-6 pt-5 leading-relaxed" style={{ borderTop: `1px solid ${C.border}`, color: C.text2 }}>
              Admin editors can correct any past date. Members can only complete unanswered days within their window.
            </p>
          </Card>
          <Card className="!p-7">
            <h2 className="text-[22px] font-semibold tracking-tight">Share this report</h2>
            <p className="text-[13px] mt-4 leading-relaxed" style={{ color: C.text2 }}>Send the period and filters above to yourself on Slack, for everyone or one report per HRBP, ready to forward.</p>
            <Button className="w-full mt-6" onClick={() => openDialog({ type: "report" })}>Send report</Button>
          </Card>
          <Card className="!p-7">
            <h2 className="text-[22px] font-semibold tracking-tight">Need to send a reminder?</h2>
            <p className="text-[13px] mt-4 leading-relaxed" style={{ color: C.text2 }}>Open Operations to review the scope of the existing reminder job before sending.</p>
            <Button variant="outline" className="w-full mt-6" onClick={() => go({ page: "administration", tab: "operations" })}>Open operations</Button>
          </Card>
        </div>
      </div>
    </>
  );
}

function Row({ name, sub, detail, pill, cta, onClick }: { name: string; sub: string; detail: React.ReactNode; pill: React.ReactNode; cta: string; onClick: () => void }) {
  return (
    <div className="flex items-start gap-4 py-5" style={{ borderBottom: `1px solid ${C.border}` }}>
      <Avatar name={name} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <button type="button" onClick={onClick}
              className="block max-w-full text-left text-[16px] font-semibold truncate cursor-pointer rounded hover:underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#125B60]">{name}</button>
            <div className="text-[12px] mt-0.5" style={{ color: C.muted }}>{sub}</div>
          </div>
          {pill}
        </div>
        <div className="mt-3.5 flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1 text-[13px]" style={{ color: C.text2 }}>{detail}</div>
          <span className="flex h-6 flex-shrink-0 items-center whitespace-nowrap"><LinkButton onClick={onClick}>{cta} <ArrowRight size={13} /></LinkButton></span>
        </div>
      </div>
    </div>
  );
}

/**
 * A person can be 50+ days behind; a sentence of dates is unreadable at that
 * size. Show the shape first (a count per month), and keep the exact dates one
 * click away as small day-number chips under their month.
 */
function MissingDays({ days, onOpen }: { days: string[]; onOpen: (day: string) => void }) {
  const [open, setOpen] = useState(false);
  const months = useMemo(() => {
    const sorted = [...days].sort();
    const multiYear = new Set(sorted.map((d) => d.slice(0, 4))).size > 1;
    const map = new Map<string, { label: string; days: { n: number; iso: string; title: string }[] }>();
    for (const d of sorted) {
      const dt = parseISO(d);
      const key = d.slice(0, 7);
      const m = map.get(key) ?? { label: format(dt, multiYear ? "MMM yyyy" : "MMM"), days: [] };
      m.days.push({ n: dt.getDate(), iso: d, title: format(dt, "EEEE, d MMMM yyyy") });
      map.set(key, m);
    }
    return [...map.values()];
  }, [days]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {months.map((m) => (
          <span key={m.label} className="inline-flex items-baseline gap-1.5 rounded-full px-2.5 py-0.5 text-[12px]" style={{ background: C.inset, color: C.text2 }}>
            {m.label} <b className="font-semibold tabular-nums" style={{ color: C.text }}>{m.days.length}</b>
          </span>
        ))}
        <Tooltip label={open ? "Hide all dates" : "Show all dates"}>
          <button type="button" aria-expanded={open} aria-label={open ? "Hide all dates" : "Show all dates"} onClick={() => setOpen((v) => !v)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full cursor-pointer hover:bg-[#EEF3F1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#125B60]"
            style={{ color: C.primary }}>
            <ChevronDown size={15} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 150ms" }} />
          </button>
        </Tooltip>
      </div>
      {open && (
        <div className="mt-3 space-y-2">
          {months.map((m) => (
            <div key={m.label} className="flex items-start gap-3">
              <span className="w-[64px] shrink-0 pt-1 text-[12px] font-medium" style={{ color: C.muted }}>{m.label}</span>
              <div className="flex flex-wrap gap-1.5">
                {m.days.map((d) => (
                  <Tooltip key={d.iso} label={d.title}>
                    <button type="button" aria-label={`Open record for ${d.title}`} onClick={() => onOpen(d.iso)}
                      className="inline-flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-[12px] tabular-nums cursor-pointer transition-colors hover:brightness-95 hover:!border-[#995510] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#125B60]"
                      style={{ background: C.warnSoft, color: C.warn, border: `1px solid ${C.border}` }}>{d.n}</button>
                  </Tooltip>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
