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
const MAX_REPORTS = 30;
const MAX_PEOPLE = 3000;
const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);

function clean(report: SlackReport): SlackReport {
  return {
    title: clip(report.title, 120),
    kind: report.kind === "hrbp" || report.kind === "person" ? report.kind : "all",
    people: (report.people ?? []).slice(0, MAX_PEOPLE).map((p) => ({
      name: clip(p.name, 120), department: clip(p.department, 160), hrbps: (p.hrbps ?? []).slice(0, 5).map((h) => clip(h, 120)),
      days: Math.max(0, Math.round(Number(p.days) || 0)), detail: clip(p.detail, 200),
      ...(p.summary ? { summary: clip(p.summary, 200) } : {}),
      ...(Array.isArray(p.journey) ? { journey: p.journey.slice(0, 400).map((j) => clip(j, 80)) } : {}),
      ...(Array.isArray(p.journeyMonths) ? { journeyMonths: p.journeyMonths.slice(0, 40).map((m) => ({
        label: clip(m.label, 60), summary: clip(m.summary, 140), lines: (m.lines ?? []).slice(0, 40).map((j) => clip(j, 80)),
      })) } : {}),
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

    // The report function answers every request it runs with a `results` list or a
    // `reason`. Anything without either (not deployed, a refused token, a gateway
    // error) never reached its code, so it cannot have raised an alert itself.
    const SOURCE = "dashboard: send report to Slack";
    const token = await invokeToken();
    let response: Response;
    try {
      response = await fetch(`${base}/functions/v1/mission-hq-report`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          to_email: viewer.email,
          period: clip(input.period, 80),
          scope: clip(input.scope, 200),
          dates: input.dates === true,
          group: input.group !== false,
          reports: input.reports.map(clean),
        }),
        signal: AbortSignal.timeout(150_000),
      });
    } catch (error) {
      // The function carries on posting after we stop waiting, so this is not a failure to report:
      // a retry would send everything twice.
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new Error("Slack is taking longer than expected. Some messages may already have arrived, so check your Slack before sending again.");
      }
      const alerted = await alertAdmins("Attendance report could not be sent", "The report sender could not be reached (network error).", SOURCE);
      throw new Error(`The report sender could not be reached.${alerted ? " The admins have been alerted." : ""}`);
    }
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    const ran = !!result && typeof result === "object" && (Array.isArray(result.results) || typeof result.reason === "string");
    if (!ran) {
      const alerted = await alertAdmins(
        "Attendance report could not be sent",
        `The report sender answered HTTP ${response.status} without running. It may not be deployed, or it refused the dashboard's token.`,
        SOURCE,
      );
      // A refused token is a configuration fault, and the alert function takes the same token, so it cannot help.
      if (response.status === 401 || response.status === 403) {
        throw new Error(`The report sender refused the dashboard's token (HTTP ${response.status}). Check that settings.edge_invoke_key is current.${alerted ? " The admins have been alerted." : ""}`);
      }
      throw new Error(`The report sender is not responding (HTTP ${response.status}).${alerted ? " The admins have been alerted." : " Check that it is deployed."}`);
    }
    if (!response.ok && !result.results) throw new Error(String(result.reason || `Slack sender returned HTTP ${response.status}`));
    const sent = Number(result.sent ?? 0);
    if (sent === 0) throw new Error(String(result.reason || "Nothing was sent"));
    // Partly sent is reported as sent, with what failed, so the screen can say both.
    const failed = ((result.results as { title: string; ok: boolean; reason?: string }[]) ?? []).filter((r) => !r.ok);
    return { sent, failed: failed.map((f) => `${f.title}: ${f.reason ?? "failed"}`) };
  });
}
