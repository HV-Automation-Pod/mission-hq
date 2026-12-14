// ===========================================================================
// How an attendance report looks in Slack.
//
// MADE TO BE FORWARDED. The admin who receives this sends it on to an HRBP, who
// follows up with the people in it. So everything the HRBP needs is in the
// message itself, and it is NOT split into a parent and a thread: forwarding a
// message in Slack forwards that message only.
//
// LAYOUT: a header, a 2x2 summary grid, a one-line-per-department overview, then
// everyone listed under their department. All of it is plain, always-visible
// blocks. Collapsible containers were tried and dropped: they did not behave the
// same in every Slack client, and a message that hides its data until something
// is clicked is a poor thing to forward.
//
// One report is one message when it fits. Slack allows 50 blocks per message and
// 3000 characters per section, so past that it continues in further top-level
// messages, each headed with its place ("2 of 3") and each forwardable on its own.
//
// Grouped by department: it is how an HRBP thinks about "their" people, and the
// dashboard has no reporting-manager data to group by.
// ===========================================================================

export type ReportPerson = {
  name: string;
  /** Comma-separated, as Zoho keeps it ("People & Culture, FLG"): the person belongs to each. */
  department: string;
  /** The HRBPs who look after this person. More than one is possible; an everyone report lists them under each. */
  hrbps: string[];
  days: number;
  /** Already worded: "3, 4 and 5 December", or "Sep: 12 · Oct: 21". */
  detail: string;
};

export type Report = {
  /** "Everyone", or the HRBP's name. */
  title: string;
  kind: "all" | "hrbp";
  people: ReportPerson[];
};

export type Context = { period: string; scope: string };
export type Posted = { text: string; blocks: unknown[] };

const NO_DEPARTMENT = "No department on file";
const NO_HRBP = "No HRBP on file";
const SECTION_MAX = 2800;     // Slack allows 3000; leave room
const BLOCKS_MAX = 46;        // Slack allows 50 per message

