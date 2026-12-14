"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Send } from "lucide-react";
import { C, Bone, Button, ModalHeader, Pill, Select, Tooltip, focusRing } from "@/components/ui";
import { fetchReportDirectory, peekReportDirectory, type ReportDirectory } from "@/lib/api/admin";
import { sendReportToSlack } from "@/lib/actions/report";
import type { SlackReport } from "@/lib/domain/report-types";
import { ALL, countedDates, datesIn, formatDays, plural } from "@/lib/domain/analytics";
import { format, parseISO } from "date-fns";
import { useAdmin } from "../context";
import { FilterBar, useScope } from "../ui";

/**
 * "Send report": the attendance picture for the period and filters on screen,
 * DMed to the signed-in admin on Slack, whole or split by HR business partner.
 *
 * The point of the split is the follow-up chain: the admin forwards each HRBP's
 * message to that HRBP, who follows up with the people in it. A person with no
 * partner on file lands in their own message instead of vanishing from the report.
 *
 * A CSV download is built too and kept behind `CSV_ENABLED`. It opens in Excel and
 * Google Sheets alike and needs no library; its file starts with a byte-order mark
 * so Excel reads names as UTF-8. If it is switched on, note that it puts email,
 * employee ID and per-person dates in a local file, which the Slack message does not.
 */
const COLUMNS = ["HRBP", "Name", "Email", "Employee ID", "Department", "Location", "Unanswered days", "Unanswered dates", "Days asked", "Policy score %"];
const NO_HRBP = "";
/** CSV download is built and kept, but hidden for now. Set to true to bring the buttons back. */
const CSV_ENABLED = false;

type Line = {
  hrbpIds: string[]; cells: (string | number)[]; department: string; name: string;
  /** The days not answered. */
  days: string[];
  /** Every asked day in the period by what was answered, with the unanswered ones as "Not answered". */
  tally: [string, number][];
  /** Every asked day in the period, oldest first, for a single person's report. */
  daysAll: { day: string; status: string }[];
};

const NOT_ANSWERED = "Not answered";
const ORDER = ["Office", "Home", "Anywhere", "Leave"];
/** "Office 12 · Home 3 · Not answered 2": office, home and leave first, the rest in between, unanswered last. */
function summaryOf(tally: [string, number][]): string {
  if (!tally.length) return "No days in this period";
  const rank = (s: string) => (s === NOT_ANSWERED ? 999 : ORDER.includes(s) ? ORDER.indexOf(s) : 100);
  return [...tally].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).map(([s, n]) => `${s} ${n}`).join(" \u00b7 ");
}

type Cover = "pending" | "full";
type Split = "none" | "hrbp";

/** A few days are listed; many are summarised by month, which is what the HRBP can act on. */
function detailOf(days: string[]): string {
  if (days.length <= 6) return formatDays(days);
  const byMonth = new Map<string, number>();
  for (const d of days) { const m = format(parseISO(d), "MMM"); byMonth.set(m, (byMonth.get(m) ?? 0) + 1); }
  return [...byMonth.entries()].map(([m, n]) => `${m}: ${n}`).join(" \u00b7 ");
}

