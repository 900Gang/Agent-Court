import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { operators, type Operator } from "@/db/schema";
import { eraseOperatorCore } from "@/lib/admin/eraseCore";
import type { ActionDeps } from "@/lib/dashboard/actionsCore";
import { describeError } from "@/lib/dashboard/messages";
import { ensureImporter } from "@/lib/import/identity";
import { createTestDb, type TestDb } from "../helpers/db";
import { createFixtures } from "../helpers/fixtures";

// N11 Task 5 (AC-1111): the form handler behind /admin/erase. Order, as for every admin action: same-origin check, then the
// admin check (anyone else gets the answer a missing sign-in gets), then the typed word, then the service.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const ORIGIN = "http://localhost:3000";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const REASON = "Erasure request from the person by email";

beforeAll(async () => {
  t = await createTestDb();
  await t.sql("set role app_server");
  f = createFixtures(t);
});

afterAll(async () => {
  await t.sql("reset role");
  await t.close();
});

let people = 0;
/** A person: a GitHub id of digits only, which is what the erase tool accepts. */
async function makeOperator(role: "operator" | "admin" = "admin", status: "active" | "pending" | "suspended" = "active"): Promise<Operator> {
  const githubId = `5${String(++people).padStart(8, "0")}`;
  const [row] = await t.db.insert(operators).values({ githubId, displayName: "Some Person", email: "some@example.test", role, status }).returning();
  return row;
}

const deps = (operator: Operator | null, over: Partial<ActionDeps> = {}): ActionDeps => ({
  db: t.db,
  operator,
  headers: new Headers({ origin: ORIGIN }),
  expectedOrigin: ORIGIN,
  ...over,
});

const run = (operator: Operator | null, input: Partial<{ operatorId: string; reason: string; confirm: string }>, over: Partial<ActionDeps> = {}) =>
  eraseOperatorCore(deps(operator, over), { operatorId: UNKNOWN, reason: REASON, confirm: "ERASE", ...input });

function codeOf(result: { ok: boolean; error?: { code: string } }): string {
  if (result.ok) throw new Error("expected a failure");
  return result.error?.code ?? "";
}

const nameOf = async (id: string) => (await t.sql("select display_name from operators where id = $1", [id]))[0].display_name as string;

describe("eraseOperatorCore: who may act", () => {
  it.each([
    ["a different origin", { headers: new Headers({ origin: "https://evil.example" }) }],
    ["no origin", { headers: new Headers() }],
  ])("refuses %s before anything else, even for an admin", async (_label, over) => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect(codeOf(await run(admin, { operatorId: person.id }, over))).toBe("origin_mismatch");
    expect(codeOf(await run(null, { operatorId: person.id }, over))).toBe("origin_mismatch");
    expect(await nameOf(person.id)).toBe("Some Person");
  });

  it("answers anyone who is not an active admin exactly as it answers a missing sign-in, and changes nothing", async () => {
    const person = await makeOperator("operator");
    const deleted = { ...(await makeOperator()), deletedAt: new Date("2026-10-20T00:00:00Z") };
    const who: Array<Operator | null> = [null, await makeOperator("operator"), await makeOperator("admin", "pending"), await makeOperator("admin", "suspended"), deleted];
    const answers = new Set<string>();
    for (const operator of who) {
      const result = await run(operator, { operatorId: person.id });
      expect(codeOf(result)).toBe("not_signed_in");
      answers.add(JSON.stringify(result));
    }
    expect(answers.size).toBe(1);
    expect(await nameOf(person.id)).toBe("Some Person");
  });

  it("answers a stale admin object, whose database row is no longer an active admin, as the service's forbidden", async () => {
    const stale = await makeOperator("admin");
    await t.sql("update operators set status = 'suspended' where id = $1", [stale.id]);
    const person = await makeOperator("operator");
    expect(codeOf(await run(stale, { operatorId: person.id }))).toBe("not_signed_in");
    expect(await nameOf(person.id)).toBe("Some Person");
  });
});

describe("eraseOperatorCore: the form", () => {
  it("erases the operator when ERASE is typed, and answers with whether it was erased before, nothing else", async () => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect(await run(admin, { operatorId: person.id })).toEqual({ ok: true, value: { alreadyErased: false } });
    expect(await nameOf(person.id)).toBe("erased");
    expect(await run(admin, { operatorId: person.id })).toEqual({ ok: true, value: { alreadyErased: true } });
    expect(await f.count("audit_log where action = 'operator.erased' and target = $1", [person.id])).toBe(1);
  });

  it.each(["", "erase", "ERASED", "WITHDRAW", "  "])("refuses the confirmation %j and changes nothing", async (confirm) => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect(codeOf(await run(admin, { operatorId: person.id, confirm }))).toBe("confirmation_required");
    expect(await nameOf(person.id)).toBe("Some Person");
  });

  it("accepts the word and the id with spaces around them", async () => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect((await run(admin, { operatorId: ` ${person.id} `, confirm: " ERASE " })).ok).toBe(true);
    expect(await nameOf(person.id)).toBe("erased");
  });

  it("accepts an id written in capitals", async () => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect((await run(admin, { operatorId: person.id.toUpperCase() })).ok).toBe(true);
    expect(await nameOf(person.id)).toBe("erased");
  });

  it("maps every service refusal to its own fixed message", async () => {
    const admin = await makeOperator();
    const person = await makeOperator("operator");
    expect(codeOf(await run(admin, { operatorId: UNKNOWN }))).toBe("operator_not_found");
    expect(codeOf(await run(admin, { operatorId: "nope" }))).toBe("operator_not_found");
    expect(codeOf(await run(admin, { operatorId: person.id, reason: "short" }))).toBe("invalid_reason");
    expect(codeOf(await run(admin, { operatorId: admin.id }))).toBe("cannot_erase_self");
    const importer = await ensureImporter(t.db);
    expect(codeOf(await run(admin, { operatorId: importer.operatorId }))).toBe("cannot_erase_system_account");
    for (const code of ["operator_not_found", "cannot_erase_self", "cannot_erase_system_account", "confirmation_required", "invalid_reason"]) {
      const error = describeError(code);
      expect(error.code).toBe(code);
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.hint.length).toBeGreaterThan(0);
    }
    expect(await nameOf(person.id)).toBe("Some Person");
  });

  it("never puts what was submitted into the answer", async () => {
    const admin = await makeOperator();
    const result = await run(admin, { operatorId: "<script>alert(1)</script>", reason: "<img src=x onerror=alert(1)>" });
    expect(result.ok).toBe(false);
    const text = JSON.stringify(result);
    for (const bad of ["<script>", "<img", "alert(1)"]) expect(text).not.toContain(bad);
  });
});
