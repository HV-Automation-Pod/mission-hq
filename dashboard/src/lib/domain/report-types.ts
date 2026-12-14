/** What the dashboard hands the Slack report sender. Mirrors the edge function's `render.ts`. */
export type ReportPerson = {
  name: string;
  department: string;
  hrbp?: string;
  days: number;
  /** Already worded: "3, 4 and 5 December", or "Sep: 12 · Oct: 21". */
  detail: string;
};

export type SlackReport = {
  /** "Everyone", or the HRBP's name. */
  title: string;
  kind: "all" | "hrbp";
  breakdown?: { label: string; people: number; days: number }[];
  people: ReportPerson[];
};

export type SlackReportRequest = { period: string; scope: string; reports: SlackReport[] };
