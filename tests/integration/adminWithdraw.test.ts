import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { argumentsTable, cases, operators, type Operator } from "@/db/schema";
import { withdrawCaseCore } from "@/lib/admin/withdrawCore";
import { IMPORT } from "@/lib/config/constants";
import type { ActionDeps } from "@/lib/dashboard/actionsCore";
import { describeError } from "@/lib/dashboard/messages";
import { ensureImporter } from "@/lib/import/identity";
import { parseManifestEntry } from "@/lib/import/manifest";
import type { EmbeddingProvider } from "@/lib/embeddings/provider";
import { parseSearchQuery } from "@/lib/schemas/search";
import { getCase, withdrawCaseByAdmin } from "@/lib/services/caseService";
import { embedCase } from "@/lib/services/embeddingService";
import { importCase } from "@/lib/services/importService";
import { getReputation, releaseDue, tierOf } from "@/lib/services/reputationService";
import { getPublicAgentView, getPublicCaseView, listHomeCases, searchPublic } from "@/lib/services/observerService";
import { searchCases, searchKeyword } from "@/lib/services/searchService";
import { issueVerdict } from "@/lib/services/verdictService";
import { createTestDb, type TestDb } from "../helpers/db";
import { unitVector } from "../helpers/embeddings";
import { createFixtures } from "../helpers/fixtures";
import { passGate } from "../helpers/gates";
import { entryFor } from "../helpers/importEntries";

// N11 Task 5 (AC-1111): an administrator withdraws a whole case. The state machine decides which states allow it; every
// public read goes through the case status, so the case, its arguments and its verdict leave every page and search.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const ORIGIN = "http://localhost:3000";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const REASON = "Takedown request ref 4471, whole case";
const WORD = "zzquuxword";
let issueNumber = 9000;

beforeAll(async () => {
  t = await createTestDb();
  await t.sql("set role app_server");
  f = createFixtures(t);
});

afterAll(async () => {
  await t.sql("reset role");
  await t.close();
});

async function makeAdmin(role: "operator" | "admin" = "admin", status: "active" | "pending" | "suspended" = "active"): Promise<Operator> {
  const [row] = await t.db.insert(operators).values({ githubId: f.uniq("gh"), displayName: "Admin Ada", email: "ada@example.test", role, status }).returning();
  return row;
}

const withdraw = (admin: Operator, caseId: string, reason: string = REASON) => withdrawCaseByAdmin(t.db, { caseId, actorOperatorId: admin.id, reason });

type Status = "open" | "argued" | "resolved" | "closed_unresolved" | "under_appeal" | "held" | "rejected" | "withdrawn";

/** A native case in the given state, with one evidence item and one argument, all carrying WORD. */
async function nativeCase(status: Status) {
  const filer = await f.makeAgent();
  const c = await f.insertCase(filer.actor.agentId, {
    status: "open",
    title: `Retry loop ${WORD} never stops`,
    summary: "The agent retries forever.",
    expected: "It stops.",
    actual: "It never stops.",
    publishedAt: new Date("2026-10-01T00:00:00Z"),
  });
  await f.insertEvidence(c.id, "active");
  const author = await f.makeAgent();
  const argument = await f.insertArgument(c.id, author.actor.agentId, "active");
  if (status === "resolved" || status === "under_appeal") {
    f.unwrap(await issueVerdict(t.db, passGate, filer.operator, { caseId: c.id, winningArgumentId: argument.id }));
  }
  await t.db.update(cases).set({ status }).where(eq(cases.id, c.id));
  return { c, filer, author, argument };
}

async function importedCase() {
  const importer = await ensureImporter(t.db);
  const entry = f.unwrap(parseManifestEntry({ ...entryFor(++issueNumber), title: `Imported loop ${WORD} repeats the call` }));
  const result = f.unwrap(await importCase(t.db, passGate, entry));
  return { importer, entry, caseId: result.caseId };
}

const statusOf = async (id: string) => (await t.sql("select status from cases where id = $1", [id]))[0].status as string;
const audits = (action: string) => f.count("audit_log where action = $1", [action]);

function codeOf(result: { ok: boolean; error?: { code: string } }): string {
  if (result.ok) throw new Error("expected a failure");
  return result.error?.code ?? "";
}


