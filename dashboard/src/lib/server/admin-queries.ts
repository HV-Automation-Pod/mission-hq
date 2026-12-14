import "server-only";
import { publicDb, requireDb } from "@/lib/server/db";

export type Admin = { email: string; can_edit: boolean; can_manage_access: boolean; note: string | null; added_by: string | null; created_at: string };

export async function getAdmins(): Promise<Admin[]> {
  const { data, error } = await requireDb()
    .from("dashboard_access").select("*").order("email");
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type TriageRow = {
  email: string;
  slack_name: string | null;
  slack_user_id: string | null;
  in_mission_hq: boolean;
  full_name: string | null;
  wfo_exempt: string | null;
  prompt_opt_in: boolean;
  notes: string | null;
  exited: boolean;
  possible_zoho_match: string | null;
};

/**
 * Slack accounts with no Zoho record, as a live view.
 *
 * Both sides are already synced daily — Slack at 02:00, Zoho at 06:30 — so this
 * is a join, not a job. The tab it replaces paged the whole Slack directory on
 * every run and merged into a sheet while trying not to clobber the two columns
 * somebody had typed in.
 */
export async function getTriage(): Promise<TriageRow[]> {
  const { data, error } = await requireDb()
    .from("slack_not_in_zoho")
    .select("*")
    .order("prompt_opt_in", { ascending: false })
    .order("email");
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type JobRun = { jobname: string; schedule: string; active: boolean };

/** What is scheduled, from pg_cron itself rather than from a list in the code. */
export async function getJobs(): Promise<JobRun[]> {
  const { data, error } = await requireDb().rpc("scheduled_jobs");
  if (error) return [];
  return (data as JobRun[]) ?? [];
}

export type Person = {
  /** Opaque stable id; what the URL names a person by. */
  id: string;
  email: string;
  full_name: string | null;
  team: string | null;
  location: string | null;
  location_override: string | null;
  emp_id: string | null;
  exited_at: string | null;
  wfo_exempt: string | null;
  prompt_opt_in: boolean;
  notes: string | null;
};

/**
 * Everyone MissionHQ knows about, with the three fields a human owns.
 *
 * The mirrored columns (name, team, location) come back from Zoho on every
 * sync and are read-only here; `wfo_exempt`, `prompt_opt_in` and
 * `location_override` are the ones PnC used to keep by hand.
 */
export async function getPeople(): Promise<Person[]> {
  const { data, error } = await requireDb()
    .from("employees")
    .select("id,email,full_name,team,location,location_override,emp_id,exited_at,wfo_exempt,prompt_opt_in,notes")
    .order("full_name", { nullsFirst: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type Group = {
  key: string;
  name: string;
  channel_id: string;
  match_kind: "column" | "roster";
  match_column: string | null;
  match_values: string[] | null;
  active: boolean;
  snapshot_no: number;
  last_period: string | null;
  /** Only meaningful for match_kind='roster'. A column group has no list to
   *  keep: its membership is whatever Zoho says today. */
  roster: string[];
};

/** The fortnightly report's groups, with the hand-kept rosters attached. */
export async function getGroups(): Promise<Group[]> {
  const db = requireDb();
  const [{ data: groups, error: gErr }, { data: rosters, error: rErr }] = await Promise.all([
    db.from("summary_groups")
      .select("key,name,channel_id,match_kind,match_column,match_values,active,snapshot_no,last_period")
      .order("sort_order"),
    db.from("rosters").select("group_key,email"),
  ]);
  if (gErr) throw new Error(gErr.message);
  if (rErr) throw new Error(rErr.message);

  const byGroup = new Map<string, string[]>();
  for (const r of rosters ?? []) {
    const list = byGroup.get(r.group_key) ?? [];
    list.push(r.email);
    byGroup.set(r.group_key, list);
  }
  return (groups ?? []).map((g) => ({
    ...g,
    roster: (byGroup.get(g.key) ?? []).sort(),
  })) as Group[];
}

/**
 * When the nightly Slack sync last wrote anything.
 *
 * Every answer derived from `identity_links` is only as fresh as this, and the
 * Slack-vs-Zoho list now DROPS accounts the sync has stopped seeing — so if the
 * sync stalls, that list quietly shrinks. Showing the age turns a silent
 * dependency into a visible one.
 */
export async function getSlackSyncedAt(): Promise<string | null> {
  const { data, error } = await requireDb().rpc("slack_synced_at");
  if (error) return null;
  return (data as string | null) ?? null;
}

export type ReportDirectory = {
  /** The HRBPs, by Slack id, with a name to show. */
  hrbps: { id: string; name: string }[];
  /** Per person: which HRBP ids look after them. */
  byEmail: Record<string, { hrbps: string[] }>;
};

/**
 * Who an attendance report goes to, from what WeCare already keeps.
 *
 * `public.partner_rules` maps a team name (or one person, by email) to the
 * Slack ids of their HR business partner. A person rule outranks a team rule,
 * because it exists to override the team's default. Zoho's department is a
 * comma-separated list, so a person in two teams has both teams' partners.
 * Names come from `identity_links` and the Zoho mirror in `public.employees`.
 * All read-only: MissionHQ owns none of these tables.
 */
/** Every row of a query, a page at a time: PostgREST stops at 1000 and says nothing about what it left out. */
async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function getReportDirectory(): Promise<ReportDirectory> {
  if (!publicDb) throw new Error("Supabase is not configured");
  const db = publicDb;
  const rules = await db.from("partner_rules").select("match,kind,partner_slack_ids");
  if (rules.error) throw new Error(rules.error.message);

  const wanted = new Set<string>();
  for (const r of rules.data ?? []) ((r.partner_slack_ids as string[] | null) ?? []).forEach((i) => wanted.add(i));

  // Only the HRBPs' own links are needed, so this is a handful of rows. The two
  // employee tables are read in full, so they are paged.
  const [links, emps, mine] = await Promise.all([
    wanted.size ? db.from("identity_links").select("email,slack_user_id,display_name").in("slack_user_id", [...wanted]) : Promise.resolve({ data: [], error: null }),
    pageAll<{ email: string; name: string | null; team: string | null }>((f, t) => db.from("employees").select("email,name,team").order("email").range(f, t)),
    // MissionHQ's own mirror keeps a person's team after WeCare drops them, so
    // somebody missing from WeCare's table (a leaver, when the report is asked to
    // include them) can still be placed under an HRBP.
    pageAll<{ email: string; team: string | null }>((f, t) => requireDb().from("employees").select("email,team").order("email").range(f, t)),
  ]);
  if (links.error) throw new Error(links.error.message);

  const nameByEmail = new Map(emps.map((e) => [String(e.email).toLowerCase(), e.name as string | null]));
  const personRule = new Map<string, string[]>();
  const teamRule = new Map<string, string[]>();
  for (const r of rules.data ?? []) {
    const key = String(r.match).trim().toLowerCase();
    (r.kind === "person" ? personRule : teamRule).set(key, (r.partner_slack_ids as string[] | null) ?? []);
  }

  const hrbpIds = new Set<string>();
  for (const ids of [...personRule.values(), ...teamRule.values()]) ids.forEach((i) => hrbpIds.add(i));
  const hrbps = [...hrbpIds].map((id) => {
    const link = (links.data ?? []).find((l) => l.slack_user_id === id);
    const email = link?.email ? String(link.email).toLowerCase() : null;
    return { id, name: (email && nameByEmail.get(email)) || link?.display_name || email || id };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const byEmail: ReportDirectory["byEmail"] = {};
  const partnersOf = (email: string, team: string | null | undefined) => {
    const direct = personRule.get(email);
    const ids = new Set<string>();
    if (direct?.length) direct.forEach((i) => ids.add(i));
    else for (const t of String(team ?? "").split(",")) teamRule.get(t.trim().toLowerCase())?.forEach((i) => ids.add(i));
    return ids;
  };
  const mirrorTeam = new Map<string, string | null>();
  for (const m of mine) {
    const email = String(m.email).toLowerCase();
    mirrorTeam.set(email, m.team);
    byEmail[email] = { hrbps: [...partnersOf(email, m.team)] };
  }
  // WeCare's row wins, but a row with no team must not wipe out what the mirror knows.
  for (const e of emps) {
    const email = String(e.email).toLowerCase();
    const team = e.team?.trim() ? e.team : mirrorTeam.get(email);
    byEmail[email] = { hrbps: [...partnersOf(email, team)] };
  }
  return { hrbps, byEmail };
}
