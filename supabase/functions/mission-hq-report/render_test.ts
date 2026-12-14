// Run: deno test supabase/functions/mission-hq-report/render_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { buildMessages, esc, type Report, type ReportPerson } from "./render.ts";

const ctx = { period: "8–14 Dec 2026", scope: "All departments and locations" };
const person = (over: Partial<ReportPerson> = {}): ReportPerson => ({ name: "Asha Rao", department: "Engineering", hrbps: ["Chinmaya B"], days: 2, detail: "10 and 11 December", ...over });
const texts = (r: Report) => buildMessages(r, ctx).flatMap((m) => (m.blocks as any[]).flatMap((b) => [b.text?.text, ...(b.fields ?? []).map((f: any) => f.text), ...(b.elements ?? []).map((e: any) => e.text)]).filter(Boolean)).join("\n");
const bullets = (s: string) => s.split("\n").filter((l) => l.startsWith("• ") && /\bdays?\b/.test(l));

Deno.test("nobody to follow up: one message that says so", () => {
  const ms = buildMessages({ title: "Chinmaya B", kind: "hrbp", people: [] }, ctx);
  assertEquals(ms.length, 1);
  assert(texts({ title: "x", kind: "hrbp", people: [] }).includes("Nothing to follow up"));
});

Deno.test("grouped by department by default: a heading per department, lines without it", () => {
  const t = texts({ title: "Chinmaya B", kind: "hrbp", people: [person({ department: "People & Culture, FLG", days: 3 }), person({ name: "Bo Li", department: "Legal", days: 1 })] });
  assert(t.includes("*People &amp; Culture* · 1 person · 3 days"));
  assert(t.includes("*FLG* · 1 person · 3 days") && t.includes("*Legal* · 1 person · 1 day"));
  assert(t.includes("• *Asha Rao* · 3 days") && t.includes("• *Bo Li* · 1 day"));
  assert(!t.includes("Culture, FLG"), "the raw comma-joined string is never a heading");
  assert(!t.includes("10 and 11 December"), "no dates unless asked");
  assert(t.includes("*2 people · 4 days*"), "one totals line, a person counted once");
  assert(t.includes("more than one department"), "says so once when somebody is under two");
});

Deno.test("ungrouped: one plain list with no department anywhere", () => {
  const r: Report = { title: "x", kind: "hrbp", people: [person({ department: "Legal, Finance", days: 2 })] };
  const t = buildMessages(r, { ...ctx, group: false }).flatMap((m) => (m.blocks as any[]).map((b) => b.text?.text ?? "")).join("\n");
  assert(t.includes("• *Asha Rao* · 2 days"));
  assert(!t.includes("Legal") && !t.includes("Finance"), "no department named anywhere");
  assert(!t.includes("more than one department"));
});

Deno.test("dates are added when asked for", () => {
  const r: Report = { title: "x", kind: "hrbp", people: [person()] };
  const on = buildMessages(r, { ...ctx, dates: true }).flatMap((m) => (m.blocks as any[]).map((b) => b.text?.text ?? "")).join("\n");
  assert(on.includes("2 days (10 and 11 December)"));
});

Deno.test("an everyone report is one list by department: no HRBP headings, nobody twice", () => {
  const r: Report = { title: "Everyone", kind: "all", people: [person({ hrbps: ["Aakanksha C", "Chinmaya B"] }), person({ name: "Bo Li", department: "Legal", hrbps: [] })] };
  const t = texts(r);
  assert(!t.includes("HRBP:"), "HRBPs only split the report when one message per HRBP is chosen");
  assertEquals(bullets(t).length, 2, "each person once, even with two HRBPs");
  assert(t.includes("*Engineering*") && t.includes("*Legal*"));
});

Deno.test("names cannot mention, link or reformat", () => {
  const out = esc("Asha <@U123> & *Co* _x_ ~y~ `z`");
  assert(!/[<>*_~`]/.test(out));
  assert(out.includes("&lt;@U123&gt;") && out.includes("&amp;"));
});

Deno.test("a large report keeps every person, within Slack's limits", () => {
  const depts = ["Engineering", "Solutions", "KAM", "Product", "Finance", "Legal", "Sales", "Strategy"];
  const people = Array.from({ length: 1500 }, (_, i) => person({ name: `Person ${i}`, department: depts[i % depts.length], days: 1 + (i % 9) }));
  for (const dates of [false, true]) {
    const ms = buildMessages({ title: "Chinmaya B", kind: "hrbp", people }, { ...ctx, dates });
    for (const m of ms) {
      assert(m.blocks.length <= 50, "at most 50 blocks");
      for (const b of m.blocks as any[]) assert((b.text?.text ?? "").length <= 3000, "a section is at most 3000 characters");
    }
    const all = ms.flatMap((m) => (m.blocks as any[]).map((b) => b.text?.text ?? "")).join("\n");
    assertEquals(bullets(all).length, 1500);
  }
});

Deno.test("an older payload with no hrbps still renders", () => {
  const legacy = { name: "Asha Rao", department: "Engineering", days: 2, detail: "10 and 11 December", hrbp: "Chinmaya B" } as unknown as ReportPerson;
  assert(texts({ title: "Everyone", kind: "all", people: [legacy] }).includes("• *Asha Rao* · 2 days"));
});

Deno.test("full attendance: each line carries the split of days, not just a count", () => {
  const t = texts({ title: "x", kind: "hrbp", people: [person({ summary: "Office 12 · Home 3 · Not answered 2" })] });
  assert(t.includes("• *Asha Rao* · Office 12 · Home 3 · Not answered 2"));
});

Deno.test("one person: who they are, how their days add up, then a line per day", () => {
  const r: Report = { title: "Asha Rao", kind: "person", people: [person({ summary: "Office 1 · Not answered 1", journey: ["Mon 8 Dec · Office", "Tue 9 Dec · Not answered"] })] };
  const ms = buildMessages(r, ctx);
  assertEquals(ms.length, 1);
  const t = texts(r);
  assert(t.includes("Attendance report") && t.includes("HRBP: Chinmaya B") && t.includes("Office 1 · Not answered 1"));
  assert(t.includes("• Mon 8 Dec · Office") && t.includes("• Tue 9 Dec · Not answered"));
  assert(!t.includes("People to follow up"));
  assert(texts({ title: "Asha Rao", kind: "person", people: [person({ journey: [] })] }).includes("No days to show"));
});

Deno.test("one person with months: a collapsible section per month, newest first, only the latest open", () => {
  const r: Report = { title: "Asha Rao", kind: "person", people: [person({
    summary: "Office 2 · Not answered 1",
    journeyMonths: [
      { label: "December 2026", summary: "Office 1 · Not answered 1", lines: ["Mon 7 Dec · Office", "Tue 8 Dec · Not answered"] },
      { label: "November 2026", summary: "Office 1", lines: ["Mon 2 Nov · Office"] },
    ],
  })] };
  const ms = buildMessages(r, ctx);
  assertEquals(ms.length, 1);
  const cs = (ms[0].blocks as any[]).filter((b) => b.type === "container");
  assertEquals(cs.map((c) => c.title.text), ["December 2026", "November 2026"]);
  assertEquals(cs.map((c) => c.default_collapsed), [false, true]);
  assert(cs.every((c) => c.is_collapsible && c.child_blocks.length >= 1 && c.child_blocks.length <= 10));
  assert(JSON.stringify(cs[0]).includes("• Tue 8 Dec · Not answered"));
  assert(ms[0].blocks.length <= 50);
});