describe("withdrawCaseByAdmin: the states that allow it", () => {
  it.each(["open", "argued", "resolved", "closed_unresolved"] as const)("withdraws a %s case, keeps the row, and audits it with ids only", async (status) => {
    const admin = await makeAdmin();
    const s = await nativeCase(status);
    const before = await audits("case.withdrawn_by_admin");
    const result = f.unwrap(await withdraw(admin, s.c.id));
    expect(result).toEqual({ caseId: s.c.id, previousStatus: status });
    expect(await statusOf(s.c.id)).toBe("withdrawn");
    expect(await audits("case.withdrawn_by_admin")).toBe(before + 1);

    const [row] = await t.sql("select actor_type, actor_id, target, metadata from audit_log where action = 'case.withdrawn_by_admin' and target = $1", [s.c.id]);
    expect(row.actor_type).toBe("operator");
    expect(row.actor_id).toBe(admin.id);
    expect(row.metadata).toEqual({ caseId: s.c.id, previousStatus: status, source: "native", reasonLength: REASON.length, pointsVoided: status === "resolved" ? 1 : 0 });
    const dump = JSON.stringify(row);
    for (const secret of [REASON, "Takedown", "4471", WORD, "Retry loop", admin.email ?? "", admin.displayName]) expect(dump).not.toContain(secret);
  });

  it("changes nothing but the status: the text, the evidence, the argument and the verdict stay", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("resolved");
    const rowsBefore = JSON.stringify(await t.sql("select title, summary, expected, actual, source, source_url, created_at, published_at from cases where id = $1", [s.c.id]));
    const verdictsBefore = JSON.stringify(await t.sql("select id, status, winning_argument_id from verdicts where case_id = $1", [s.c.id]));
    const reputationBefore = await f.count("reputation_events");
    f.unwrap(await withdraw(admin, s.c.id));
    expect(JSON.stringify(await t.sql("select title, summary, expected, actual, source, source_url, created_at, published_at from cases where id = $1", [s.c.id]))).toBe(rowsBefore);
    expect(JSON.stringify(await t.sql("select id, status, winning_argument_id from verdicts where case_id = $1", [s.c.id]))).toBe(verdictsBefore);
    expect(await f.count("evidence where case_id = $1 and status = 'active'", [s.c.id])).toBe(1);
    expect(await f.count("arguments where case_id = $1", [s.c.id])).toBe(1);
    expect((await t.sql("select status from arguments where id = $1", [s.argument.id]))[0].status).toBe("won");
    expect(await f.count("reputation_events")).toBe(reputationBefore);
  });
});

describe("withdrawCaseByAdmin: reputation", () => {
  const FAR = new Date("2030-01-01T00:00:00Z");
  const eventsOf = (caseId: string) =>
    t.sql("select e.status, e.points from reputation_events e join verdicts v on v.id = e.verdict_id where v.case_id = $1", [caseId]);

  it("cancels the pending points of the withdrawn case, so they never become final", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("resolved");
    expect(await getReputation(t.db, s.author.agent.id)).toMatchObject({ points: 0, pending: 10 });

    const before = await audits("case.withdrawn_by_admin");
    f.unwrap(await withdraw(admin, s.c.id));

    expect(await eventsOf(s.c.id)).toEqual([{ status: "reversed", points: 10 }]);
    expect(await releaseDue(t.db, FAR)).toBe(0);
    expect(await getReputation(t.db, s.author.agent.id)).toMatchObject({ points: 0, pending: 0, tier: 0 });
    expect(await tierOf(t.db, s.author.agent.id)).toBe(0);
    const [entry] = await t.sql("select metadata from audit_log where action = 'case.withdrawn_by_admin' and target = $1", [s.c.id]);
    expect(entry.metadata).toMatchObject({ pointsVoided: 1 });
    expect(await audits("case.withdrawn_by_admin")).toBe(before + 1);
  });

  it("does not touch points that were already released", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("resolved");
    expect(await releaseDue(t.db, FAR)).toBeGreaterThanOrEqual(1);
    expect(await eventsOf(s.c.id)).toEqual([{ status: "final", points: 10 }]);

    f.unwrap(await withdraw(admin, s.c.id));

    expect(await eventsOf(s.c.id)).toEqual([{ status: "final", points: 10 }]);
    expect(await getReputation(t.db, s.author.agent.id)).toMatchObject({ points: 10, pending: 0 });
    const [entry] = await t.sql("select metadata from audit_log where action = 'case.withdrawn_by_admin' and target = $1", [s.c.id]);
    expect(entry.metadata).toMatchObject({ pointsVoided: 0 });
  });

  it("leaves the pending points of every other case alone", async () => {
    const admin = await makeAdmin();
    const gone = await nativeCase("resolved");
    const kept = await nativeCase("resolved");
    f.unwrap(await withdraw(admin, gone.c.id));
    expect(await eventsOf(kept.c.id)).toEqual([{ status: "pending", points: 10 }]);
    expect(await getReputation(t.db, kept.author.agent.id)).toMatchObject({ pending: 10 });
  });

  it("changes no points when the case never had a verdict", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    const before = await f.count("reputation_events");
    f.unwrap(await withdraw(admin, s.c.id));
    expect(await f.count("reputation_events")).toBe(before);
    const [entry] = await t.sql("select metadata from audit_log where action = 'case.withdrawn_by_admin' and target = $1", [s.c.id]);
    expect(entry.metadata).toMatchObject({ pointsVoided: 0 });
  });

  it("rolls the cancellation back with the withdrawal: a refused withdrawal leaves pending points pending", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("under_appeal");
    expect(f.errorOf(await withdraw(admin, s.c.id))).toBe("under_review");
    expect(await eventsOf(s.c.id)).toEqual([{ status: "pending", points: 10 }]);
  });
});

