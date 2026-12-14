/** What the dashboard hands the Slack report sender. Mirrors the edge function's `render.ts`. */
export type ReportPerson = {
  name: string;
  department: string;
  /** The HRBPs who look after this person; a person can have more than one. */
  hrbps: string[];
  days: number;
  /** Already worded: "3, 4 and 5 December", or "Sep: 12 · Oct: 21". */
  detail: string;
};

export type SlackReport = {
  /** "Everyone", or the HRBP's name. */
  title: string;
  kind: "all" | "hrbp";
  people: ReportPerson[];
};

export type SlackReportRequest = { period: string; scope: string; reports: SlackReport[] };
