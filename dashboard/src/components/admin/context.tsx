"use client";

/**
 * The admin workspace's shared state: where you are, what you may do, and the
 * data every page reads.
 *
 * WHERE YOU ARE LIVES IN THE URL, not in component state. The page, the member
 * or department open on it, the Administration tab and the filters are all
 * query parameters, written with pushState, so the browser's Back button walks
 * back through the workspace, a refresh lands where it was, and a link to a
 * person's record can be sent to a colleague. A person is named in the URL by
 * their opaque id, never their email (see `registerPeople`). Parameters are
 * `page` `person` `at` `atab` `ps` and `dept` `site` `period`. `page` is also the
 * member view's, but the two never show at once and their values differ (the member view's are not workspace pages). `ap` and
 * `am`, the earlier names for `page` and `person`, are still read.
 *
 * WHAT YOU MAY DO is `canEdit`, from the same viewer the server checks. It only
 * decides what to DRAW; every action re-checks role and edit permission.
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { cachedAdminData, fetchAdminData } from "@/lib/api/admin";
import type { Employee } from "@/lib/domain/types";
import type { AdminData, Person } from "@/lib/domain/access-types";
import { ALL, type Filters } from "@/lib/domain/analytics";

export type AdminPage = "overview" | "people" | "teams" | "analytics" | "attention" | "administration";
export type AdminTab = "access" | "directory" | "groups" | "operations";
export type AttentionTab = "missing" | "waiting" | "wfa" | "directory";

export type Route = {
  page: AdminPage;
  /** A person's profile, by email. */
  member: string | null;
  /** A department's detail, by name. */
  team: string | null;
  /** The person-settings screen, over a member. */
  settings: boolean;
  tab: AdminTab;
  attention: AttentionTab;
  dept: string;
  site: string;
  /** A period key from `periodsFor`: "2026-10", or "all". Empty means the newest month. */
  period: string;
  /** The person's calendar, which day is selected. */
  day: string | null;
};

const PAGES: AdminPage[] = ["overview", "people", "teams", "analytics", "attention", "administration"];
const TABS: AdminTab[] = ["access", "directory", "groups", "operations"];
const ATTN: AttentionTab[] = ["missing", "waiting", "wfa", "directory"];

export const DEFAULT_ROUTE: Route = {
  page: "overview", member: null, team: null, settings: false, tab: "access", attention: "missing",
  dept: ALL, site: ALL, period: "", day: null,
};

// A person's email is the key everywhere in the app, but it does not belong in
// an address bar (history, referrers, screenshots). The URL carries the
// person's opaque uuid instead; these maps translate at the boundary, so the
// rest of the app keeps using email. Until the people load, an unknown token is
// passed through as it is.
let idByEmail = new Map<string, string>();
let emailById = new Map<string, string>();

/** Teach the URL layer who has which id. Called when the people load. */
export function registerPeople(people: Iterable<{ id: string; email: string }>) {
  idByEmail = new Map(); emailById = new Map();
  for (const p of people) {
    idByEmail.set(p.email, p.id);
    emailById.set(p.id.toLowerCase(), p.email);
  }
}

const toToken = (email: string) => idByEmail.get(email) ?? email;
const fromToken = (token: string | null) => (token ? emailById.get(token.toLowerCase()) ?? token : null);

function readRoute(): Route {
  if (typeof window === "undefined") return DEFAULT_ROUTE;
  const q = new URLSearchParams(window.location.search);
  const page = (q.get("page") ?? q.get("ap")) as AdminPage | null;
  const tab = q.get("atab") as AdminTab | null;
  const attention = q.get("an") as AttentionTab | null;
  return {
    page: page && PAGES.includes(page) ? page : "overview",
    member: fromToken(q.get("person") ?? q.get("am")), team: q.get("at"), settings: q.get("ps") === "1",
    tab: tab && TABS.includes(tab) ? tab : "access",
    attention: attention && ATTN.includes(attention) ? attention : "missing",
    dept: q.get("dept") || ALL, site: q.get("site") || ALL, period: q.get("period") || "", day: q.get("day"),
  };
}

/**
 * Where an in-app move came from. `go` stores it in the history entry it pushes,
 * so a screen reached from Needs attention can offer "Back to Needs attention"
 * and `history.back()` returns to it with its filters, which live in the URL.
 * Nothing is stored for a link opened cold: there is no previous screen of ours.
 */
type CameFrom = { page: AdminPage; member: string | null; settings: boolean };
const FROM_LABEL: Partial<Record<AdminPage, string>> = {
  overview: "Overview", people: "All people", teams: "Teams & departments", analytics: "Analytics", attention: "Needs attention", administration: "Administration",
};

/**
 * The list-like screen this one was opened from, or null. A previous screen that
 * is itself a person's page (their settings, another record) is not offered:
 * going Back to a form somebody just saved would be a trap.
 */
export function readCameFrom(): { label: string } | null {
  if (typeof window === "undefined") return null;
  const from = (window.history.state as { mhqFrom?: CameFrom } | null)?.mhqFrom;
  if (!from || from.member || from.settings) return null;
  return { label: from.page === "people" ? "All people" : `Back to ${FROM_LABEL[from.page] ?? "previous page"}` };
}

/** Back to where this was opened from; `fallback` when it was opened cold. */
export function goBackOr(fallback: () => void) {
  if (readCameFrom()) window.history.back(); else fallback();
}