/**
 * Slack reads <, > and & as markup, which would turn a name into a mention or a
 * link. Its formatting characters (* _ ~ `) have no escape, so they are dropped:
 * a stray one in a name would bold or strike through the rest of the line.
 */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[*_~`]/g, "");

/** A department list as separate departments, as the dashboard itself splits it. */
const departmentsOf = (p: ReportPerson) => {
  const list = p.department.split(",").map((d) => d.trim()).filter(Boolean);
  return list.length ? list : [NO_DEPARTMENT];
};
// `?? []`: a caller on an older payload (a single `hrbp`) must get a sensible message, not a 500.
const hrbpsOf = (p: ReportPerson) => ((p.hrbps ?? []).length ? p.hrbps : [NO_HRBP]);

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const count = (people: number, days: number) => `${plural(people, "person", "people")} · ${plural(days, "day")}`;

type DeptGroup = { department: string; people: ReportPerson[]; days: number };

function byDepartment(people: ReportPerson[]): DeptGroup[] {
  const map = new Map<string, ReportPerson[]>();
  for (const p of people) {
    for (const key of departmentsOf(p)) map.set(key, [...(map.get(key) ?? []), p]);
  }
  return [...map.entries()]
    .map(([department, ps]) => ({
      department,
      people: [...ps].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
      days: ps.reduce((n, p) => n + p.days, 0),
    }))
    // Most outstanding first, with "no department" last: it needs somebody to find an owner.
    .sort((a, b) => Number(a.department === NO_DEPARTMENT) - Number(b.department === NO_DEPARTMENT) || b.days - a.days || a.department.localeCompare(b.department));
}

const row = (p: ReportPerson) => `\u2022 *${esc(p.name)}*: ${p.days} ${p.days === 1 ? "day" : "days"} (${esc(p.detail)})`;

/** One department's heading and people as text, split where it would pass a section's limit. */
function departmentUnits(g: DeptGroup): string[] {
  const head = `*${esc(g.department)}* \u00b7 ${count(g.people.length, g.days)}`;
  const out: string[] = [];
  let cur = head;
  for (const p of g.people) {
    const line = row(p);
    if (cur.length + line.length + 1 > SECTION_MAX) { out.push(cur); cur = `*${esc(g.department)}* (continued)`; }
    cur += `\n${line}`;
  }
  out.push(cur);
  return out;
}

/** Fold texts together up to the character limit, so a few small ones share one block. */
function pack(parts: string[], sep = "\n\n"): string[] {
  const out: string[] = [];
  let cur = "";
  for (const u of parts) {
    if (cur && cur.length + u.length + sep.length > SECTION_MAX) { out.push(cur); cur = ""; }
    cur += (cur ? sep : "") + u;
  }
  if (cur) out.push(cur);
  return out;
}

/** People under each of their HRBPs (a person with two is under both), "no HRBP" last. */
function byHrbp(people: ReportPerson[]): [string, ReportPerson[]][] {
  const by = new Map<string, ReportPerson[]>();
  for (const p of people) for (const key of hrbpsOf(p)) by.set(key, [...(by.get(key) ?? []), p]);
  return [...by.entries()].sort((a, b) => Number(a[0] === NO_HRBP) - Number(b[0] === NO_HRBP) || a[0].localeCompare(b[0]));
}

/** What the overview lists: a line per department, or per HRBP in an everyone report. */
function overviewLines(report: Report): string[] {
  if (report.kind === "hrbp") {
    return byDepartment(report.people).map((g) => `\u2022 *${esc(g.department)}*: ${count(g.people.length, g.days)}`);
  }
  return byHrbp(report.people)
    .map(([hrbp, ps]) => `\u2022 *${esc(hrbp)}*: ${count(ps.length, ps.reduce((n, p) => n + p.days, 0))}`);
}

/** Everyone, under their department (and, in an everyone report, under their HRBP first). */
function detailUnits(report: Report): string[] {
  if (report.kind === "hrbp") return byDepartment(report.people).flatMap(departmentUnits);
  return byHrbp(report.people)
    .flatMap(([hrbp, ps]) => [`:busts_in_silhouette: *HRBP: ${esc(hrbp)}*`, ...byDepartment(ps).flatMap(departmentUnits)]);
}

/** The report as one or more top-level messages, each forwardable on its own. */
export function buildMessages(report: Report, ctx: Context): Posted[] {
  const people = report.people.length;
  const days = report.people.reduce((n, p) => n + p.days, 0);
  const departments = new Set(report.people.flatMap(departmentsOf)).size;
  const hrbps = new Set(report.people.flatMap(hrbpsOf)).size;
  const worst = [...report.people].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name))[0];

  const overview = pack(overviewLines(report), "\n");
  const details = pack(detailUnits(report));

  // Header blocks differ for the first message; the rest only carry a header, a period line and a footer.
  const FIRST = 5 + overview.length + 1; // header, period, summary, intro, "By ..." label, overview sections, divider
  const REST = 3;
  const pages: string[][] = [];
  let cur: string[] = [];
  let used = FIRST;
  for (const text of details) {
    if (cur.length && used + 2 > BLOCKS_MAX) { pages.push(cur); cur = []; used = REST; }
    cur.push(text); used += 2; // a section and the divider before it
  }
  pages.push(cur);

  const base = report.kind === "hrbp" ? `Attendance report \u00b7 ${report.title}` : "Attendance report \u00b7 Everyone";

  return pages.map((page, i) => {
    const headline = pages.length > 1 ? `${base} (${i + 1} of ${pages.length})` : base;
    const blocks: unknown[] = [
      { type: "header", text: { type: "plain_text", text: headline.slice(0, 150) } },
      { type: "section", text: { type: "mrkdwn", text: `*${esc(ctx.period)}* \u00b7 ${esc(ctx.scope)}` } },
    ];

    if (i === 0) {
      if (people === 0) {
        blocks.push({ type: "section", text: { type: "mrkdwn", text: "Nobody has unanswered days in this period and scope. Nothing to follow up." } });
      } else {
        blocks.push({
          type: "section",
          fields: [
            { type: "mrkdwn", text: `*People to follow up*\n${people.toLocaleString("en-IN")}` },
            { type: "mrkdwn", text: `*Unanswered days*\n${days.toLocaleString("en-IN")}` },
            report.kind === "all"
              ? { type: "mrkdwn", text: `*HRBPs*\n${hrbps.toLocaleString("en-IN")}` }
              : { type: "mrkdwn", text: `*Departments*\n${departments.toLocaleString("en-IN")}` },
            { type: "mrkdwn", text: `*Most outstanding*\n${esc(worst.name)} \u00b7 ${worst.days} ${worst.days === 1 ? "day" : "days"}` },
          ],
        });
        blocks.push({
          type: "section",
          text: {
            type: "mrkdwn",
            text: report.kind === "hrbp"
              ? "Please follow up with these people on their unanswered attendance check-ins. Everyone is listed by department below."
              : "Unanswered attendance check-ins, by HRBP. Everyone is listed below.",
          },
        });
        blocks.push({ type: "section", text: { type: "mrkdwn", text: report.kind === "hrbp" ? "*Overview by department*" : "*Overview by HRBP*" } });
        for (const text of overview) blocks.push({ type: "section", text: { type: "mrkdwn", text } });
        // Rows can add up to more than the headline when somebody is under two of them; say so once.
        const shared = report.kind === "hrbp" ? report.people.some((p) => departmentsOf(p).length > 1) : report.people.some((p) => hrbpsOf(p).length > 1);
        if (shared) {
          blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `People in more than one ${report.kind === "hrbp" ? "department" : "HRBP's team"} are listed under each, so these rows can add up to more than the totals above.` }] });
        }
      }
    }

    for (const text of page) {
      blocks.push({ type: "divider" });
      blocks.push({ type: "section", text: { type: "mrkdwn", text } });
    }
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "Sent from the MissionHQ dashboard" }] });

    const fallback = people === 0
      ? `${headline}: ${ctx.period}. Nothing to follow up.`
      : `${headline}: ${ctx.period}. ${plural(people, "person", "people")} with ${plural(days, "unanswered day")}, across ${plural(departments, "department")}.`;
    return { text: fallback, blocks };
  });
}
