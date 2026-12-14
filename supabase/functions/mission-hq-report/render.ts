// ===========================================================================
// How an attendance report looks in Slack.
//
// MADE TO BE FORWARDED. The admin who receives this sends it on to an HRBP, who
// follows up with the people in it. So everything the HRBP needs is in the
// message itself, and it is NOT split into a parent and a thread: forwarding a
// message in Slack forwards that message only.
//
// LAYOUT: deliberately short. A header, the period, one totals line, then one line
// per person: name, department(s), days. An earlier version added a summary grid,
// an overview and the dates for each person; the people who forward these found
// it too long to read in Slack, so it is only the list. The exact dates stay in
// the dashboard. All plain, always-visible blocks (collapsibles were tried and
// dropped: they behave differently across Slack clients).
//
// One report is one message when it fits. Slack allows 50 blocks per message and
// 3000 characters per section, so past that it continues in further top-level
// messages, each headed with its place ("2 of 3") and each forwardable on its own.
//
// An HRBP report is one list, most outstanding first. An everyone report is the
// same list under each HRBP, since the admin forwards each HRBP their own part.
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
  /** Full attendance: how the days split, already worded ("Office 12 · Home 3 · Not answered 2"). Replaces the day count when present. */
  summary?: string;
  /** One person's report: a line per day, already worded ("Mon 8 Dec · Office"). */
  journey?: string[];
  /** The same days by month, newest first, for the collapsible layout: a title ("December 2026"), that month's totals, and its lines. */
  journeyMonths?: { label: string; summary: string; lines: string[] }[];
};

export type Report = {
  /** "Everyone", or the HRBP's name. */
  title: string;
  kind: "all" | "hrbp" | "person";
  people: ReportPerson[];
};

export type Context = { period: string; scope: string; /** Add the dates after each person's count. Off by default: the list is shorter without them. */ dates?: boolean; /** List people under their department (the default). Off: one plain list with no departments. */ group?: boolean };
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

/** One person's line. Their department is the heading above it (or left out), so it is not repeated here. */
const row = (p: ReportPerson, dates: boolean) =>
  p.summary
    ? `\u2022 *${esc(p.name)}* \u00b7 ${esc(p.summary)}${dates && p.detail ? ` (not answered: ${esc(p.detail)})` : ""}`
    : `\u2022 *${esc(p.name)}* \u00b7 ${p.days} ${p.days === 1 ? "day" : "days"}${dates && p.detail ? ` (${esc(p.detail)})` : ""}`;

/** One person's days as text, split where it would pass a section's limit. */
function journeyUnits(p: ReportPerson): string[] {
  const lines = (p.journey ?? []).map((j) => `\u2022 ${esc(j)}`);
  if (!lines.length) return ["No days to show in this period."];
  const out: string[] = [];
  let cur = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > SECTION_MAX) { out.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line;
  }
  out.push(cur);
  return out;
}

const byDays = (people: ReportPerson[]) => [...people].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));

/** People under each of their HRBPs (a person with two is under both), "no HRBP" last. */
function byHrbp(people: ReportPerson[]): [string, ReportPerson[]][] {
  const by = new Map<string, ReportPerson[]>();
  for (const p of people) for (const key of hrbpsOf(p)) by.set(key, [...(by.get(key) ?? []), p]);
  return [...by.entries()].sort((a, b) => Number(a[0] === NO_HRBP) - Number(b[0] === NO_HRBP) || a[0].localeCompare(b[0]));
}

