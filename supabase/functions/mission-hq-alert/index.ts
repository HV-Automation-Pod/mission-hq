// ===========================================================================
// Lets the dashboard raise an alert in #automation-alerts.
//
// The dashboard holds no Slack tokens, on purpose: they are secrets of the
// functions. So when something the dashboard started goes wrong in a way the
// function it called could not report (it was not deployed, it timed out, the
// token was rejected), the dashboard asks THIS function to say so. It is
// separate from the one that failed so that one being down cannot hide the
// other.
//
// Best effort and never throws: see `alert` in _shared/slack.ts.
// ===========================================================================
import { denyUnlessScheduler } from "../_shared/auth.ts";
import { alert } from "../_shared/slack.ts";

Deno.serve(async (request) => {
  const denied = await denyUnlessScheduler(request);
  if (denied) return denied;

  let body: { title?: string; detail?: string; source?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad request body" }, { status: 400 });
  }
  const title = String(body.title || "").trim().slice(0, 200);
  if (!title) return Response.json({ ok: false, reason: "no title" }, { status: 400 });

  await alert(title, String(body.detail || "").slice(0, 1500), String(body.source || "dashboard").slice(0, 80));
  return Response.json({ ok: true });
});
