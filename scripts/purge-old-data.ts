import path from "node:path";
import { fileURLToPath } from "node:url";
import { SEARCH_EVENT_RETENTION_DAYS, SESSION_RETENTION_AFTER_EXPIRY_DAYS } from "@/lib/config/constants";

// Usage:
//   pnpm db:purge --dry-run   count what would be deleted, delete nothing
//   pnpm db:purge             delete search events older than 90 days and sessions that expired more than 30 days ago
//
// Run by the owner, by hand, at least every 30 days (runbook "Purge old data", AC-1112). It connects with the OWNER
// connection string, DATABASE_URL_DIRECT, the same one migrations and the role audit use, because the application role
// may not delete these rows. It writes no audit row: the printed counts are the record.

export function parsePurgeArgs(argv: string[]): { dryRun: boolean } | { error: string } {
  let dryRun = false;
  for (const argument of argv) {
    if (argument === "--dry-run") dryRun = true;
    else return { error: "Unknown option. The only option is --dry-run." };
  }
  return { dryRun };
}

async function main(): Promise<void> {
  const parsed = parsePurgeArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(parsed.error);
    process.exitCode = 1;
    return;
  }
  // Same as scripts/live-db-check.ts: the owner address is read here, once, from DATABASE_URL_DIRECT.
  const ownerUrl = process.env.DATABASE_URL_DIRECT;
  if (!ownerUrl) throw new Error("DATABASE_URL_DIRECT (the owner connection string) must be set");

  const { createDb } = await import("@/db/client");
  const { assertBypassesRowSecurity, purgeOldData } = await import("@/lib/maintenance/purge");

  const db = createDb(ownerUrl);
  try {
    await assertBypassesRowSecurity(db);
    const now = new Date();
    const result = await purgeOldData(db, now, { dryRun: parsed.dryRun });
    const verb = result.dryRun ? "would delete" : "deleted";
    console.log(`${now.toISOString()}${result.dryRun ? " (dry run, nothing deleted)" : ""}`);
    console.log(`search events older than ${SEARCH_EVENT_RETENTION_DAYS} days: ${verb} ${result.searchEvents}`);
    console.log(`sessions expired more than ${SESSION_RETENTION_AFTER_EXPIRY_DAYS} days ago: ${verb} ${result.sessions}`);
  } finally {
    await db.$client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    // Plain words only. A database error can carry an address or a value, so report its SQLSTATE code and nothing else.
    const code = (error as { code?: unknown } | null)?.code;
    const known = error instanceof Error && (error.name === "PurgeSetupError" || error.message.startsWith("DATABASE_URL_DIRECT"));
    console.error(
      known
        ? (error as Error).message
        : `Purge failed${typeof code === "string" ? ` (${code})` : ""}. Nothing was deleted: both deletes run in one transaction.`,
    );
    process.exitCode = 1;
  });
}
