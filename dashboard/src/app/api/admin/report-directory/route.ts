import { getViewer } from "@/lib/server/session";
import { fail, messageOf, ok } from "@/lib/server/respond";
import { getReportDirectory } from "@/lib/server/admin-queries";

/**
 * Who each person's HRBP and reporting manager is, for the report export.
 *
 * Its own route rather than part of /api/admin: it is only needed when the
 * export dialog opens, and the first screen should not wait on it. Admins only,
 * checked here for the same reason as there.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  let viewer;
  try {
    viewer = await getViewer();
  } catch {
    return fail(503, "Could not check your access. Try again in a moment.");
  }
  if (!viewer) return fail(401, "Sign in with your HyperVerge account");
  if (viewer.role !== "admin") return fail(403, "Admins only");

  try {
    return ok(await getReportDirectory());
  } catch (err) {
    return fail(500, messageOf(err, "Unknown error"));
  }
}
