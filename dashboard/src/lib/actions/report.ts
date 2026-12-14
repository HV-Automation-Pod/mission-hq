"use server";

import { getViewer } from "@/lib/server/session";
import type { SlackReport, SlackReportRequest } from "@/lib/domain/report-types";
import { alertAdmins, attempt, invokeToken, type ActionResult } from "./shared";

/**
 * DM an attendance report to the person who asked for it.
 *
 * THE RECIPIENT COMES FROM THE SESSION, never from the request. Whatever the
 * browser sends, the report goes to the signed-in admin's own Slack account, so
 * this cannot be used to message somebody else as the bot. Any admin may send
 * one to themselves: it is the same data the screen already shows them.
 *
 * Slack formatting and the threading live in the edge function, because the
 * bot token is a Supabase secret the dashboard deliberately does not hold.
 */
const MAX_REPORTS = 10;
const MAX_PEOPLE = 3000;
const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);

function clean(report: SlackReport): SlackReport {
  return {
    title: clip(report.title, 120),
    kind: report.kind === "hrbp" ? "hrbp" : "all",
    breakdown: report.kind === "all"
      ? (report.breakdown ?? []).slice(0, 20).map((b) => ({ label: clip(b.label, 120), people: Number(b.people) || 0, days: Number(b.days) || 0 }))
      : undefined,
    people: (report.people ?? []).slice(0, MAX_PEOPLE).map((p) => ({
      name: clip(p.name, 120), department: clip(p.department, 160), hrbp: p.hrbp ? clip(p.hrbp, 120) : undefined,
      days: Math.max(0, Math.round(Number(p.days) || 0)), detail: clip(p.detail, 200),
    })),
  };
}

export async function sendReportToSlack(input: SlackReportRequest): Promise<ActionResult> {
  return attempt(async () => {
    const viewer = await getViewer();
    if (!viewer) throw new Error("Not signed in");
    if (viewer.role !== "admin") throw new Error("Admins only");
    if (!Array.isArray(input?.reports) || input.reports.length === 0 || input.reports.length > MAX_REPORTS) {
      throw new Error(`Choose between 1 and ${MAX_REPORTS} reports`);
    }

    const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!base) throw new Error("Supabase is not configured");

    // If the sender could not even answer (not deployed, refused, timed out) it
    // cannot have raised its own alert, so this is where one is raised. When it
    // did answer, it has already alerted for whatever went wrong.
    const SOURCE = "dashboard: send report to Slack";
    let response: Response;
    try {
      response = await fetch(`${base}/functions/v1/mission-hq-report`, {
        method: "POST",
        headers: { authorization: `Bearer ${await invokeToken()}`, "content-type": "application/json" },
        body: JSON.stringify({
          to_email: viewer.email,
          period: clip(input.period, 80),
          scope: clip(input.scope, 200),
            reports: input.reports.map(clean),
        }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : "request failed";
      await alertAdmins("Attendance report could not be sent", `The report sender could not be reached: ${why}`, SOURCE);
      throw new Error("The report sender could not be reached. The admins have been alerted.");
    }
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    const answered = !!result && typeof result === "object" && "ok" in result;
    if (!answered) {
      await alertAdmins("Attendance report could not be sent", `The report sender answered HTTP ${response.status}. It may not be deployed, or it refused the dashboard's token.`, SOURCE);
      throw new Error(`The report sender is not responding (HTTP ${response.status}). The admins have been alerted.`);
    }
    if (!response.ok && !result.results) throw new Error(String(result.reason || `Slack sender returned HTTP ${response.status}`));
    const sent = Number(result.sent ?? 0);
    if (sent === 0) throw new Error(String(result.reason || "Nothing was sent"));
    // Partly sent is reported as sent, with what failed, so the screen can say both.
    const failed = ((result.results as { title: string; ok: boolean; reason?: string }[]) ?? []).filter((r) => !r.ok);
    return { sent, failed: failed.map((f) => `${f.title}: ${f.reason ?? "failed"}`) };
  });
}
