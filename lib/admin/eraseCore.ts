import { isActiveAdmin } from "@/lib/auth/isActiveAdmin";
import { ADMIN_CONFIRM } from "@/lib/config/constants";
import type { ActionDeps, ActionResult } from "@/lib/dashboard/actionsCore";
import { describeError } from "@/lib/dashboard/messages";
import { assertSameOrigin } from "@/lib/http/origin";
import { eraseOperator } from "@/lib/services/erasureService";

const failure = (code: string): ActionResult<never> => ({ ok: false, error: describeError(code) });

/** What the erase form sends. */
export type EraseOperatorInput = { operatorId: string; reason: string; confirm: string };

const CODES = {
  invalid_reason: "invalid_reason",
  not_found: "operator_not_found",
  self_erase: "cannot_erase_self",
  system_account: "cannot_erase_system_account",
} as const;

/**
 * An administrator erases an operator's account. Order, as for every admin action: same-origin check, then the admin check
 * (anyone else gets the answer a missing sign-in gets), then the typed word, then the service, which checks the admin again
 * against the database, locks the rows and writes the audit row. The answer says whether the account was already erased
 * and nothing else: no email, name or id that was erased is ever sent back.
 */
export async function eraseOperatorCore(deps: ActionDeps, input: EraseOperatorInput): Promise<ActionResult<{ alreadyErased: boolean }>> {
  try {
    assertSameOrigin(deps.headers, deps.expectedOrigin);
  } catch {
    return failure("origin_mismatch");
  }
  const operator = deps.operator;
  if (!isActiveAdmin(operator)) return failure("not_signed_in");
  if (input.confirm.trim() !== ADMIN_CONFIRM.erase) return failure("confirmation_required");

  const result = await eraseOperator(deps.db, { operatorId: input.operatorId.trim(), actorOperatorId: operator.id, reason: input.reason }, deps.now);
  if (!result.ok) return failure(result.error === "forbidden" ? "not_signed_in" : CODES[result.error]);
  return { ok: true, value: { alreadyErased: result.value.alreadyErased } };
}
