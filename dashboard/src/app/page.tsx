"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { prefetchAdminData } from "@/lib/api/admin";
import { ApiError } from "@/lib/api/client";
import { clearCache } from "@/lib/api/cache";
import { DEFAULT_DAYS, FULL_HISTORY_DAYS, HISTORY_STEP_DAYS, cachedData, fetchAllData } from "@/lib/api/attendance";
import { ApiResponse, Employee } from "@/lib/domain/types";
import { historyComplete } from "@/lib/domain/analytics";
import { istToday } from "@/lib/format";
import AdminApp from "@/components/admin/AdminApp";
import AdminLoading from "@/components/admin/AdminLoading";
import MemberLoading from "@/components/member/MemberLoading";
import MemberView from "@/components/member/MemberView";
import { Button, C, PETROL_VARS, useLightOnly } from "@/components/ui";

/**
 * The one page. It loads the attendance payload and hands it to whichever
 * workspace the viewer belongs in: the admin workspace for admins, the personal
 * view for everybody else, and for an admin who has asked for their own record
 * (?view=me) the personal view too.
 *
 * WHO IS LOOKING decides what is drawn, never what is allowed. The payload is
 * already scoped on the server (a member's request never loads anybody else's
 * attendance) and every action re-checks role and edit permission.
 */
const AUTO_REFRESH_INTERVAL = 5 * 60 * 1000;
/** Coming back to the tab refreshes, but not if it was refreshed this recently. */
const MIN_REFRESH_GAP = 60 * 1000;

type Viewer = { email: string; role: string; canEdit?: boolean; canManageAccess?: boolean };