/** Lines under a heading as text, split where they would pass a section's limit. */
function chunk(heading: string | null, lines: string[]): string[] {
  const out: string[] = [];
  let cur = heading ?? "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > SECTION_MAX) { out.push(cur); cur = heading ? `${heading} (continued)` : ""; }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur) out.push(cur);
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

/** People under each of their departments (a person in two is under both), "no department" last. */
function byDepartment(people: ReportPerson[]): { department: string; people: ReportPerson[]; days: number }[] {
  const map = new Map<string, ReportPerson[]>();
  for (const p of people) for (const key of departmentsOf(p)) map.set(key, [...(map.get(key) ?? []), p]);
  return [...map.entries()]
    .map(([department, ps]) => ({ department, people: byDays(ps), days: ps.reduce((n, p) => n + p.days, 0) }))
    .sort((a, b) => Number(a.department === NO_DEPARTMENT) - Number(b.department === NO_DEPARTMENT) || b.days - a.days || a.department.localeCompare(b.department));
}

/** One list of people: under a heading per department, or plain. Returns texts ready to pack. */
function listUnits(people: ReportPerson[], dates: boolean, group: boolean): string[] {
  if (!group) return chunk(null, byDays(people).map((p) => row(p, dates)));
  return byDepartment(people).flatMap((g) => chunk(`*${esc(g.department)}* \u00b7 ${count(g.people.length, g.days)}`, g.people.map((p) => row(p, dates))));
}

/** Everyone, as one list (an HRBP's report) or one list per HRBP (an everyone report). */
function listBlocks(report: Report, dates: boolean, group: boolean): string[] {
  if (report.kind === "person") return report.people[0] ? journeyUnits(report.people[0]) : [];
  if (report.kind === "hrbp") return pack(listUnits(report.people, dates, group));
  return pack(byHrbp(report.people).flatMap(([hrbp, ps]) => [
    `:busts_in_silhouette: *HRBP: ${esc(hrbp)}* \u00b7 ${count(ps.length, ps.reduce((n, p) => n + p.days, 0))}`,
    ...listUnits(ps, dates, group),
  ]));
}

/** Who the person is and how their days add up, above their day-by-day list. */
function personHead(p: ReportPerson): string {
  const hrbps = hrbpsOf(p).join(", ");
  const total = p.summary ?? `${p.days} unanswered ${p.days === 1 ? "day" : "days"}`;
  return `*${esc(departmentsOf(p).join(", "))}* \u00b7 HRBP: ${esc(hrbps)}\n${esc(total)}`;
}

/**
 * One person's report as a single message: a collapsible section per month, newest first, the latest one open.
 * The month's totals sit in its title, so the whole picture reads without opening anything.
 */
function personWithMonths(report: Report, ctx: Context): Posted {
  const p = report.people[0];
  const months = p.journeyMonths ?? [];
  const headline = `Attendance report \u00b7 ${report.title}`;
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: headline.slice(0, 150) } },
    { type: "section", text: { type: "mrkdwn", text: `*${esc(ctx.period)}* \u00b7 ${esc(ctx.scope)}` } },
    { type: "section", text: { type: "mrkdwn", text: personHead(p) } },
  ];
  months.forEach((m, i) => {
    const sections = chunk(null, m.lines.map((l) => `\u2022 ${esc(l)}`));
    blocks.push({
      type: "container",
      title: { type: "plain_text", text: m.label.slice(0, 150) },
      subtitle: { type: "plain_text", text: m.summary.slice(0, 150) },
      is_collapsible: true,
      default_collapsed: i > 0,
      child_blocks: (sections.length ? sections : ["No days to show."]).slice(0, 10).map((text) => ({ type: "section", text: { type: "mrkdwn", text } })),
    });
  });
  if (!months.length) blocks.push({ type: "section", text: { type: "mrkdwn", text: "No days to show in this period." } });
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "Sent from the MissionHQ dashboard" }] });
  return { text: `${headline}: ${ctx.period}. ${p.summary ?? plural(p.days, "unanswered day")}.`, blocks: blocks.slice(0, 50) };
}

/** The report as one or more top-level messages, each forwardable on its own. */
export function buildMessages(report: Report, ctx: Context): Posted[] {
  if (report.kind === "person" && report.people[0]?.journeyMonths?.length) return [personWithMonths(report, ctx)];
  const people = report.people.length;
  const days = report.people.reduce((n, p) => n + p.days, 0);
  const departments = new Set(report.people.flatMap(departmentsOf)).size;

  const group = ctx.group !== false;
  const lists = listBlocks(report, ctx.dates === true, group);

  // The first message carries a header, the period and the totals; the rest a header, the period and a footer.
  const FIRST = 3 + 1; // header, period, totals, footer
  const REST = 3;
  const pages: string[][] = [];
  let cur: string[] = [];
  let used = FIRST;
  for (const text of lists) {
    if (cur.length && used + 1 > BLOCKS_MAX) { pages.push(cur); cur = []; used = REST; }
    cur.push(text); used += 1;
  }
  pages.push(cur);

  const base = report.kind === "all" ? "Attendance report · Everyone" : `Attendance report · ${report.title}`;

  return pages.map((page, i) => {
    const headline = pages.length > 1 ? `${base} (${i + 1} of ${pages.length})` : base;
    const blocks: unknown[] = [
      { type: "header", text: { type: "plain_text", text: headline.slice(0, 150) } },
      { type: "section", text: { type: "mrkdwn", text: `*${esc(ctx.period)}* · ${esc(ctx.scope)}` } },
    ];

    if (i === 0) {
      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: report.kind === "person" && report.people[0]
            ? personHead(report.people[0])
            : people === 0
              ? "Nobody has unanswered days in this period and scope. Nothing to follow up."
              : `*${count(people, days)}* unanswered, across ${plural(departments, "department")}`,
        },
      });
    }

    for (const text of page) blocks.push({ type: "section", text: { type: "mrkdwn", text } });
    // A person under two HRBPs, or in two departments, is listed under each, so the groups can add up to more than the total; say so once.
    if (i === 0) {
      const notes: string[] = [];
      if (report.kind === "all" && report.people.some((p) => hrbpsOf(p).length > 1)) notes.push("People with more than one HRBP are listed under each");
      if (group && report.kind !== "person" && report.people.some((p) => departmentsOf(p).length > 1)) notes.push("people in more than one department are listed under each");
      if (notes.length) {
        const text = notes.join("; ").replace(/^./, (c) => c.toUpperCase());
        blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `${text}, so the groups can add up to more than the total.` }] });
      }
    }
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "Sent from the MissionHQ dashboard" }] });

    const fallback = people === 0
      ? `${headline}: ${ctx.period}. Nothing to follow up.`
      : report.kind === "person"
        ? `${headline}: ${ctx.period}. ${report.people[0].summary ?? plural(days, "unanswered day")}.`
        : `${headline}: ${ctx.period}. ${plural(people, "person", "people")} with ${plural(days, "unanswered day")}.`;
    return { text: fallback, blocks };
  });
}
