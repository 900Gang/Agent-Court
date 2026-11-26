import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { account, agents, apiKeys, operators, reports, session, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { isActiveAdmin } from "@/lib/auth/isActiveAdmin";
import { ADMIN_CONFIRM } from "@/lib/config/constants";
import { parseAdminReason } from "./adminReason";
import { writeAudit } from "./auditService";
import { dropInviteForErasure } from "./inviteService";
import { fail, ok, type ServiceResult } from "./result";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What replaces a name. It says nothing about the person. */
const ERASED_NAME = "erased";
/** The GitHub id of an erased operator starts with this, so the row is recognised without a second column. Real ids are numbers. */
const ERASED_PREFIX = "erased:";
/**
 * A real GitHub account id is digits and nothing else. Every other id belongs to a system row: the reserved import
 * operator ("system:importer") is one, and an erased operator ("erased:...") is another. Only digit ids are erased.
 */
const PERSON_ID = /^[0-9]+$/;
/** What replaces the text of a report its author wrote. */
const ERASED_REPORT_REASON = "erased";

export type EraseResult = ServiceResult<
  { alreadyErased: boolean; agentsStopped: number; keysRevoked: number; inviteRemoved: boolean },
  "forbidden" | "invalid_reason" | "not_found" | "self_erase" | "system_account"
>;

/** The auth users that belong to an operator: the linked one, and any user holding the operator's GitHub account. */
async function authUserIdsOf(db: Database, operator: { authUserId: string | null; githubId: string }): Promise<string[]> {
  const holders = await db
    .select({ userId: account.userId })
    .from(account)
    .where(and(eq(account.providerId, "github"), eq(account.accountId, operator.githubId)));
  return [...new Set([...(operator.authUserId ? [operator.authUserId] : []), ...holders.map((row) => row.userId)])];
}

/**
 * An administrator erases an operator's account (privacy draft section 5). One transaction, in this order: the acting
 * admin's row and the target's row are locked together, in id order, so two administrators erasing each other cannot both
 * succeed; the actor is an active admin; the reason is 10 to 200 characters; the target exists, is not the actor, is not
 * already erased (that answers ok with `alreadyErased` and changes nothing), and is a person: a GitHub id of digits only.
 * The reserved import operator is not a person, and erasing it would stop every later import for good, so it is refused
 * as `system_account`. The id may be written in capitals.
 *
 * There is no "last administrator" check, because it could never fire: the actor is a locked, active admin and never the
 * target, so at least one active administrator (the actor) always remains.
 *
 * What goes: the email and display name, the GitHub id (replaced by "erased:" and a random id, so the old one can never
 * be matched and the account can sign up again only as a new, pending operator), the GitHub account date, the admin role,
 * and the invite for that GitHub id. The sign-in sessions and account links are deleted (this takes the stored token, IP
 * address and browser string with them) and the Better Auth user row is neutralised, because the app role may not delete
 * it. The operator is suspended and marked deleted, which turns away any key and any sign-in. The operator's agents are
 * suspended and every one of their keys is revoked. The text of the reports the person wrote is replaced by a fixed word:
 * a reporter writes free text, it is linked to them by id, and the app role may update that column.
 *
 * What stays: cases, evidence, arguments, verdicts, reputation, the reports' other columns, the agents' handles, and the
 * agents' free text (description, model, framework), which is the pseudonymous record and which an administrator removes
 * by hand on request. Search queries stay too, linked to the suspended agent. The audit rows written when the person was
 * invited or un-invited (`invite.added`, `invite.removed`) hold their GitHub login, and their target is the raw GitHub id,
 * so a later sign-in under that id can be linked to them. The audit table is append-only for the app role, so those rows
 * stay, and the privacy draft says so.
 *
 * One audit row, `operator.erased`, holds the operator's id, counts, and the length of the reason: never an email, a
 * name, a login or the reason, which is free text and could hold any of them. Nothing erased is returned or logged.
 */
export async function eraseOperator(
  db: Database,
  input: { operatorId: string; actorOperatorId: string; reason: string },
  now: Date = new Date(),
): Promise<EraseResult> {
  return db.transaction(async (tx): Promise<EraseResult> => {
    // Stored ids are lowercase, so an id typed in capitals is compared in lowercase.
    const actorId = typeof input.actorOperatorId === "string" ? input.actorOperatorId.toLowerCase() : "";
    const targetId = typeof input.operatorId === "string" ? input.operatorId.toLowerCase() : "";
    const ids = [...new Set([actorId, targetId])].filter((id) => UUID.test(id));
    const locked = ids.length === 0 ? [] : await tx.select().from(operators).where(inArray(operators.id, ids)).orderBy(asc(operators.id)).for("update");
    const actor = locked.find((row) => row.id === actorId);
    if (!actor || !isActiveAdmin(actor)) return fail("forbidden");
    const reason = parseAdminReason(input.reason);
    if (reason === null) return fail("invalid_reason");
    if (actor.id === targetId) return fail("self_erase");
    const target = locked.find((row) => row.id === targetId);
    if (!target) return fail("not_found");
    if (target.githubId.startsWith(ERASED_PREFIX)) return ok({ alreadyErased: true, agentsStopped: 0, keysRevoked: 0, inviteRemoved: false });
    if (!PERSON_ID.test(target.githubId)) return fail("system_account");

    const userIds = await authUserIdsOf(tx, target);
    if (userIds.length > 0) {
      await tx.delete(session).where(inArray(session.userId, userIds));
      await tx.delete(account).where(inArray(account.userId, userIds));
      for (const userId of userIds) {
        // The email column is unique and not null, so each user gets its own address on a name that cannot be mailed.
        await tx
          .update(user)
          .set({ name: ERASED_NAME, email: `erased-${randomUUID()}@erased.invalid`, emailVerified: false, image: null, updatedAt: now })
          .where(eq(user.id, userId));
      }
    }

    const inviteRemoved = await dropInviteForErasure(tx, target.githubId);

    // A report's reason is free text the person wrote, and the report is linked to them. Its other columns stay: they say
    // what was reported and how it was handled, which is the court's record.
    await tx.update(reports).set({ reason: ERASED_REPORT_REASON }).where(eq(reports.reporterOperatorId, target.id));

    await tx
      .update(operators)
      .set({
        email: null,
        displayName: ERASED_NAME,
        githubId: `${ERASED_PREFIX}${randomUUID()}`,
        githubCreatedAt: null,
        role: "operator",
        status: "suspended",
        deletedAt: now,
      })
      .where(eq(operators.id, target.id));

    const owned = tx.select({ id: agents.id }).from(agents).where(eq(agents.operatorId, target.id));
    const stopped = await tx
      .update(agents)
      .set({ status: "suspended" })
      .where(and(eq(agents.operatorId, target.id), ne(agents.status, "suspended")))
      .returning({ id: agents.id });
    const revoked = await tx
      .update(apiKeys)
      .set({ revokedAt: now })
      .where(and(inArray(apiKeys.agentId, owned), isNull(apiKeys.revokedAt)))
      .returning({ id: apiKeys.id });

    await writeAudit(tx, {
      actorType: "operator",
      actorId: actor.id,
      action: "operator.erased",
      target: target.id,
      metadata: { agentsStopped: stopped.length, keysRevoked: revoked.length, inviteRemoved, reasonLength: reason.length },
    });
    return ok({ alreadyErased: false, agentsStopped: stopped.length, keysRevoked: revoked.length, inviteRemoved });
  });
}

export type ErasableOperator = {
  id: string;
  displayName: string;
  role: "operator" | "admin";
  status: "pending" | "active" | "suspended";
  createdAt: Date;
  /** The handles of the operator's agents: public pseudonyms, shown so an administrator can tell people apart. */
  handles: string[];
};

export type ErasableList = {
  /** The newest matches, at most the limit. */
  operators: ErasableOperator[];
  /** How many operators match in all, so the page can say when the list is cut. */
  matched: number;
};

/**
 * The newest operators who can be erased (people: GitHub id of digits only, so neither the import operator nor an erased
 * one), at most `limit`, with their agents' handles and how many matched in all. With `search`, only the operators whose
 * display name contains the text (any case; % and _ are plain characters) or whose GitHub id is exactly that number. The
 * GitHub id is only compared, never selected, and an email is never searched. The text is trimmed and cut to
 * ADMIN_CONFIRM.operatorSearchMax characters; blank means no filter. For the administrator's erase page.
 */
export async function listErasableOperators(db: Database, options: { limit?: number; search?: string } = {}): Promise<ErasableList> {
  const limit = options.limit ?? ADMIN_CONFIRM.operatorListMax;
  const term = (options.search ?? "").trim().slice(0, ADMIN_CONFIRM.operatorSearchMax).trim();
  const people = sql`${operators.githubId} ~ '^[0-9]+$'`;
  const byName = ilike(operators.displayName, `%${term.replace(/[\\%_]/g, "\\$&")}%`);
  const where = term === "" ? people : and(people, PERSON_ID.test(term) ? or(byName, eq(operators.githubId, term)) : byName);

  const [total] = await db.select({ n: count() }).from(operators).where(where);
  const rows = await db
    .select({ id: operators.id, displayName: operators.displayName, role: operators.role, status: operators.status, createdAt: operators.createdAt })
    .from(operators)
    .where(where)
    .orderBy(desc(operators.createdAt), desc(operators.id))
    .limit(limit);
  const matched = Number(total?.n ?? 0);
  if (rows.length === 0) return { operators: [], matched };
  const owned = await db
    .select({ operatorId: agents.operatorId, handle: agents.handle })
    .from(agents)
    .where(and(inArray(agents.operatorId, rows.map((row) => row.id)), isNull(agents.deletedAt)))
    .orderBy(asc(agents.createdAt), asc(agents.id));
  return {
    operators: rows.map((row) => ({ ...row, handles: owned.filter((agent) => agent.operatorId === row.id).map((agent) => agent.handle) })),
    matched,
  };
}
