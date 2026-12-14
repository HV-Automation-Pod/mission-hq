// ===========================================================================
// Send an attendance report to the person who asked for it, as a Slack DM.
//
// THE RECIPIENT IS THE SENDER AND NOBODY ELSE. The dashboard says whose
// address to use, taken from the signed-in session on the server; nothing the
// browser sends can redirect it. An HRBP only ever sees a report because an
// admin chose to forward it, which is the whole design: the admin reads it
// first.
//
// TRUST: like mission-hq-access, this takes `to_email` and the report contents
// on the word of its caller. The caller is the dashboard's server, which holds
// edge_invoke_key; anyone else holding that key could make the bot DM any
// address with any text. The key is therefore the whole boundary, as it is for
// every function here. The contents are what the signed-in admin can already
// see on screen, sent only to themselves.
//
// SHAPE: one message per report, with everything in it so it can be forwarded as
// it stands (more than one only if it outgrows Slack's limits). See render.ts.
// An "everyone" request is one report; "one per HRBP" is one report each.
//
// BEST EFFORT PER REPORT. A failure on the third HRBP does not unsend the
// first two; the response says which went and which did not, so the dashboard
// can show exactly that rather than a vague error.
// ===========================================================================
import { pg } from "../_shared/pg.ts";
import { denyUnlessScheduler } from "../_shared/auth.ts";
import { alert, slack } from "../_shared/slack.ts";
import { buildMessages, type Context, type Report } from "./render.ts";

type Body = {
  to_email: string;
  period: string;
  scope: string;
  dates?: boolean;
  group?: boolean;
  reports: Report[];
};

const MAX_REPORTS = 30;
const MAX_PEOPLE = 3000;
// Slack allows about one message a second per channel, and a DM is one channel.
const PAUSE_MS = 1100;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const FN = "mission-hq-report";

Deno.serve(async (request) => {
  const denied = await denyUnlessScheduler(request);
  if (denied) return denied;
  try {
    return await handle(request);
  } catch (err) {
    // Anything not handled below. The dashboard is told, and so are the admins.
    // The message can carry a PostgREST path with an email in it, so it goes to the
    // function logs and not into the alert channel.
    console.error("mission-hq-report failed", err);
    await alert("Attendance report was not sent", `Unexpected ${err instanceof Error ? err.name : "error"}. See this function's logs.`, FN);
    return Response.json({ ok: false, reason: "The report could not be sent" }, { status: 500 });
  }
});

async function handle(request: Request): Promise<Response> {

  const token = Deno.env.get("MISSION_HQ_SLACK_BOT_TOKEN");
  if (!token) {
    await alert("Attendance report not sent: no Slack bot token", "MISSION_HQ_SLACK_BOT_TOKEN is not set for this function.", FN);
    return Response.json({ ok: false, reason: "no bot token" }, { status: 500 });
  }

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad request body" }, { status: 400 });
  }

  const email = (body.to_email || "").trim().toLowerCase();
  if (!email) return Response.json({ ok: false, reason: "no recipient" }, { status: 400 });
  if (!Array.isArray(body.reports) || body.reports.length === 0 || body.reports.length > MAX_REPORTS) {
    return Response.json({ ok: false, reason: `send between 1 and ${MAX_REPORTS} reports` }, { status: 400 });
  }
  if (body.reports.some((r) => !Array.isArray(r.people) || r.people.length > MAX_PEOPLE)) {
    return Response.json({ ok: false, reason: "report is too large" }, { status: 400 });
  }

  // `slack_active`, not identity_links: DMing a deactivated account "succeeds"
  // for a message nobody can read.
  const links = await pg(
    `slack_active?select=slack_user_id&email=eq.${encodeURIComponent(email)}&limit=1`,
  ) as Array<{ slack_user_id: string }>;
  const userId = links?.[0]?.slack_user_id;
  // A precondition on the person's side, not a fault in the system: they are told, the engineers are not paged.
  if (!userId) return Response.json({ ok: false, reason: "no active Slack account for your address" });

  const ctx: Context = { period: String(body.period || ""), scope: String(body.scope || ""), dates: body.dates === true, group: body.group !== false };

  const results: { title: string; ok: boolean; messages?: number; reason?: string }[] = [];
  for (const report of body.reports) {
    try {
      // Top-level messages, not a thread: each is forwardable as it stands.
      let sent = 0;
      for (const message of buildMessages(report, ctx)) {
        if (sent > 0) await wait(PAUSE_MS);
        const posted = await slack("chat.postMessage", token, { channel: userId, text: message.text, blocks: message.blocks, unfurl_links: false });
        if (!posted.ok) throw new Error(posted.error || "chat.postMessage failed");
        sent++;
      }
      results.push({ title: report.title, ok: true, messages: sent });
    } catch (err) {
      results.push({ title: report.title, ok: false, reason: err instanceof Error ? err.message : "failed" });
    }
    if (report !== body.reports[body.reports.length - 1]) await wait(PAUSE_MS);
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    // Counts and Slack's own error codes only: the report titles are people's names.
    const reasons = [...new Set(failed.map((f) => f.reason ?? "failed"))].join(", ");
    await alert(
      failed.length === results.length ? "Attendance report was not sent" : "Attendance report only partly sent",
      `${failed.length} of ${results.length} reports failed: ${reasons}`,
      FN,
    );
  }
  return Response.json({ ok: failed.length === 0, sent: results.length - failed.length, results, reason: failed[0]?.reason });
}