/** A cell that starts with = + - @ is read by a spreadsheet as a formula; a leading quote stops that. */
function cell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function download(filename: string, lines: Line[], hrbpName: (ids: string[]) => string) {
  const sorted = [...lines].sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
  const body = sorted.map((l) => [hrbpName(l.hrbpIds), ...l.cells].map(cell).join(","));
  const csv = "\uFEFF" + [COLUMNS.join(","), ...body].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A person's days as lines, and by month (newest first) for the collapsible layout. Only the unanswered ones when that is what was asked for. */
function personDays(l: Line, cover: Cover) {
  const shown = cover === "full" ? l.daysAll : l.daysAll.filter((d) => d.status === NOT_ANSWERED);
  const text = (d: { day: string; status: string }) => `${format(parseISO(d.day), "EEE d MMM")} \u00b7 ${d.status}`;
  const byMonth = new Map<string, { day: string; status: string }[]>();
  for (const d of shown) byMonth.set(d.day.slice(0, 7), [...(byMonth.get(d.day.slice(0, 7)) ?? []), d]);
  return {
    journey: shown.map(text),
    journeyMonths: [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([ym, ds]) => {
      const tally = new Map<string, number>();
      for (const d of ds) tally.set(d.status, (tally.get(d.status) ?? 0) + 1);
      return { label: format(parseISO(`${ym}-01`), "MMMM yyyy"), summary: summaryOf([...tally.entries()]), lines: ds.map(text) };
    }),
  };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report";

export function ExportReportDialog({ onClose }: { onClose: () => void }) {
  const { route, notify, history, dates: loadedDates, today } = useAdmin();
  // Opened from Needs attention, so it starts where that page does: everything outstanding.
  const scope = useScope(undefined, { allByDefault: true });
  const { period } = scope;
  // Starts on the last 90 days and stays there: going further back is the admin's choice (in the period picker).
  const [dir, setDir] = useState<ReportDirectory | null>(() => peekReportDirectory());
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [everyone, setEveryone] = useState(false);
  const [leavers, setLeavers] = useState(false);
  const [dates, setDates] = useState(false);
  // On by default: each department once as a heading, rather than repeated on every line.
  const [group, setGroup] = useState(true);
  // The choices, in the order they are asked: who, what to show, and how to send it.
  const [person, setPerson] = useState("");
  const [cover, setCover] = useState<Cover>("pending");
  const [split, setSplit] = useState<Split>("none");
  // Which Slack send is running ("all", an HRBP id, or "hrbps"), and how the last one went.
  const [sending, setSending] = useState<string | null>(null);
  const [slackNote, setSlackNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  // The list can be long enough that the dialog scrolls, so the outcome is shown at the top and scrolled to.
  const noteRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (slackNote) noteRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [slackNote]);

  useEffect(() => {
    let live = true;
    setError(null);
    fetchReportDirectory().then((d) => { if (live) setDir(d); }, (e) => { if (live) setError(e instanceof Error ? e.message : "Could not load"); });
    return () => { live = false; };
  }, [attempt]);

  // Everybody the filters leave in, to pick one from. A person picked then filtered out falls back to "everyone".
  const people = useMemo(() => [
    { value: "", label: "Everyone in the filters above" },
    ...scope.rows.filter((r) => leavers || !r.left || r.employee.email.toLowerCase() === person)
      .map((r) => ({ value: r.employee.email.toLowerCase(), label: r.left ? `${r.name} (left)` : r.name, hint: r.employee.department || undefined }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ], [scope.rows, leavers, person]);
  const who = people.some((o) => o.value === person) ? person : "";
  const whoName = people.find((o) => o.value === who)?.label ?? "";

  const all = useMemo<Line[]>(() => {
    if (!dir) return [];
    const inPeriod = datesIn(loadedDates, period);
    return scope.rows.flatMap((r) => {
      const email = r.employee.email.toLowerCase();
      if (who && email !== who) return [];
      // Leavers are not asked, so they are left out unless asked for (or picked by name).
      const left = r.left;
      if (left && !leavers && !who) return [];
      const days = r.missing.filter((d) => d >= period.from && d <= period.to);

      const tally = new Map<string, number>();
      const daysAll: { day: string; status: string }[] = [];
      for (const d of countedDates(r.employee, inPeriod, today)) {
        const status = r.employee.statuses[d];
        if (!status) continue; // not asked that day
        const label = status === "Pending" ? NOT_ANSWERED : status;
        tally.set(label, (tally.get(label) ?? 0) + 1);
        daysAll.push({ day: d, status: label });
      }

      // "Days not answered" lists only people who owe one; "full attendance" lists everyone asked. A picked person is always shown.
      const include = who ? true : cover === "pending" ? days.length > 0 : tally.size > 0 || (CSV_ENABLED && everyone);
      if (!include) return [];
      const info = dir.byEmail[email];
      return [{
        hrbpIds: info?.hrbps ?? [],
        department: r.employee.department || "",
        name: left ? `${r.name} (left)` : r.name,
        days, tally: [...tally.entries()], daysAll,
        cells: [
          left ? `${r.name} (left)` : r.name, r.employee.email, r.person?.emp_id ?? "", r.employee.department || "", r.site,
          days.length, formatDays(days), r.score.prompted, r.score.pct ?? "",
        ],
      }];
    });
  }, [dir, scope.rows, loadedDates, today, period, everyone, leavers, who, cover]);

  const hrbpLabel = useMemo(() => {
    const names = new Map((dir?.hrbps ?? []).map((h) => [h.id, h.name]));
    return (id: string) => names.get(id) ?? "HRBP";
  }, [dir]);
  const hrbpName = (ids: string[]) => (ids.length ? ids.map(hrbpLabel).join(" / ") : "No HRBP on file");

  const groups = useMemo(() => {
    const by = new Map<string, Line[]>();
    for (const l of all) for (const id of l.hrbpIds.length ? l.hrbpIds : [NO_HRBP]) by.set(id, [...(by.get(id) ?? []), l]);
    const named = (dir?.hrbps ?? []).filter((h) => by.has(h.id)).map((h) => ({ id: h.id, label: h.name, lines: by.get(h.id)! }));
    return by.has(NO_HRBP) ? [...named, { id: NO_HRBP, label: "No HRBP on file", lines: by.get(NO_HRBP)! }] : named;
  }, [all, dir]);

  const toReport = (title: string, kind: "all" | "hrbp" | "person", lines: Line[]): SlackReport => ({
    title, kind,
    people: lines.map((l) => ({
      name: l.name, department: l.department, hrbps: l.hrbpIds.map((id) => hrbpLabel(id)), days: l.days.length, detail: detailOf(l.days),
      ...(cover === "full" ? { summary: summaryOf(l.tally) } : {}),
      ...(kind === "person" ? personDays(l, cover) : {}),
    })),
  });

  const send = async (key: string, reports: SlackReport[]) => {
    setSending(key); setSlackNote(null);
    const result = await sendReportToSlack({ period: period.label, scope: `${filters} · ${cover === "full" ? "Full attendance" : "Days not answered"}`, dates: dates && !who, group, reports });
    setSending(null);
    if (!result.ok) { setSlackNote({ tone: "error", text: result.error }); notify(result.error, "error"); return; }
    const failed = (result.failed as string[] | undefined) ?? [];
    const sent = Number(result.sent);
    if (failed.length) {
      // Stay open: something did not go, and the dialog is where it is named.
      setSlackNote({ tone: "error", text: `Sent ${plural(sent, "report")}, but not: ${failed.join("; ")}` });
      notify("Some reports were not sent. See the dialog.", "error");
      return;
    }
    notify(`${sent === 1 ? "Report" : `${sent} reports`} sent to your Slack`);
    onClose();
  };
  // Every group with somebody in it gets its own message, including people with no HRBP on file: leaving them out would drop them silently.
  const byHrbp = split === "hrbp" && !who;
  const namedCount = groups.filter((g) => g.id !== NO_HRBP).length;
  const hasNoHrbp = groups.some((g) => g.id === NO_HRBP);

  const unanswered = all.reduce((n, l) => n + l.days.length, 0);
  const stem = `attendance-${period.from}_to_${period.to}`;
  const filters = [route.dept !== ALL && route.dept, route.site !== ALL && route.site].filter(Boolean).join(" · ") || "All departments and locations";
  const busy = sending !== null || history.loading;

  return (
    <div>
      <ModalHeader eyebrow="SEND TO SLACK" title="Attendance report" onClose={onClose} />

      {slackNote && (
        <p ref={noteRef} role={slackNote.tone === "error" ? "alert" : "status"} className="mb-5 rounded-xl px-4 py-3 text-[13px]"
          style={{ background: slackNote.tone === "error" ? C.badSoft : C.officeSoft, color: slackNote.tone === "error" ? C.bad : C.office }}>{slackNote.text}</p>
      )}

      {history.loading && (
        <p role="status" className="mb-4 text-[13px]" style={{ color: C.muted }}>Loading earlier months. Sending is on hold until they are in.</p>
      )}

      {/* The page's own filters, so the report can be adjusted without closing this. */}
      <FilterBar scope={scope} compact />
      <div className="mb-6">
        <Select label="Person" value={who} onChange={setPerson} options={people} placeholder="Everyone in the filters above" />
      </div>

      <Choice label="What should it show?" value={cover} onChange={setCover} options={[
        { value: "pending", title: "Days not answered", hint: "Only the days someone has not replied to. Best for chasing." },
        { value: "full", title: "Full attendance", hint: "Every day in the period: office, home, leave and not answered." },
      ]} />

      {!who && (
        <Choice label="How should it be sent?" value={split} onChange={setSplit} options={[
          { value: "none", title: "One message", hint: "Everyone in a single message." },
          { value: "hrbp", title: "One message per HRBP", hint: "Each HRBP's people on their own, ready to forward." },
        ]} />
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-[13px]" style={{ color: C.muted }}>Also include</span>
        {CSV_ENABLED && <Chip on={everyone} onToggle={() => setEveryone((v) => !v)} label="People with nothing outstanding" hint="Off: only people with unanswered days in this period." />}
        {!who && <Chip on={leavers} onToggle={() => setLeavers((v) => !v)} label="People who have left" hint="Off: leavers are never asked, so they are left out." />}
        {!who && <Chip on={group} onToggle={() => setGroup((v) => !v)} label="Group by department" hint="On: people are listed under their department. Off: one plain list with no departments." />}
        {!who && <Chip on={dates} onToggle={() => setDates((v) => !v)} align="end" label="The dates" hint="Adds the dates of the days not answered after each name. Off keeps the message short." />}
        {who && <span className="text-[13px]" style={{ color: C.text2 }}>This report lists the person&apos;s days one by one.</span>}
      </div>

      <div className="mt-6">
        {error ? (
          <div role="alert" className="rounded-xl px-4 py-3 flex items-center justify-between gap-4 text-[13px]" style={{ background: C.badSoft, color: C.bad }}>
            <span>Could not load the HRBP list. {error}</span>
            <Button variant="outline" style={{ minHeight: 36 }} onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </div>
        ) : !dir ? (
          // Rows the size of the real ones, so the dialog does not jump when the list lands.
          <div role="status" aria-label="Loading HRBPs">
            <Bone w={180} h={13} className="mb-3" />
            <ul style={{ borderTop: `1px solid ${C.border}` }}>
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-4 py-4" style={{ borderBottom: `1px solid ${C.border}`, minHeight: 80 }}>
                  <div className="flex-1"><Bone w={150} h={16} /><Bone w={240} h={12} className="mt-2" /></div>
                  <Bone w={96} h={26} className="!rounded-full" /><Bone w={84} h={40} className="!rounded-[10px]" /><Bone w={96} h={40} className="!rounded-[10px]" />
                </li>
              ))}
            </ul>
          </div>
        ) : all.length === 0 ? (
          <p className="text-[14px]" style={{ color: C.text2 }}>{cover === "pending" ? "Nobody has unanswered days in this period and scope. Nothing to send." : "No attendance in this period and scope. Nothing to send."}</p>
        ) : (
          <>
            <p className="text-[13px] mb-3" style={{ color: C.text2 }}>
              {who ? `${whoName} · ${plural(unanswered, "unanswered day")}` : `${plural(all.length, "person", "people")} · ${plural(unanswered, "unanswered day")}`}
            </p>
            <ul style={{ borderTop: `1px solid ${C.border}` }}>
              {!byHrbp ? (
                <Row title={who ? whoName : "Everyone"} pill={who ? "1 person" : plural(all.length, "person", "people")}
                  sub={who ? (cover === "full" ? "Every day in this period" : "The days not answered") : split === "none" ? "All HRBPs in one message" : ""}
                  onDownload={CSV_ENABLED ? () => download(`${stem}.csv`, all, hrbpName) : undefined}
                  onSlack={() => void send("all", [toReport(who ? whoName : "Everyone", who ? "person" : "all", all)])} busy={sending === "all"} locked={busy} />
              ) : groups.map((g) => (
                <Row key={g.id || "none"} title={g.label} pill={plural(g.lines.length, "person", "people")} sub={g.id === NO_HRBP ? "Teams with no partner assigned" : "Their people, ready to forward"}
                  onDownload={CSV_ENABLED ? () => download(`${stem}-${slug(g.label)}.csv`, g.lines, hrbpName) : undefined}
                  onSlack={() => void send(g.id || "none", [toReport(g.label, "hrbp", g.lines)])} busy={sending === (g.id || "none")} locked={busy} />
              ))}
            </ul>
            {byHrbp && groups.length > 1 && (
              <div className="mt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl px-4 py-3" style={{ background: C.inset }}>
                {/* The text gives way, not the button: it stays on the right and only stacks on a narrow screen. */}
                <span className="text-[13px] min-w-0 sm:flex-1" style={{ color: C.text2 }}>One message per HRBP, {namedCount} in all{hasNoHrbp ? ", and one for people with no HRBP on file" : ""}.</span>
                <Button disabled={busy} aria-busy={sending === "hrbps"}
                  onClick={() => void send("hrbps", groups.map((g) => toReport(g.label, "hrbp", g.lines)))} className="!min-h-[40px] !px-4 !text-[13px] min-w-[200px] whitespace-nowrap shrink-0">
                  {sending === "hrbps" ? <Spinner /> : <Send size={14} />} {sending === "hrbps" ? "Sending" : "Send all to my Slack"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Row({ title, sub, pill, onDownload, onSlack, busy, locked }: { title: string; sub: string; pill: string; onDownload?: () => void; onSlack: () => void; busy: boolean; locked: boolean }) {
  return (
    <li className="flex items-center gap-4 py-4" style={{ borderBottom: `1px solid ${C.border}` }}>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold truncate">{title}</div>
        {sub && <div className="text-[12px] mt-1" style={{ color: C.muted }}>{sub}</div>}
      </div>
      <Pill color={C.text2} bg={C.inset}>{pill}</Pill>
      {onDownload && <Button variant="outline" onClick={onDownload} className="!min-h-[40px] !px-4 !text-[13px]"><Download size={14} /> CSV</Button>}
      <Tooltip label="Sends this report to you on Slack. Nothing goes to the HRBP." side="top" align="end" width={210}>
        {/* A fixed width, and the spinner takes the icon's place, so sending does not shift the row. */}
        <Button variant="outline" onClick={onSlack} disabled={locked} aria-busy={busy} className="!min-h-[40px] !px-4 !text-[13px] w-[142px] whitespace-nowrap">
          {busy ? <Spinner /> : <Send size={14} />} {busy ? "Sending" : "Send to me"}
        </Button>
      </Tooltip>
    </li>
  );
}

/** Pick one of a few, each explained. The border is the same width selected or not, so choosing never moves anything. */
function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; title: string; hint: string }[] }) {
  return (
    <div className="mb-5">
      <div className="text-[13px] mb-2" style={{ color: C.muted }} id={`choice-${label}`}>{label}</div>
      <div role="radiogroup" aria-labelledby={`choice-${label}`} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
              className={`text-left rounded-xl px-4 py-3 transition-colors ${focusRing}`}
              style={{ background: on ? C.selected : C.surface, border: `1.5px solid ${on ? C.primary : C.border}` }}>
              <span className="block text-[14px] font-semibold" style={{ color: on ? C.primary : C.text }}>{o.title}</span>
              <span className="block text-[12px] mt-0.5 leading-snug" style={{ color: C.muted }}>{o.hint}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Chip({ on, onToggle, label, hint, align }: { on: boolean; onToggle: () => void; label: string; hint: string; align?: "center" | "end" }) {
  return (
    <Tooltip label={hint} side="bottom" align={align} width={240}>
      {/* Same weight, padding and border selected or not: only the colours change, so toggling never moves the label. */}
      <button type="button" role="checkbox" aria-checked={on} onClick={onToggle}
        className={`inline-flex items-center h-8 px-3.5 rounded-full text-[13px] font-medium transition-colors ${focusRing}`}
        style={{ background: on ? C.primary : C.surface, border: `1px solid ${on ? C.primary : C.border}`, color: on ? "#FFFFFF" : C.text2 }}>
        {label}
      </button>
    </Tooltip>
  );
}

/** The same spinner the Button draws, for where it has to stand in for an icon. */
function Spinner() {
  return <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" aria-hidden />;
}
