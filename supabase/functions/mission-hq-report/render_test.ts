// Run: deno test supabase/functions/mission-hq-report/render_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { buildMessages, esc, type Report, type ReportPerson } from "./render.ts";

const ctx = { period: "8–14 Dec 2026", scope: "All departments and locations" };
const person = (over: Partial<ReportPerson> = {}): ReportPerson => ({ name: "Asha Rao", department: "Engineering", hrbps: ["Chinmaya B"], days: 2, detail: "10 and 11 December", ...over });
const texts = (r: Report) => buildMessages(r, ctx).flatMap((m) => (m.blocks as any[]).flatMap((b) => [b.text?.text, ...(b.fields ?? []).map((f: any) => f.text), ...(b.elements ?? []).map((e: any) => e.text)]).filter(Boolean)).join("\n");
const bullets = (s: string) => s.split("\n").filter((l) => l.startsWith("• ") && /\bdays?\b \(/.test(l));

Deno.test("nobody to follow up: one message that says so, no summary grid", () => {
  const ms = buildMessages({ title: "Chinmaya B", kind: "hrbp", people: [] }, ctx);
  assertEquals(ms.length, 1);
  assert(texts({ title: "x", kind: "hrbp", people: [] }).includes("Nothing to follow up"));
  assert(!(ms[0].blocks as any[]).some((b) => b.fields));
});

Deno.test("a person in two departments is listed under both but counted once", () => {
  const r: Report = { title: "Chinmaya B", kind: "hrbp", people: [person({ department: "People & Culture, FLG", days: 3 }), person({ name: "Bo Li", department: "Legal", days: 1 })] };
  const t = texts(r);
  assert(t.includes("*People &amp; Culture*"), "listed under People & Culture (escaped for Slack)");
  assert(t.includes("*FLG*"), "and under FLG");
  assert(!t.includes("Culture, FLG"), "the raw comma-joined string is never a group");
  assert(t.includes("*People to follow up*\n2"), "two people, not three");
  assert(t.includes("*Departments*\n3"), "three distinct departments");
});

Deno.test("an everyone report: two HRBPs are two groups, never an 'A / B' group", () => {
  const r: Report = { title: "Everyone", kind: "all", people: [person({ hrbps: ["Aakanksha C", "Chinmaya B"] }), person({ name: "Bo Li", hrbps: [] })] };
  const t = texts(r);
  assert(!t.includes("Aakanksha C / Chinmaya B"));
  assert(t.includes("HRBP: Aakanksha C") && t.includes("HRBP: Chinmaya B") && t.includes("HRBP: No HRBP on file"));
  assert(t.includes("*HRBPs*\n3"), "three distinct, not four");
  assert(t.includes("*People to follow up*\n2"));
});

Deno.test("names cannot mention, link or reformat", () => {
  const out = esc("Asha <@U123> & *Co* _x_ ~y~ `z`");
  assert(!/[<>*_~`]/.test(out));
  assert(out.includes("&lt;@U123&gt;") && out.includes("&amp;"));
});

Deno.test("a large report keeps every person, within Slack's limits", () => {
  const depts = ["Engineering", "Solutions", "KAM", "Product", "Finance", "Legal", "Sales", "Strategy"];
  const people = Array.from({ length: 400 }, (_, i) => person({ name: `Person ${i}`, department: depts[i % depts.length], days: 1 + (i % 9) }));
  const ms = buildMessages({ title: "Chinmaya B", kind: "hrbp", people }, ctx);
  for (const m of ms) {
    assert(m.blocks.length <= 50, "at most 50 blocks");
    for (const b of m.blocks as any[]) assert((b.text?.text ?? "").length <= 3000, "a section is at most 3000 characters");
  }
  assertEquals(bullets(texts({ title: "x", kind: "hrbp", people })).length, 400);
});

Deno.test("an older payload with no hrbps still renders", () => {
  const legacy = { name: "Asha Rao", department: "Engineering", days: 2, detail: "10 and 11 December", hrbp: "Chinmaya B" } as unknown as ReportPerson;
  const t = texts({ title: "Everyone", kind: "all", people: [legacy] });
  assert(t.includes("HRBP: No HRBP on file"));
});

Deno.test("says so once when a person sits under two departments", () => {
  const two: Report = { title: "x", kind: "hrbp", people: [person({ department: "Legal, Finance" })] };
  assert(texts(two).includes("more than one department"));
  assert(!texts({ title: "x", kind: "hrbp", people: [person()] }).includes("more than one department"));
});