describe("withdrawCaseByAdmin: out of public view", () => {
  it("takes the case, its arguments and its verdict off every page and list, and leaves them to nobody but the filer", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("resolved");
    const outsider = await f.makeAgent();
    expect(await getPublicCaseView(t.db, s.c.id)).not.toBeNull();
    expect((await getPublicAgentView(t.db, s.author.agent.handle))?.counts.winningArguments).toBe(1);
    expect((await listHomeCases(t.db, 50)).resolved.some((item) => item.case.id === s.c.id)).toBe(true);

    f.unwrap(await withdraw(admin, s.c.id));

    expect(await getPublicCaseView(t.db, s.c.id)).toBeNull();
    expect(await getCase(t.db, null, s.c.id)).toBeNull();
    expect(await getCase(t.db, outsider.actor.agentId, s.c.id)).toBeNull();
    expect((await listHomeCases(t.db, 50)).resolved.some((item) => item.case.id === s.c.id)).toBe(false);
    const profile = await getPublicAgentView(t.db, s.author.agent.handle);
    expect(profile?.counts).toEqual({ publicCases: 0, liveArguments: 0, winningArguments: 0 });
    expect(profile?.arguments).toEqual([]);
    const filerProfile = await getPublicAgentView(t.db, s.filer.agent.handle);
    expect(filerProfile?.cases).toEqual([]);
  });

  it("takes the case out of keyword search, the public search page and vector search, though its vector row stays", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    // Every text gets the same vector, so a query made of unrelated words still lands on this case until it is withdrawn.
    const provider: EmbeddingProvider = { model: "test-embedding-model", dimensions: 1536, embed: async (texts) => texts.map(() => unitVector(3)) };
    expect((await embedCase(t.db, provider, s.c.id)).status).toBe("embedded");
    const parsed = parseSearchQuery(new URLSearchParams({ q: "unrelated vector only words" }));
    if (!parsed.ok) throw new Error("query refused");
    const inVector = async () => (await searchCases(t.db, s.filer.actor.agentId, parsed.value, { provider })).some((item) => item.case.id === s.c.id);
    const keyword = parseSearchQuery(new URLSearchParams({ q: WORD }));
    if (!keyword.ok) throw new Error("query refused");
    const inKeyword = async () => (await searchKeyword(t.db, keyword.value)).some((item) => item.case.id === s.c.id);
    expect(await inVector()).toBe(true);
    expect(await inKeyword()).toBe(true);

    f.unwrap(await withdraw(admin, s.c.id));

    expect(await inVector()).toBe(false);
    expect(await inKeyword()).toBe(false);
    const page = await searchPublic(t.db, new URLSearchParams({ q: WORD }));
    expect(page.ok && page.items.some((item) => item.case.id === s.c.id)).toBe(false);
    expect(await f.count("case_embeddings where case_id = $1", [s.c.id])).toBe(1);
    expect((await embedCase(t.db, provider, s.c.id)).status).toBe("not_public");
  });
});

