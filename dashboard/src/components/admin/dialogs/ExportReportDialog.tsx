"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, Send } from "lucide-react";
import { C, Bone, Button, ModalHeader, Pill, Tooltip, focusRing } from "@/components/ui";
import { fetchReportDirectory, peekReportDirectory, type ReportDirectory } from "@/lib/api/admin";
import { sendReportToSlack } from "@/lib/actions/report";
import type { SlackReport } from "@/lib/domain/report-types";
import { ALL, formatDays, plural } from "@/lib/domain/analytics";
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

type Line = { hrbpIds: string[]; cells: (string | number)[]; department: string; name: string; days: string[] };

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

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report";

export function ExportReportDialog({ onClose }: { onClose: () => void }) {
  const { route, notify } = useAdmin();
  // Opened from Needs attention, so it starts where that page does: everything outstanding.
  const scope = useScope(undefined, { allByDefault: true });
  const { period } = scope;
  const [dir, setDir] = useState<ReportDirectory | null>(() => peekReportDirectory());
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [everyone, setEveryone] = useState(false);
  const [leavers, setLeavers] = useState(false);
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

  const all = useMemo<Line[]>(() => {
    if (!dir) return [];
    return scope.rows.flatMap((r) => {
      // Leavers are not asked, so they are left out unless asked for.
      const left = r.left;
      if (left && !leavers) return [];
      const days = r.missing.filter((d) => d >= period.from && d <= period.to);
      if (!(CSV_ENABLED && everyone) && days.length === 0) return [];
      const info = dir.byEmail[r.employee.email.toLowerCase()];
      return [{
        hrbpIds: info?.hrbps ?? [],
        department: r.employee.department || "",
        name: left ? `${r.name} (left)` : r.name,
        days,
        cells: [
          left ? `${r.name} (left)` : r.name, r.employee.email, r.person?.emp_id ?? "", r.employee.department || "", r.site,
          days.length, formatDays(days), r.score.prompted, r.score.pct ?? "",
        ],
      }];
    });
  }, [dir, scope.rows, period.from, period.to, everyone, leavers]);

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

  // The Slack message is for following up, so only people who owe an answer are in it, even if the file would list everyone.
  const toReport = (title: string, kind: "all" | "hrbp", lines: Line[]): SlackReport => ({
    title, kind,
    people: lines.filter((l) => l.days.length > 0).map((l) => ({
      name: l.name, department: l.department, hrbps: l.hrbpIds.map((id) => hrbpLabel(id)), days: l.days.length, detail: detailOf(l.days),
    })),
  });

  const send = async (key: string, reports: SlackReport[]) => {
    setSending(key); setSlackNote(null);
    const result = await sendReportToSlack({ period: period.label, scope: filters, reports });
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
  const hrbpGroups = groups.filter((g) => g.lines.some((l) => l.days.length > 0));
  const namedCount = hrbpGroups.filter((g) => g.id !== NO_HRBP).length;
  const hasNoHrbp = hrbpGroups.some((g) => g.id === NO_HRBP);

  const unanswered = all.reduce((n, l) => n + l.days.length, 0);
  const stem = `attendance-${period.from}_to_${period.to}`;
  const filters = [route.dept !== ALL && route.dept, route.site !== ALL && route.site].filter(Boolean).join(" · ") || "All departments and locations";

  return (
    <div>
      <ModalHeader eyebrow="SEND TO SLACK" title="Attendance report" onClose={onClose} />

      {slackNote && (
        <p ref={noteRef} role={slackNote.tone === "error" ? "alert" : "status"} className="mb-5 rounded-xl px-4 py-3 text-[13px]"
          style={{ background: slackNote.tone === "error" ? C.badSoft : C.officeSoft, color: slackNote.tone === "error" ? C.bad : C.office }}>{slackNote.text}</p>
      )}

      {/* The page's own filters, so the report can be adjusted without closing this. */}
      <FilterBar scope={scope} compact />

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-[13px]" style={{ color: C.muted }}>Also include</span>
        {CSV_ENABLED && <Chip on={everyone} onToggle={() => setEveryone((v) => !v)} label="People with nothing outstanding" hint="Off: only people with unanswered days in this period." />}
        <Chip on={leavers} onToggle={() => setLeavers((v) => !v)} label="People who have left" hint="Off: leavers are never asked, so they are left out." />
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
              {[0, 1, 2, 3, 4].map((i) => (
                <li key={i} className="flex items-center gap-4 py-4" style={{ borderBottom: `1px solid ${C.border}`, minHeight: 80 }}>
                  <div className="flex-1"><Bone w={150} h={16} /><Bone w={240} h={12} className="mt-2" /></div>
                  <Bone w={96} h={26} className="!rounded-full" /><Bone w={84} h={40} className="!rounded-[10px]" /><Bone w={96} h={40} className="!rounded-[10px]" />
                </li>
              ))}
            </ul>
          </div>
        ) : all.length === 0 ? (
          <p className="text-[14px]" style={{ color: C.text2 }}>Nobody has unanswered days in this period and scope. Nothing to export.</p>
        ) : (
          <>
            <p className="text-[13px] mb-3" style={{ color: C.text2 }}>{plural(all.length, "person", "people")} · {plural(unanswered, "unanswered day")}</p>
            <ul style={{ borderTop: `1px solid ${C.border}` }}>
              <Row title="Everyone" sub="All HRBPs in one message" count={all.length} onDownload={CSV_ENABLED ? () => download(`${stem}.csv`, all, hrbpName) : undefined}
                onSlack={() => void send("all", [toReport("Everyone", "all", all)])} busy={sending === "all"} locked={sending !== null} />
              {groups.map((g) => (
                <Row key={g.id || "none"} title={g.label} sub={g.id === NO_HRBP ? "Teams with no partner assigned" : "Their people, ready to forward"} count={g.lines.length}
                  onDownload={CSV_ENABLED ? () => download(`${stem}-${slug(g.label)}.csv`, g.lines, hrbpName) : undefined}
                  onSlack={() => void send(g.id || "none", [toReport(g.label, "hrbp", g.lines)])} busy={sending === (g.id || "none")} locked={sending !== null} />
              ))}
            </ul>
            {hrbpGroups.length > 1 && (
              <div className="mt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl px-4 py-3" style={{ background: C.inset }}>
                {/* The text gives way, not the button: it stays on the right and only stacks on a narrow screen. */}
                <span className="text-[13px] min-w-0 sm:flex-1" style={{ color: C.text2 }}>One message per HRBP, {namedCount} in all{hasNoHrbp ? ", and one for people with no HRBP on file" : ""}.</span>
                <Button disabled={sending !== null} aria-busy={sending === "hrbps"}
                  onClick={() => void send("hrbps", hrbpGroups.map((g) => toReport(g.label, "hrbp", g.lines)))} className="!min-h-[40px] !px-4 !text-[13px] min-w-[200px] whitespace-nowrap shrink-0">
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

function Row({ title, sub, count, onDownload, onSlack, busy, locked }: { title: string; sub: string; count: number; onDownload?: () => void; onSlack: () => void; busy: boolean; locked: boolean }) {
  return (
    <li className="flex items-center gap-4 py-4" style={{ borderBottom: `1px solid ${C.border}` }}>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold truncate">{title}</div>
        <div className="text-[12px] mt-1" style={{ color: C.muted }}>{sub}</div>
      </div>
      <Pill color={C.text2} bg={C.inset}>{plural(count, "person", "people")}</Pill>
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

function Chip({ on, onToggle, label, hint }: { on: boolean; onToggle: () => void; label: string; hint: string }) {
  return (
    <Tooltip label={hint} side="bottom">
      <button type="button" role="checkbox" aria-checked={on} onClick={onToggle}
        className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[13px] transition-colors ${focusRing}`}
        style={{ background: on ? C.selected : C.surface, border: `1px solid ${on ? C.primary : C.border}`, color: on ? C.primary : C.text2, fontWeight: on ? 600 : 400 }}>
        <span aria-hidden className="w-3.5 flex-shrink-0">{on ? <Check size={13} /> : null}</span>{label}
      </button>
    </Tooltip>
  );
}

/** The same spinner the Button draws, for where it has to stand in for an icon. */
function Spinner() {
  return <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" aria-hidden />;
}
