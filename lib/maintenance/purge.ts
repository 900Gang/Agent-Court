import { count, lt, sql } from "drizzle-orm";
import { searchEvents, session } from "@/db/schema";
import type { Database } from "@/db/types";
import { SEARCH_EVENT_RETENTION_DAYS, SESSION_RETENTION_AFTER_EXPIRY_DAYS } from "@/lib/config/constants";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Thrown when the connection is not set up to purge. The message is plain words and safe to print. */
export class PurgeSetupError extends Error {
  override name = "PurgeSetupError";
}

/**
 * Both tables force row level security with a policy for the app role only. A connection that does not bypass it sees no
 * rows, so a purge would delete nothing and report 0 and 0 without any error. Refuse to run in that case.
 */
export async function assertBypassesRowSecurity(db: Database): Promise<void> {
  const rows = await db.execute<{ ok: boolean }>(
    sql`select (rolsuper or rolbypassrls) as ok from pg_roles where rolname = current_user`,
  );
  const first = (Array.isArray(rows) ? rows : (rows as unknown as { rows: { ok: boolean }[] }).rows)[0];
  if (first?.ok !== true) {
    throw new PurgeSetupError(
      "This connection is subject to row level security, so the purge would see no rows and delete nothing. Use the owner connection string in DATABASE_URL_DIRECT, and check that its role has the BYPASSRLS attribute.",
    );
  }
}

export interface PurgeResult {
  /** Rows of search_events older than the retention period: deleted, or only counted on a dry run. */
  searchEvents: number;
  /** Sessions that expired more than the retention period ago: deleted, or only counted on a dry run. */
  sessions: number;
  dryRun: boolean;
}

/**
 * Deletes what the privacy draft promises to delete (sections 2 and 5, AC-1112): search events older than 90 days, and
 * sign-in sessions that expired more than 30 days ago. A row exactly at the limit is kept; only an older one goes.
 *
 * The app role cannot delete search events on purpose (it has SELECT and INSERT only), and the app never deletes expired
 * sessions, so this runs from the owner's machine with the owner connection (`pnpm db:purge`), never from the app.
 * Both deletes run in one transaction: a failure leaves both tables as they were. With `dryRun` nothing is deleted and
 * the same counts are returned. It touches no other table and writes no audit row: the counts it returns are the record.
 * It logs nothing and never reads a query or a token: only the counts leave this function.
 */
export async function purgeOldData(
  db: Database,
  now: Date,
  opts: { dryRun?: boolean } = {},
): Promise<PurgeResult> {
  const dryRun = opts.dryRun === true;
  const searchCutoff = new Date(now.getTime() - SEARCH_EVENT_RETENTION_DAYS * DAY_MS);
  const sessionCutoff = new Date(now.getTime() - SESSION_RETENTION_AFTER_EXPIRY_DAYS * DAY_MS);

  return db.transaction(async (tx): Promise<PurgeResult> => {
    if (dryRun) {
      const [events] = await tx.select({ n: count() }).from(searchEvents).where(lt(searchEvents.createdAt, searchCutoff));
      const [sessions] = await tx.select({ n: count() }).from(session).where(lt(session.expiresAt, sessionCutoff));
      return { searchEvents: Number(events?.n ?? 0), sessions: Number(sessions?.n ?? 0), dryRun };
    }
    const events = await tx.delete(searchEvents).where(lt(searchEvents.createdAt, searchCutoff)).returning({ id: searchEvents.id });
    const sessions = await tx.delete(session).where(lt(session.expiresAt, sessionCutoff)).returning({ id: session.id });
    return { searchEvents: events.length, sessions: sessions.length, dryRun };
  });
}