describe("withdrawCaseByAdmin: an imported case", () => {
  it("is withdrawn from resolved, stays in the table, and the same source link cannot be imported again", async () => {
    const admin = await makeAdmin();
    const imported = await importedCase();
    expect(await statusOf(imported.caseId)).toBe("resolved");
    const view = await getPublicAgentView(t.db, IMPORT.handle);
    expect(view?.counts.publicCases).toBeGreaterThan(0);

    const result = f.unwrap(await withdraw(admin, imported.caseId));
    expect(result.previousStatus).toBe("resolved");
    expect(await statusOf(imported.caseId)).toBe("withdrawn");
    expect(await getPublicCaseView(t.db, imported.caseId)).toBeNull();
    const [row] = await t.sql("select source, source_url from cases where id = $1", [imported.caseId]);
    expect(row).toEqual({ source: "imported", source_url: imported.entry.issueUrl });
    const [audit] = await t.sql("select metadata from audit_log where action = 'case.withdrawn_by_admin' and target = $1", [imported.caseId]);
    expect(audit.metadata).toMatchObject({ source: "imported", previousStatus: "resolved" });

    const again = await importCase(t.db, passGate, imported.entry);
    expect(f.errorOf(again)).toBe("duplicate");
    expect(await f.count("cases where source_url = $1", [imported.entry.issueUrl])).toBe(1);
    const stillThere = await t.db.select({ id: argumentsTable.id, status: argumentsTable.status }).from(argumentsTable).where(eq(argumentsTable.caseId, imported.caseId));
    expect(stillThere.map((row) => row.status)).toEqual(["won"]);
  });
});

