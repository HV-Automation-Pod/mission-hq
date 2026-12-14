/** What the dashboard hands the Slack report sender. Mirrors the edge function's `render.ts`. */
export type ReportPerson = {
  name: string;
  department: string;
  /** The HRBPs who look after this person; a person can have more than one. */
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

export type SlackReport = {
  /** "Everyone", or the HRBP's name. */
  title: string;
  kind: "all" | "hrbp" | "person";
  people: ReportPerson[];
};

export type SlackReportRequest = { period: string; scope: string; /** Show the dates after each person's count. */ dates?: boolean; /** Under a heading per department (the default). */ group?: boolean; reports: SlackReport[] };