export default function Dashboard() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [statusOptions, setStatusOptions] = useState<{ value: string; status: string }[]>([]);
  const [holidays, setHolidays] = useState<{ day: string; name: string; kind: "closed" | "optional" }[]>([]);
  const isAdmin = viewer?.role === "admin";
  // How far back the data reaches. Starts at a quarter; an admin can ask for the
  // whole archive, and every refresh after that keeps asking for it.
  const days = useRef(DEFAULT_DAYS);
  const [windowDays, setWindowDays] = useState(DEFAULT_DAYS);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // The role is not known until the data arrives, but the loading screen has to
  // be on screen before that. Remember it from the last visit: admins get their
  // own, everybody else the member one. Unknown (first visit, or the server
  // render) means member, the common case.
  const [roleHint, setRoleHint] = useState<string | null>(null);
  useEffect(() => { try { setRoleHint(localStorage.getItem("missionhq-role")); } catch { /* private mode: no hint */ } }, []);

  // An admin can look at their own attendance like anybody else. Kept in the
  // URL (?view=me) so a refresh or a shared link lands where it was left.
  const [myView, setMyView] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("view") === "me";
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (myView) params.set("view", "me"); else params.delete("view");
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(null, "", next);
    }
  }, [myView]);

  const loadedAt = useRef(0);
  // Requests under way. The automatic refreshes stand down while there is one:
  // coming back to a tab can fire the timer and the visibility handler together,
  // and the screen would then update twice.
  const inFlight = useRef(0);
  const apply = useCallback((data: ApiResponse) => {
    setEmployees(data.employees);
    setDates(data.dates);
    setViewer(data.viewer ?? null);
    setStatusOptions(data.statusOptions ?? []);
    setHolidays(data.holidays ?? []);
  }, []);

  const loadData = useCallback(async (isRefresh = false) => {
    // Revisiting in this tab: draw what was here last time straight away and
    // let the fetch below replace it, as a quiet refresh rather than a loading
    // screen. Only for the first load of the default window.
    let quiet = isRefresh;
    if (!isRefresh && days.current === DEFAULT_DAYS) {
      const seen = await cachedData();
      if (seen?.viewer) { apply(seen); setLoading(false); quiet = true; }
    }
    // First load of a remembered admin: ask for their admin data now, in
    // parallel, instead of after the attendance payload has come back.
    if (!isRefresh) { try { if (localStorage.getItem("missionhq-role") === "admin") prefetchAdminData(); } catch { /* no hint */ } }
    if (quiet) setRefreshing(true); else setLoading(true);
    setError(null);
    inFlight.current += 1;
    try {
      const data = await fetchAllData(days.current);
      apply(data);
      try { if (data.viewer) localStorage.setItem("missionhq-role", data.viewer.role); } catch { /* ignore */ }
      setLastUpdated(new Date());
      loadedAt.current = Date.now();
    } catch (err) {
      // A failed background refresh must not throw away a screen that is
      // already showing good data: keep it, and say so only on first load.
      // The exception is losing access: a signed-out or demoted viewer must not
      // be left looking at a stale screen, so drop it and say why.
      const lostAccess = err instanceof ApiError && (err.status === 401 || err.status === 403);
      if (lostAccess) clearCache();
      // Signed out (the session ended): "Try again" cannot fix that, signing in can. Go there, and come back to this page.
      if (err instanceof ApiError && err.status === 401) {
        window.location.assign(`/login?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
        return;
      }
      if (!quiet || lostAccess) setError(err instanceof Error ? err.message : "Failed to load data");
    } finally { inFlight.current -= 1; setLoading(false); setRefreshing(false); }
  }, [apply]);

  useEffect(() => { setMounted(true); loadData(); }, [loadData]);
  useEffect(() => {
    // A hidden tab has nobody looking at it; the visibility handler below
    // catches it up the moment it is shown again.
    const interval = setInterval(() => { if (document.visibilityState === "visible" && !inFlight.current) loadData(true); }, AUTO_REFRESH_INTERVAL);
    return () => clearInterval(interval);
  }, [loadData]);

  // Somebody answers in Slack and comes back to check: refresh when the tab
  // regains focus, instead of making them find a refresh button.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible" && viewer && !inFlight.current && Date.now() - loadedAt.current > MIN_REFRESH_GAP) loadData(true); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [viewer, loadData]);

  /** Earlier months, on request: three more at a time, and every refresh after keeps the wider window. */
  const loadHistory = async (all = false) => {
    days.current = all ? FULL_HISTORY_DAYS : Math.min(days.current + HISTORY_STEP_DAYS, FULL_HISTORY_DAYS);
    await loadData(true);
    setWindowDays(days.current);
  };
  /** For the member view, which has no toast of its own to say it failed: a quiet attempt that settles the spinner either way. */
  const loadHistoryQuietly = async () => {
    setLoadingHistory(true);
    try { await loadHistory(); } catch { /* the calendar simply stays where it was */ } finally { setLoadingHistory(false); }
  };

  // ─── Loading ──────────────────────────────────────────
  // An admin opening their own member view (?view=me) is loading THAT screen, so
  // the address outranks the remembered role.
  if (!mounted || loading) return roleHint === "admin" && !myView ? <AdminLoading /> : <MemberLoading />;

  // ─── Error ────────────────────────────────────────────
  if (error || !viewer) return <ErrorScreen message={error ?? "We could not tell who is signed in."} onRetry={() => loadData()} />;

  // ─── Personal view: every member, and an admin who asked for it ───
  if (!isAdmin || myView) {
    // No fallback to "the first row": for an admin that would be somebody
    // else's attendance. A member's payload is one row, an admin's is everyone's.
    return (
      <MemberView employee={employees.find((e) => e.email === viewer.email) ?? null} dates={dates} viewer={viewer}
        options={statusOptions} holidays={holidays} onChanged={() => loadData(true)}
        onBackToAdmin={isAdmin ? () => setMyView(false) : undefined}
        history={{ full: historyComplete(dates, istToday(), windowDays, FULL_HISTORY_DAYS), loading: loadingHistory, load: () => void loadHistoryQuietly() }} />
    );
  }

  // ─── Admin workspace ──────────────────────────────────
  return (
    <AdminApp employees={employees} dates={dates} viewer={{ email: viewer.email, canEdit: viewer.canEdit === true, canManageAccess: viewer.canManageAccess === true }}
      statusOptions={statusOptions} lastUpdated={lastUpdated} refreshing={refreshing} onRefresh={() => loadData(true)}
      windowDays={windowDays} onLoadHistory={loadHistory} onMyView={() => setMyView(true)} />
  );
}

function ErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  useLightOnly();
  return (
    <div className="min-h-dvh grid place-items-center px-6" style={PETROL_VARS}>
      <div role="alert" className="max-w-md w-full text-center rounded-2xl p-8" style={{ background: C.surface, border: `1px solid ${C.border}`, boxShadow: "var(--shadow-xs), var(--shadow-sm)" }}>
        <span className="mx-auto w-12 h-12 rounded-full flex items-center justify-center" style={{ background: C.warnSoft, color: C.warn }}><TriangleAlert size={22} /></span>
        <h1 className="text-[20px] font-semibold mt-5">We could not load your workspace</h1>
        <p className="text-[13px] mt-2" style={{ color: C.text2 }}>{message}</p>
        <Button className="mt-6" onClick={onRetry}><RefreshCw size={15} /> Try again</Button>
      </div>
    </div>
  );
}
