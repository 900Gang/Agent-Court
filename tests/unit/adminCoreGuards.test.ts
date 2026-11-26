import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Operator } from "@/db/schema";
import type { ActionDeps } from "@/lib/dashboard/actionsCore";

// N11 Task 5 (AC-1111): the order of checks in front of the two irreversible administrator actions, tested by running
// them. The services are replaced by spies, so each test can say whether the service was reached at all: it must not be
// for a different origin, anyone who is not an active admin, or a missing confirmation word.

vi.mock("@/lib/services/erasureService", () => ({ eraseOperator: vi.fn() }));
vi.mock("@/lib/services/caseService", () => ({ withdrawCaseByAdmin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/dashboard/context", () => ({ buildActionDeps: vi.fn() }));

import { eraseOperatorFormAction, withdrawCaseFormAction } from "@/app/admin/actions";
import { eraseOperatorCore } from "@/lib/admin/eraseCore";
import { withdrawCaseCore } from "@/lib/admin/withdrawCore";
import { buildActionDeps } from "@/lib/dashboard/context";
import { withdrawCaseByAdmin } from "@/lib/services/caseService";
import { eraseOperator } from "@/lib/services/erasureService";

const eraseService = vi.mocked(eraseOperator);
const withdrawService = vi.mocked(withdrawCaseByAdmin);
const deps = vi.mocked(buildActionDeps);

const ORIGIN = "http://localhost:3000";
const NOW = new Date("2026-11-25T12:00:00.000Z");
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", role: "admin", status: "active", deletedAt: null } as unknown as Operator;
const TARGET = "22222222-2222-4222-8222-222222222222";
const REASON = "Erasure request ref 8812 from the person";

const actionDeps = (operator: Operator | null, over: Partial<ActionDeps> = {}): ActionDeps => ({
  db: {} as never,
  operator,
  headers: new Headers({ origin: ORIGIN }),
  expectedOrigin: ORIGIN,
  now: NOW,
  ...over,
});
const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : (result.error?.code ?? ""));
const notAdmins: Array<[string, Operator | null]> = [
  ["nobody signed in", null],
  ["an operator", { ...ADMIN, role: "operator" } as Operator],
  ["a pending admin", { ...ADMIN, status: "pending" } as Operator],
  ["a suspended admin", { ...ADMIN, status: "suspended" } as Operator],
  ["an admin marked deleted", { ...ADMIN, deletedAt: new Date("2026-10-20T00:00:00Z") } as Operator],
];

beforeEach(() => {
  vi.clearAllMocks();
  eraseService.mockResolvedValue({ ok: true, value: { alreadyErased: false, agentsStopped: 0, keysRevoked: 0, inviteRemoved: false } });
  withdrawService.mockResolvedValue({ ok: true, value: { caseId: TARGET, previousStatus: "open" } });
});

describe("eraseOperatorCore: the checks in front of the service", () => {
  const run = (operator: Operator | null, over: Partial<ActionDeps> = {}, input: Partial<{ operatorId: string; reason: string; confirm: string }> = {}) =>
    eraseOperatorCore(actionDeps(operator, over), { operatorId: TARGET, reason: REASON, confirm: "ERASE", ...input });

  it("reaches the service once, for an admin on the right origin who typed the word, with the admin's own id", async () => {
    expect(await run(ADMIN, {}, { operatorId: ` ${TARGET} `, confirm: " ERASE " })).toEqual({ ok: true, value: { alreadyErased: false } });
    expect(eraseService).toHaveBeenCalledTimes(1);
    expect(eraseService).toHaveBeenCalledWith(expect.anything(), { operatorId: TARGET, actorOperatorId: ADMIN.id, reason: REASON }, NOW);
  });

  it.each([
    ["a different origin", new Headers({ origin: "https://evil.example" })],
    ["no origin", new Headers()],
  ])("never reaches the service with %s, even for an admin, and answers origin_mismatch", async (_label, headers) => {
    expect(codeOf(await run(ADMIN, { headers }))).toBe("origin_mismatch");
    expect(codeOf(await run(null, { headers }))).toBe("origin_mismatch");
    expect(eraseService).not.toHaveBeenCalled();
  });

  it.each(notAdmins)("never reaches the service for %s, and answers as a missing sign-in", async (_label, operator) => {
    expect(codeOf(await run(operator))).toBe("not_signed_in");
    expect(eraseService).not.toHaveBeenCalled();
  });

  it("checks the admin before the typed word: a non-admin with the wrong word is told about the sign-in, not the word", async () => {
    expect(codeOf(await run(null, {}, { confirm: "nope" }))).toBe("not_signed_in");
    expect(eraseService).not.toHaveBeenCalled();
  });

  it.each(["", "erase", "ERASED", "WITHDRAW", "  "])("never reaches the service when the word is %j", async (confirm) => {
    expect(codeOf(await run(ADMIN, {}, { confirm }))).toBe("confirmation_required");
    expect(eraseService).not.toHaveBeenCalled();
  });

  it("turns the service's forbidden into the sign-in answer, and every other refusal into its own fixed code", async () => {
    const table = { forbidden: "not_signed_in", invalid_reason: "invalid_reason", not_found: "operator_not_found", self_erase: "cannot_erase_self", system_account: "cannot_erase_system_account" } as const;
    for (const [error, code] of Object.entries(table)) {
      eraseService.mockResolvedValueOnce({ ok: false, error: error as keyof typeof table });
      expect(codeOf(await run(ADMIN))).toBe(code);
    }
  });
});

describe("withdrawCaseCore: the checks in front of the service", () => {
  const run = (operator: Operator | null, over: Partial<ActionDeps> = {}, input: Partial<{ caseId: string; reason: string; confirm: string }> = {}) =>
    withdrawCaseCore(actionDeps(operator, over), { caseId: TARGET, reason: REASON, confirm: "WITHDRAW", ...input });

  it("reaches the service once, for an admin on the right origin who typed the word, with the admin's own id", async () => {
    expect(await run(ADMIN, {}, { caseId: ` ${TARGET} `, confirm: " WITHDRAW " })).toEqual({ ok: true, value: { withdrawn: true } });
    expect(withdrawService).toHaveBeenCalledTimes(1);
    expect(withdrawService).toHaveBeenCalledWith(expect.anything(), { caseId: TARGET, actorOperatorId: ADMIN.id, reason: REASON });
  });

  it.each([
    ["a different origin", new Headers({ origin: "https://evil.example" })],
    ["no origin", new Headers()],
  ])("never reaches the service with %s, even for an admin, and answers origin_mismatch", async (_label, headers) => {
    expect(codeOf(await run(ADMIN, { headers }))).toBe("origin_mismatch");
    expect(codeOf(await run(null, { headers }))).toBe("origin_mismatch");
    expect(withdrawService).not.toHaveBeenCalled();
  });

  it.each(notAdmins)("never reaches the service for %s, and answers as a missing sign-in", async (_label, operator) => {
    expect(codeOf(await run(operator))).toBe("not_signed_in");
    expect(withdrawService).not.toHaveBeenCalled();
  });

  it("checks the admin before the typed word", async () => {
    expect(codeOf(await run(null, {}, { confirm: "nope" }))).toBe("not_signed_in");
    expect(withdrawService).not.toHaveBeenCalled();
  });

  it.each(["", "withdraw", "WITHDRAWN", "ERASE", "  "])("never reaches the service when the word is %j", async (confirm) => {
    expect(codeOf(await run(ADMIN, {}, { confirm }))).toBe("confirmation_required");
    expect(withdrawService).not.toHaveBeenCalled();
  });
});

describe("the form actions: what goes to the core, and what goes into the address", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };
  const redirected = async (run: () => Promise<void>): Promise<string> => {
    try {
      await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.startsWith("REDIRECT ")) return message.slice("REDIRECT ".length);
      throw error;
    }
    throw new Error("expected a redirect");
  };

  beforeEach(() => deps.mockResolvedValue(actionDeps(ADMIN)));

  it("erase: sends the three fields through the core to the service, and comes back with only a fixed marker", async () => {
    const url = await redirected(() => eraseOperatorFormAction(form({ operatorId: TARGET, reason: REASON, confirm: "ERASE" })));
    expect(eraseService).toHaveBeenCalledWith(expect.anything(), { operatorId: TARGET, actorOperatorId: ADMIN.id, reason: REASON }, NOW);
    expect(url).toBe("/admin/erase?done=1");
  });

  it("erase: says so when the operator was erased before", async () => {
    eraseService.mockResolvedValueOnce({ ok: true, value: { alreadyErased: true, agentsStopped: 0, keysRevoked: 0, inviteRemoved: false } });
    expect(await redirected(() => eraseOperatorFormAction(form({ operatorId: TARGET, reason: REASON, confirm: "ERASE" })))).toBe("/admin/erase?already=1");
  });

  it("erase: a refusal comes back with an error code only, never the id or the reason", async () => {
    const url = await redirected(() => eraseOperatorFormAction(form({ operatorId: TARGET, reason: REASON, confirm: "nope" })));
    expect(url).toBe("/admin/erase?error=confirmation_required");
    expect(eraseService).not.toHaveBeenCalled();
    eraseService.mockResolvedValueOnce({ ok: false, error: "not_found" });
    const refused = await redirected(() => eraseOperatorFormAction(form({ operatorId: TARGET, reason: REASON, confirm: "ERASE" })));
    expect(refused).toBe("/admin/erase?error=operator_not_found");
    for (const value of [TARGET, REASON, "8812"]) expect(refused).not.toContain(value);
  });

  it("erase: a form with no fields is refused before the service", async () => {
    expect(await redirected(() => eraseOperatorFormAction(new FormData()))).toBe("/admin/erase?error=confirmation_required");
    expect(eraseService).not.toHaveBeenCalled();
  });

  it("withdraw: sends the three fields through the core to the service, and comes back with only a fixed marker", async () => {
    const url = await redirected(() => withdrawCaseFormAction(form({ caseId: TARGET, reason: REASON, confirm: "WITHDRAW" })));
    expect(withdrawService).toHaveBeenCalledWith(expect.anything(), { caseId: TARGET, actorOperatorId: ADMIN.id, reason: REASON });
    expect(url).toBe("/admin/redact?withdrawn=1");
  });

  it("withdraw: a refusal comes back with an error code only", async () => {
    const wrongWord = await redirected(() => withdrawCaseFormAction(form({ caseId: TARGET, reason: REASON, confirm: "nope" })));
    expect(wrongWord).toBe("/admin/redact?error=confirmation_required");
    expect(withdrawService).not.toHaveBeenCalled();
    withdrawService.mockResolvedValueOnce({ ok: false, error: "under_review" });
    const refused = await redirected(() => withdrawCaseFormAction(form({ caseId: TARGET, reason: REASON, confirm: "WITHDRAW" })));
    expect(refused).toBe("/admin/redact?error=case_under_review");
    for (const value of [TARGET, REASON]) expect(refused).not.toContain(value);
  });

  it("neither action reaches a service for a signed-out visitor", async () => {
    deps.mockResolvedValue(actionDeps(null));
    expect(await redirected(() => eraseOperatorFormAction(form({ operatorId: TARGET, reason: REASON, confirm: "ERASE" })))).toBe("/admin/erase?error=not_signed_in");
    expect(await redirected(() => withdrawCaseFormAction(form({ caseId: TARGET, reason: REASON, confirm: "WITHDRAW" })))).toBe("/admin/redact?error=not_signed_in");
    expect(eraseService).not.toHaveBeenCalled();
    expect(withdrawService).not.toHaveBeenCalled();
  });
});
