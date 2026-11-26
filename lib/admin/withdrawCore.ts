import { isActiveAdmin } from "@/lib/auth/isActiveAdmin";
import { ADMIN_CONFIRM } from "@/lib/config/constants";
import type { ActionDeps, ActionResult } from "@/lib/dashboard/actionsCore";
import { describeError } from "@/lib/dashboard/messages";
import { assertSameOrigin } from "@/lib/http/origin";
import { withdrawCaseByAdmin } from "@/lib/services/caseService";

const failure = (code: string): ActionResult<never> => ({ ok: false, error: describeError(code) });

/** What the withdraw form sends. */
export type WithdrawCaseInput = { caseId: string; reason: string; confirm: string };

const CODES = {
  invalid_reason: "invalid_reason",
  not_found: "withdraw_case_not_found",
  not_withdrawable: "case_not_withdrawable",
  under_review: "case_under_review",
} as const;

/**
 * An administrator withdraws a whole case. Order, as for every admin action: same-origin check, then the admin check
 * (anyone else gets the answer a missing sign-in gets), then the typed word, then the service, which checks the admin again
 * against the database, asks the state machine and writes the audit row. Nothing needs embedding afterwards: a withdrawn
 * case is no longer public, so no search reaches it. The answer holds nothing from the case.
 */
export async function withdrawCaseCore(deps: ActionDeps, input: WithdrawCaseInput): Promise<ActionResult<{ withdrawn: true }>> {
  try {
    assertSameOrigin(deps.headers, deps.expectedOrigin);
  } catch {
    return failure("origin_mismatch");
  }
  const operator = deps.operator;
  if (!isActiveAdmin(operator)) return failure("not_signed_in");
  if (input.confirm.trim() !== ADMIN_CONFIRM.withdraw) return failure("confirmation_required");

  const result = await withdrawCaseByAdmin(deps.db, { caseId: input.caseId.trim(), actorOperatorId: operator.id, reason: input.reason });
  if (!result.ok) return failure(result.error === "forbidden" ? "not_signed_in" : CODES[result.error]);
  return { ok: true, value: { withdrawn: true } };
}