function writeRoute(r: Route, mode: "push" | "replace", prev?: Route) {
  const q = new URLSearchParams(window.location.search);
  // The member view's `view` is cleared: this is the workspace now. Its `page`
  // is the same name as ours, with different values, and is overwritten below.
  q.delete("view");
  const set = (k: string, v: string | null | false, empty: string | null = null) => {
    if (v && v !== empty) q.set(k, String(v)); else q.delete(k);
  };
  q.delete("ap"); q.delete("am"); // the old names, which links from before the rename still carry
  set("page", r.page, "overview");
  set("person", r.member && toToken(r.member));
  set("at", r.team);
  set("ps", r.settings ? "1" : null);
  set("atab", r.tab, "access");
  set("an", r.attention, "missing");
  set("dept", r.dept, ALL);
  set("site", r.site, ALL);
  set("period", r.period);
  set("day", r.day);
  const qs = q.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  if (url === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  if (mode === "push") {
    const mhqFrom: CameFrom | null = prev ? { page: prev.page, member: prev.member, settings: prev.settings } : null;
    window.history.pushState(mhqFrom ? { mhqFrom } : null, "", url);
  } else {
    // Keep what the entry already knows (where it came from) when a filter changes it in place.
    window.history.replaceState(window.history.state, "", url);
  }
}

// ─── Dialogs ────────────────────────────────────────────────

export type DialogState =
  | { type: "correct"; email?: string; day?: string }
  | { type: "grant" }
  | { type: "access"; email: string }
  | { type: "roster"; group: string }
  | { type: "members"; group: string }
  | { type: "operation"; job?: string }
  | { type: "report" }
  | null;

// ─── The context ────────────────────────────────────────────

export type AdminCtx = {
  employees: Employee[];
  dates: string[];
  today: string;
  viewer: { email: string; canEdit: boolean; canManageAccess: boolean };
  /** The work locations an answer can be corrected to, from `locations`. */
  statusOptions: { value: string; status: string }[];
  admin: AdminData | null;
  adminError: string | null;
  reloadAdmin: () => Promise<void>;
  /** Refetch the attendance payload. */
  refresh: () => Promise<void>;
  /** How far back the data reaches. It starts at 90 days and grows by three months each time the admin goes further back. */
  history: {
    /** Nothing earlier exists, so there is nothing more to load. */
    full: boolean; loading: boolean;
    /** Three more months, or everything when asked. */
    /** Resolves true once they are in, false if it failed (the admin has already been told). */
    load: (all?: boolean) => Promise<boolean>;
    /** How many days back were asked for. */
    days: number;
  };
  refreshing: boolean;
  lastUpdated: Date | null;
  people: Map<string, Person>;
  filters: Filters;

  route: Route;
  /** Move within the workspace: pushes history, so Back works. */
  go: (to: Partial<Route>) => void;
  /** Change a filter or the period in place: replaces history, no new entry. */
  setFilter: (to: Partial<Pick<Route, "dept" | "site" | "period" | "attention" | "day">>) => void;
  openMember: (email: string, day?: string | null) => void;
  dialog: DialogState;
  openDialog: (d: DialogState) => void;
  /** A short message at the foot of the screen. */
  notify: (message: string, tone?: "ok" | "error") => void;
};

const Ctx = createContext<AdminCtx | null>(null);

export function useAdmin(): AdminCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAdmin must be used inside <AdminProvider>");
  return v;
}

/** The route, kept in step with the address bar. */
export function useRouteState() {
  const [route, setRoute] = useState<Route>(readRoute);
  // The address bar is written OUTSIDE the state updater. React runs updaters
  // during render, and Next's router listens to pushState/replaceState, so
  // writing the URL inside one updates the Router while AdminApp renders.
  const current = useRef(route);
  const commit = useCallback((next: Route, mode: "push" | "replace") => {
    const prev = current.current;
    current.current = next;
    setRoute(next);
    writeRoute(next, mode, prev);
  }, []);

  useEffect(() => {
    const onPop = () => { current.current = readRoute(); setRoute(current.current); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const go = useCallback((to: Partial<Route>) => {
    // Landing on a page starts it clean: a leftover member or team from the
    // last page would open somebody's record when you only chose "People".
    const from = current.current;
    // Scrolling to the top is AdminApp's job, when the new page has replaced the
    // old one. Doing it here scrolled the old page away while it was still shown.
    commit({ ...from, member: null, team: null, settings: false, day: null, ...to }, "push");
  }, [commit]);

  const setFilter = useCallback((to: Partial<Route>) => {
    commit({ ...current.current, ...to }, "replace");
  }, [commit]);

  /** The people have loaded: a link that carried an id can now name its person. */
  const resolveMember = useCallback(() => {
    const q = new URLSearchParams(window.location.search);
    const token = q.get("person") ?? q.get("am");
    const email = fromToken(token);
    if (!email) return;
    // Also tidies an old link that still carries an email.
    if (email === current.current.member && token === toToken(email) && !q.has("am")) return;
    commit({ ...current.current, member: email }, "replace");
  }, [commit]);

  return { route, go, setFilter, resolveMember };
}

/** The data only admins get: access list, directory, jobs, people, groups. */
export function useAdminData() {
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await fetchAdminData());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    }
  }, []);

  // Paint from the last visit at once, then let the fetch replace it. Read in an
  // effect, not the initial state, so the server render and the first client
  // render agree.
  useEffect(() => {
    // Only if the fetch has not already landed: never overwrite fresh with old.
    void cachedAdminData().then((seen) => { if (seen) setData((now) => now ?? seen); });
    load();
  }, [load]);
  return { data, error, reload: load };
}

export function AdminProvider({ value, children }: { value: AdminCtx; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