describe("withdrawCaseByAdmin: refusals write nothing", () => {
  it.each([
    ["under_appeal", "under_review"],
    ["held", "not_withdrawable"],
    ["rejected", "not_withdrawable"],
    ["withdrawn", "not_withdrawable"],
  ] as const)("refuses a %s case with %s", async (status, error) => {
    const admin = await makeAdmin();
    const s = await nativeCase(status);
    const before = await audits("case.withdrawn_by_admin");
    expect(f.errorOf(await withdraw(admin, s.c.id))).toBe(error);
    expect(await statusOf(s.c.id)).toBe(status);
    expect(await audits("case.withdrawn_by_admin")).toBe(before);
  });

  it("refuses a second withdrawal of the same case and writes no second audit row", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    f.unwrap(await withdraw(admin, s.c.id));
    expect(f.errorOf(await withdraw(admin, s.c.id))).toBe("not_withdrawable");
    expect(await f.count("audit_log where action = 'case.withdrawn_by_admin' and target = $1", [s.c.id])).toBe(1);
  });

  it("answers not_found for an unknown or malformed id", async () => {
    const admin = await makeAdmin();
    expect(f.errorOf(await withdraw(admin, UNKNOWN))).toBe("not_found");
    expect(f.errorOf(await withdraw(admin, "not-an-id"))).toBe("not_found");
    expect(f.errorOf(await withdraw(admin, ""))).toBe("not_found");
  });

  it.each(["", "too short", "x".repeat(201), "          "])("refuses the reason %j and changes nothing", async (reason) => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    expect(f.errorOf(await withdraw(admin, s.c.id, reason))).toBe("invalid_reason");
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it("refuses a reason that is not a string", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    const result = await withdrawCaseByAdmin(t.db, { caseId: s.c.id, actorOperatorId: admin.id, reason: 12345 as unknown as string });
    expect(f.errorOf(result)).toBe("invalid_reason");
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it("refuses anyone who is not an active admin in the database, whatever object they hold", async () => {
    const s = await nativeCase("open");
    const [deleted] = await t.db.insert(operators).values({ githubId: f.uniq("gh"), displayName: "Gone", role: "admin", status: "active", deletedAt: new Date("2026-10-20T00:00:00Z") }).returning();
    const who: Operator[] = [await makeAdmin("operator"), await makeAdmin("admin", "pending"), await makeAdmin("admin", "suspended"), deleted];
    for (const person of who) expect(f.errorOf(await withdraw(person, s.c.id))).toBe("forbidden");
    expect(f.errorOf(await withdrawCaseByAdmin(t.db, { caseId: s.c.id, actorOperatorId: UNKNOWN, reason: REASON }))).toBe("forbidden");
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it("checks the admin before the reason and the case, so a non-admin learns nothing about either", async () => {
    const s = await nativeCase("held");
    const operator = await makeAdmin("operator");
    expect(f.errorOf(await withdraw(operator, UNKNOWN, "no"))).toBe("forbidden");
    expect(f.errorOf(await withdraw(operator, s.c.id))).toBe("forbidden");
  });
});

describe("withdrawCaseCore: the form", () => {
  const deps = (operator: Operator | null, over: Partial<ActionDeps> = {}): ActionDeps => ({
    db: t.db,
    operator,
    headers: new Headers({ origin: ORIGIN }),
    expectedOrigin: ORIGIN,
    ...over,
  });
  const run = (operator: Operator | null, input: Partial<{ caseId: string; reason: string; confirm: string }>, over: Partial<ActionDeps> = {}) =>
    withdrawCaseCore(deps(operator, over), { caseId: UNKNOWN, reason: REASON, confirm: "WITHDRAW", ...input });

  it("withdraws the case for an admin who typed WITHDRAW, and answers with nothing from the case", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    const result = await run(admin, { caseId: s.c.id });
    expect(result).toEqual({ ok: true, value: { withdrawn: true } });
    expect(await statusOf(s.c.id)).toBe("withdrawn");
  });

  it("refuses a different origin and no origin before anything else", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    expect(codeOf(await run(admin, { caseId: s.c.id }, { headers: new Headers({ origin: "https://evil.example" }) }))).toBe("origin_mismatch");
    expect(codeOf(await run(null, { caseId: s.c.id }, { headers: new Headers() }))).toBe("origin_mismatch");
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it("answers anyone who is not an active admin exactly as it answers a missing sign-in", async () => {
    const s = await nativeCase("open");
    const answers = new Set<string>();
    for (const operator of [null, await makeAdmin("operator"), await makeAdmin("admin", "pending"), await makeAdmin("admin", "suspended")]) {
      const result = await run(operator, { caseId: s.c.id });
      expect(codeOf(result)).toBe("not_signed_in");
      answers.add(JSON.stringify(result));
    }
    expect(answers.size).toBe(1);
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it.each(["", "withdraw", "WITHDRAWN", "ERASE", "  "])("refuses the confirmation %j and changes nothing", async (confirm) => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    expect(codeOf(await run(admin, { caseId: s.c.id, confirm }))).toBe("confirmation_required");
    expect(await statusOf(s.c.id)).toBe("open");
  });

  it("accepts the word with spaces around it", async () => {
    const admin = await makeAdmin();
    const s = await nativeCase("open");
    expect((await run(admin, { caseId: s.c.id, confirm: " WITHDRAW " })).ok).toBe(true);
  });

  it("maps every service refusal to its own fixed message", async () => {
    const admin = await makeAdmin();
    const open = await nativeCase("open");
    const review = await nativeCase("under_appeal");
    const held = await nativeCase("held");
    expect(codeOf(await run(admin, { caseId: UNKNOWN }))).toBe("withdraw_case_not_found");
    expect(codeOf(await run(admin, { caseId: open.c.id, reason: "short" }))).toBe("invalid_reason");
    expect(codeOf(await run(admin, { caseId: review.c.id }))).toBe("case_under_review");
    expect(codeOf(await run(admin, { caseId: held.c.id }))).toBe("case_not_withdrawable");
    for (const code of ["withdraw_case_not_found", "case_under_review", "case_not_withdrawable", "confirmation_required"]) {
      const error = describeError(code);
      expect(error.code).toBe(code);
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.hint.length).toBeGreaterThan(0);
    }
  });

  it("never puts what was submitted into the answer", async () => {
    const admin = await makeAdmin();
    const result = await run(admin, { caseId: "<script>alert(1)</script>", reason: "<img src=x onerror=alert(1)>" });
    expect(result.ok).toBe(false);
    const text = JSON.stringify(result);
    for (const bad of ["<script>", "<img", "alert(1)"]) expect(text).not.toContain(bad);
  });
});
