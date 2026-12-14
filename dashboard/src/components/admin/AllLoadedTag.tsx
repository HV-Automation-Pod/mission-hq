"use client";

import { History } from "lucide-react";
import { C, Pill, Tooltip } from "@/components/ui";
import { useAdmin } from "./context";

/**
 * What an unanswered-days count covers.
 *
 * Those counts take in EVERY loaded day, whatever period the page is set to, until the
 * admin picks a period. Cutting them to the month on screen would hide an old gap and make
 * a person look cleaner than they are, so they are left whole, and this tag says so.
 */
export function useAllLoadedHint(): string {
  const { history } = useAdmin();
  const reach = history.full ? "everything on record" : history.days <= 90 ? "the last 90 days" : `the last ${Math.round(history.days / 30)} months`;
  return `Counts every unanswered day in ${reach}, not only the period above. Pick a period to narrow it.`;
}

/** A small "All loaded" pill, for a card's corner. */
export function AllLoadedTag() {
  const hint = useAllLoadedHint();
  return (
    <Tooltip label={hint} side="bottom" align="end" width={230}>
      <span tabIndex={0}><Pill color={C.text2} bg={C.inset} className="!py-0.5 !px-2 !text-[11px] gap-1"><History size={11} aria-hidden /> All loaded</Pill></span>
    </Tooltip>
  );
}
