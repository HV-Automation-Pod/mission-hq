import type { AdminData } from "@/lib/domain/access-types";
import { apiGet } from "./client";
import { readCache, writeCache } from "./cache";

/**
 * Access list, directory, jobs, people and groups. Admins only: the server checks.
 *
 * An admin's screen needs this AND the attendance payload. Fetching it only
 * after the second one lands (when AdminApp mounts) put the two requests in a
 * row; `prefetchAdminData()` lets the dashboard start it at the same moment.
 * The prefetch is used once, and only while fresh.
 */
const PREFETCH_TTL = 15_000;
let early: { at: number; promise: Promise<AdminData> } | null = null;

export function prefetchAdminData() {
  const promise = apiGet<AdminData>("/api/admin");
  promise.catch(() => { /* the consumer reports it; an unused prefetch stays quiet */ });
  early = { at: Date.now(), promise };
}

export async function fetchAdminData(): Promise<AdminData> {
  const hit = early;
  early = null;
  const data = await (hit && Date.now() - hit.at < PREFETCH_TTL ? hit.promise : apiGet<AdminData>("/api/admin"));
  void writeCache("admin", data);
  return data;
}

/** The last admin payload from this tab, to paint while the fresh one loads. */
export const cachedAdminData = () => readCache<AdminData>("admin");

export type ReportDirectory = {
  hrbps: { id: string; name: string }[];
  byEmail: Record<string, { hrbps: string[] }>;
};

/**
 * HRBPs and reporting managers, for the report export.
 *
 * Fetched ahead of the dialog (`fetchReportDirectory()` is also the prefetch):
 * asked for only when the dialog opened, the dialog appeared empty and then grew
 * by five rows. It changes rarely, so a few minutes' reuse is safe; a failed
 * attempt is forgotten so "Try again" really tries again.
 */
const DIRECTORY_TTL = 5 * 60_000;
let directory: { at: number; promise: Promise<ReportDirectory>; value?: ReportDirectory } | null = null;

export function fetchReportDirectory(): Promise<ReportDirectory> {
  if (directory && Date.now() - directory.at < DIRECTORY_TTL) return directory.promise;
  const entry: NonNullable<typeof directory> = { at: Date.now(), promise: apiGet<ReportDirectory>("/api/admin/report-directory") };
  directory = entry;
  entry.promise.then((v) => { entry.value = v; }, () => { if (directory === entry) directory = null; });
  return entry.promise;
}

/** The directory if it has already arrived, so the dialog can open with it in hand. */
export const peekReportDirectory = (): ReportDirectory | null =>
  directory && Date.now() - directory.at < DIRECTORY_TTL ? directory.value ?? null : null;
