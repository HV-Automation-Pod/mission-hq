"use client";

import { useState } from "react";
import { format, parseISO } from "date-fns";
import { History, Info } from "lucide-react";
import { Button, C, Tooltip } from "@/components/ui";
import { earliestOf } from "@/lib/domain/analytics";
import { useAdmin } from "./context";

/**
 * How far back the data on this page reaches, on every page.
 *
 * Only 90 days load at first, and a screen that does not say so reads as the whole
 * history: a person with "0 missing" might simply have nothing in the window. The
 * admin can go further back at any time, and what is loaded stays loaded.
 *
 * Kept to one short pill, with the longer explanation in a tooltip, so it informs
 * without competing with the page's own heading.
 */
export function HistoryNote() {
  const { history, dates, route, setFilter } = useAdmin();
  // Which button was pressed, so only that one says it is loading while the other waits, disabled.
  const [which, setWhich] = useState<"more" | "all" | null>(null);
  const since = earliestOf(dates);
  if (!since) return null;
  // Overview, Analytics, People, Teams and Needs attention follow the period picker; a person's own page uses everything loaded.
  const byPeriod = route.page !== "people" || !route.member;
  const span = history.full ? "All time" : history.days <= 90 ? "Last 90 days" : `Last ${Math.round(history.days / 30)} months`;
  const explain = byPeriod
    ? "The figures follow the period you pick below. Loading more months only lets you look further back."
    : "The figures on this page cover everything that is loaded.";
  const small = { minHeight: 32, padding: "0 12px", fontSize: 12.5 } as const;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2" role="status">
      <Tooltip label={explain} side="bottom" width={260}>
        <span tabIndex={0} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[12.5px] cursor-default"
          style={{ background: C.inset, color: C.text2, border: `1px solid ${C.border}` }}>
          <History size={13} aria-hidden />
          <span>Data: {span} <span style={{ color: C.muted }}>· since {format(parseISO(since), "d MMM yyyy")}</span></span>
          <Info size={12} aria-hidden style={{ color: C.muted }} />
        </span>
      </Tooltip>
      {!history.full && (
        <>
          <Button variant="outline" style={small} disabled={history.loading} onClick={() => { setWhich("more"); void history.load(); }}>
            {history.loading && which === "more" ? "Loading…" : "Load 3 more months"}
          </Button>
          <Button variant="outline" style={small} disabled={history.loading} onClick={() => { setWhich("all"); void history.load(true).then((ok) => { if (ok) setFilter({ period: "all" }); }); }}>
            {history.loading && which === "all" ? "Loading…" : "Load all time"}
          </Button>
        </>
      )}
    </div>
  );
}
