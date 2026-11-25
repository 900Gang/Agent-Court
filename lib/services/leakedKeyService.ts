import { and, eq, isNull } from "drizzle-orm";
import { agents, apiKeys, auditLog, notificationLog, operators } from "@/db/schema";
import type { Database } from "@/db/types";
import { hashApiKey } from "@/lib/auth/apiKey";
import { logger } from "@/lib/config/logger";
import { safeErrorFields } from "@/lib/config/safeError";
import { keyLeakedMessage } from "@/emails/keyLeaked";
import type { EmailProvider } from "@/lib/email/provider";
import { isOurToken, type ReportItem } from "@/lib/github/secretScanning";
import { writeAudit } from "./auditService";

// What happens to a key that GitHub reports as public (N11, AC-1109). Every reported token is treated as compromised: the
// key behind it is revoked now, once, and its operator is told once. The token is a string to hash and nothing more: it is
// never stored, logged, emailed or returned.

export type LeakSummary = {
  /** Items in the report. */
  items: number;
  /** Items that are not in our key format, which change nothing. */
  ignored: number;
  /** Tokens in our format that match no key we hold. */
  unknown: number;
  /** Keys that were live and are now revoked. */
  revoked: number;
  /** Keys that were already revoked or already expired: nothing to do. */
  alreadyInactive: number;
  /** Emails sent to operators. */
  notified: number;
};

export type LeakDeps = {
  /** The mail provider. Null: operators are not emailed. */
  mailer: EmailProvider | null;
  /** The site's own address, for the one link. Null: operators are not emailed. */
  baseUrl: string | null;
  now?: Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Revokes the keys behind the reported tokens. The same token twice in one report counts once. */
export async function handleLeakedTokens(db: Database, report: ReportItem[], deps: LeakDeps): Promise<LeakSummary> {
  const now = deps.now ?? new Date();
  const summary: LeakSummary = { items: report.length, ignored: 0, unknown: 0, revoked: 0, alreadyInactive: 0, notified: 0 };
  const seen = new Set<string>();

  for (const item of report) {
    if (!isOurToken(item.token)) {
      summary.ignored += 1;
      continue;
    }
    if (seen.has(item.token)) continue;
    seen.add(item.token);

    const [found] = await db
      .select({
        id: apiKeys.id,
        agentId: apiKeys.agentId,
        prefix: apiKeys.keyPrefix,
        revokedAt: apiKeys.revokedAt,
        expiresAt: apiKeys.expiresAt,
        handle: agents.handle,
        operatorId: agents.operatorId,
      })
      .from(apiKeys)
      .innerJoin(agents, eq(agents.id, apiKeys.agentId))
      .where(eq(apiKeys.keyHash, hashApiKey(item.token)))
      .limit(1);
    if (!found) {
      summary.unknown += 1;
      continue;
    }
    if (found.revokedAt !== null || (found.expiresAt !== null && found.expiresAt.getTime() <= now.getTime())) {
      summary.alreadyInactive += 1;
      // A key that an earlier report revoked may not have got its notice: the mail provider can fail after the key is
      // revoked, and a repeated report is the only chance to try again. Only keys revoked by a leak report qualify (they have
      // a key.leaked audit row), never keys an operator revoked on purpose. The once-only claim in notifyOperator keeps this
      // to one email however many reports arrive.
      if (found.revokedAt !== null && (await wasRevokedByLeak(db, found.id))) {
        if (await notifyOperator(db, deps, { keyId: found.id, agentId: found.agentId, prefix: found.prefix, handle: found.handle, operatorId: found.operatorId })) {
          summary.notified += 1;
        }
      }
      continue;
    }

    const revokedNow = await db.transaction(async (tx) => {
      const [done] = await tx
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.id, found.id), isNull(apiKeys.revokedAt)))
        .returning({ id: apiKeys.id });
      if (!done) return false; // another report revoked it between our read and our write
      await writeAudit(tx, {
        actorType: "system",
        actorId: null,
        action: "key.leaked",
        target: found.id,
        metadata: { agentId: found.agentId, ...(item.source ? { source: item.source } : {}) },
      });
      return true;
    });
    if (!revokedNow) {
      summary.alreadyInactive += 1;
      continue;
    }
    summary.revoked += 1;

    if (await notifyOperator(db, deps, { keyId: found.id, agentId: found.agentId, prefix: found.prefix, handle: found.handle, operatorId: found.operatorId })) {
      summary.notified += 1;
    }
  }
  return summary;
}

/** Whether this key was revoked because of a leak report, which leaves a key.leaked audit row naming the key. */
async function wasRevokedByLeak(db: Database, keyId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, "key.leaked"), eq(auditLog.target, keyId)))
    .limit(1);
  return row !== undefined;
}

/** Emails the operator once for this key. Returns whether a message was sent. Never throws. */
async function notifyOperator(
  db: Database,
  deps: LeakDeps,
  key: { keyId: string; agentId: string; prefix: string; handle: string; operatorId: string },
): Promise<boolean> {
  if (!deps.mailer || !deps.baseUrl || !UUID.test(key.agentId)) return false;
  try {
    const [operator] = await db
      .select({ email: operators.email, status: operators.status, deletedAt: operators.deletedAt })
      .from(operators)
      .where(eq(operators.id, key.operatorId))
      .limit(1);
    if (!operator || operator.email === null || operator.status !== "active" || operator.deletedAt !== null) return false;

    // The same once-only claim as the other notices: a repeated report sends one email.
    const [claim] = await db
      .insert(notificationLog)
      .values({ kind: "key_leaked", targetId: key.keyId, operatorId: key.operatorId })
      .onConflictDoNothing()
      .returning({ id: notificationLog.id });
    if (!claim) return false;

    const link = `${deps.baseUrl.replace(/\/+$/, "")}/dashboard/agents/${key.agentId}/keys`;
    try {
      await deps.mailer.send(keyLeakedMessage({ prefix: key.prefix, agentHandle: key.handle, link, to: operator.email }));
      return true;
    } catch (error) {
      logger.warn("leaked key notice failed", safeErrorFields(error));
      try {
        await db.delete(notificationLog).where(eq(notificationLog.id, claim.id));
      } catch {
        // The claim stays; the operator is not mailed twice. The key is revoked either way.
      }
      return false;
    }
  } catch (error) {
    logger.warn("leaked key notice failed", safeErrorFields(error));
    return false;
  }
}
