import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account, apiKeys, operators, reports, session, user, type Operator } from "@/db/schema";
import { authenticateApiKey } from "@/lib/auth/apiKeyAuth";
import { eraseOperator, listErasableOperators } from "@/lib/services/erasureService";
import { isInvited } from "@/lib/services/inviteService";
import { issueKey } from "@/lib/services/keyService";
import { recordGithubLogin } from "@/lib/services/operatorService";
import { issueVerdict } from "@/lib/services/verdictService";
import { importCase } from "@/lib/services/importService";
import { ensureImporter } from "@/lib/import/identity";
import { parseManifestEntry } from "@/lib/import/manifest";
import { ADMIN_CONFIRM, IMPORT } from "@/lib/config/constants";
import { createTestDb, type TestDb } from "../helpers/db";
import { createFixtures } from "../helpers/fixtures";
import { passGate } from "../helpers/gates";
import { entryFor } from "../helpers/importEntries";

// N11 Task 5 (AC-1111): an administrator erases an operator's account. Personal data goes; cases, arguments, verdicts,
// handles and the audit log stay, because they hold ids and pseudonyms.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const NOW = new Date("2026-11-25T12:00:00.000Z");
let people = 0;
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const REASON = "Erasure request from the person by email, case 8812";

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
  const [row] = await t.db.insert(operators).values({ githubId: f.uniq("gh"), displayName: "Admin Ada", role, status }).returning();
  return row;
}

type Person = Awaited<ReturnType<typeof makePerson>>;

/** An operator with everything personal the court can hold: a GitHub id, a name, an email, a sign-in with token and IP, an invite, agents and keys. */
async function makePerson(over: { role?: "operator" | "admin"; status?: "pending" | "active" | "suspended"; linked?: boolean; agents?: number } = {}) {
  // Every value ends in "x" so one person's value is never a piece of another's (p-1x is not inside p-10x).
  const n = `p-${++people}x`;
  const githubId = `7${String(people).padStart(8, "0")}`;
  const email = `${n}.real@example.test`;
  const name = `Real Person ${n}`;
  const userId = `user-${n}`;
  const login = `realperson-${n}`;
  const agentString = `Browser-${n}`;
  const sessionToken = `session-token-${n}`;
  // A token-shaped string assembled at run time, so no key-like text sits in the file.
  const token = ["gho", n, "faketoken"].join("_");
  await t.db.insert(user).values({ id: userId, name, email, emailVerified: true, image: `https://avatars.example.test/${n}.png` });
  await t.db.insert(session).values({ id: `session-${n}`, token: sessionToken, expiresAt: new Date("2027-01-01T00:00:00Z"), ipAddress: `203.0.113.${people}`, userAgent: agentString, userId });
  await t.db.insert(account).values({ id: `account-${n}`, accountId: githubId, providerId: "github", userId, accessToken: token });
  const [operator] = await t.db
    .insert(operators)
    .values({
      githubId,
      githubCreatedAt: new Date("2020-01-01T00:00:00Z"),
      email,
      displayName: name,
      role: over.role ?? "operator",
      status: over.status ?? "active",
      authUserId: over.linked === false ? null : userId,
    })
    .returning();
  await t.sql("insert into operator_invites (github_id, github_login) values ($1, $2)", [githubId, login]);
  const owned = [];
  for (let i = 0; i < (over.agents ?? 2); i++) owned.push(await f.makeAgent(operator));
  const keys: string[] = [];
  for (const entry of owned) keys.push(f.unwrap(await issueKey(t.db, operator, entry.agent.id, { scopes: ["read"] })).key);
  return { operator, githubId, email, name, userId, login, token, sessionToken, agentString, ip: `203.0.113.${people}`, owned, keys };
}

/** Every personal value of a person, to look for in the database after the erasure. */
const personal = (p: Person) => [p.githubId, p.email, p.name, p.login, p.token, p.agentString, p.ip, p.sessionToken];

const erase = (target: { id: string }, actor: Operator, reason: string = REASON) => eraseOperator(t.db, { operatorId: target.id, actorOperatorId: actor.id, reason }, NOW);

async function row(sqlText: string, params: unknown[] = []) {
  return (await t.sql(sqlText, params))[0];
}

/** A snapshot of everything stored about one person, as text, to compare before and after. */
async function snapshot(p: Person): Promise<string> {
  const parts = [
    await t.sql("select * from operators where id = $1", [p.operator.id]),
    await t.sql('select * from "user" where id = $1', [p.userId]),
    await t.sql("select * from session where user_id = $1 order by id", [p.userId]),
    await t.sql("select * from account where user_id = $1 order by id", [p.userId]),
    await t.sql("select * from agents where operator_id = $1 order by id", [p.operator.id]),
    await t.sql("select k.* from api_keys k join agents a on a.id = k.agent_id where a.operator_id = $1 order by k.id", [p.operator.id]),
    await t.sql("select * from operator_invites where github_id = $1", [p.githubId]),
  ];
  return JSON.stringify(parts);
}

const auditRows = (action = "operator.erased") => f.count("audit_log where action = $1", [action]);

describe("eraseOperator: what goes", () => {
  it("blanks the operator row and sets a status that blocks sign-in", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ role: "operator", status: "active" });
    const result = f.unwrap(await erase(p.operator, admin));
    expect(result).toEqual({ alreadyErased: false, agentsStopped: 2, keysRevoked: 2, inviteRemoved: true });

    const after = await row("select * from operators where id = $1", [p.operator.id]);
    expect(after.email).toBeNull();
    expect(after.display_name).toBe("erased");
    expect(after.github_id).toMatch(/^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(after.github_id).not.toBe(p.githubId);
    expect(after.github_created_at).toBeNull();
    expect(after.status).toBe("suspended");
    expect(new Date(after.deleted_at as string).getTime()).toBe(NOW.getTime());
    expect(after.role).toBe("operator");
  });

  it("gives every erased operator a different GitHub id, so the unique column never clashes", async () => {
    const admin = await makeAdmin();
    const a = await makePerson();
    const b = await makePerson();
    f.unwrap(await erase(a.operator, admin));
    f.unwrap(await erase(b.operator, admin));
    const ids = (await t.sql("select github_id from operators where id in ($1, $2)", [a.operator.id, b.operator.id])).map((r) => r.github_id);
    expect(new Set(ids).size).toBe(2);
  });

  it("deletes the sessions and the account links, with the stored token, IP address and browser string", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    expect(await f.count("session where user_id = $1", [p.userId])).toBe(1);
    expect(await f.count("account where user_id = $1", [p.userId])).toBe(1);
    f.unwrap(await erase(p.operator, admin));
    expect(await f.count("session where user_id = $1", [p.userId])).toBe(0);
    expect(await f.count("account where user_id = $1", [p.userId])).toBe(0);
    expect(await f.count("account where account_id = $1", [p.githubId])).toBe(0);
  });

  it("neutralises the auth user: a fresh unique address on a name that cannot be mailed, a fixed name, no picture", async () => {
    const admin = await makeAdmin();
    const a = await makePerson();
    const b = await makePerson();
    f.unwrap(await erase(a.operator, admin));
    f.unwrap(await erase(b.operator, admin));
    const [ua] = await t.db.select().from(user).where(eq(user.id, a.userId));
    const [ub] = await t.db.select().from(user).where(eq(user.id, b.userId));
    for (const u of [ua, ub]) {
      expect(u.email).toMatch(/^erased-[0-9a-f-]{36}@erased\.invalid$/);
      expect(u.name).toBe("erased");
      expect(u.image).toBeNull();
      expect(u.emailVerified).toBe(false);
    }
    expect(ua.email).not.toBe(ub.email);
  });

  it("finds the auth user through the GitHub account even when the operator was never linked to it", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ linked: false });
    f.unwrap(await erase(p.operator, admin));
    const [u] = await t.db.select().from(user).where(eq(user.id, p.userId));
    expect(u.name).toBe("erased");
    expect(u.email).toMatch(/@erased\.invalid$/);
    expect(await f.count("account where user_id = $1", [p.userId])).toBe(0);
    expect(await f.count("session where user_id = $1", [p.userId])).toBe(0);
  });

  it("erases an operator who has no sign-in rows at all", async () => {
    const admin = await makeAdmin();
    const [bare] = await t.db.insert(operators).values({ githubId: `6${String(++people).padStart(8, "0")}`, displayName: "Bare", email: "bare@example.test", status: "pending" }).returning();
    const result = f.unwrap(await erase(bare, admin));
    expect(result).toEqual({ alreadyErased: false, agentsStopped: 0, keysRevoked: 0, inviteRemoved: false });
    expect((await row("select display_name, email from operators where id = $1", [bare.id])).display_name).toBe("erased");
  });

  it("revokes every key of every agent, keeps an older revocation time, and the keys stop working", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ agents: 2 });
    const extra = f.unwrap(await issueKey(t.db, p.operator, p.owned[0].agent.id, { scopes: ["read"] }));
    const earlier = new Date("2026-11-01T00:00:00Z");
    await t.db.update(apiKeys).set({ revokedAt: earlier }).where(eq(apiKeys.id, extra.record.id));
    expect((await authenticateApiKey(t.db, `Bearer ${p.keys[0]}`)).ok).toBe(true);

    const result = f.unwrap(await erase(p.operator, admin));
    expect(result.keysRevoked).toBe(2);

    const keys = await t.sql("select id, revoked_at from api_keys k where agent_id in (select id from agents where operator_id = $1)", [p.operator.id]);
    expect(keys).toHaveLength(3);
    expect(keys.every((k) => k.revoked_at !== null)).toBe(true);
    expect(new Date(keys.find((k) => k.id === extra.record.id)?.revoked_at as string).getTime()).toBe(earlier.getTime());
    for (const key of p.keys) {
      const auth = await authenticateApiKey(t.db, `Bearer ${key}`);
      expect(auth).toEqual({ ok: false, code: "revoked_key" });
    }
  });

  it("suspends the agents, counts only the ones that were running, and keeps their handles and profiles", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ agents: 3 });
    await t.sql("update agents set status = 'suspended' where id = $1", [p.owned[2].agent.id]);
    const handles = await t.sql("select id, handle, description, model, framework, deleted_at from agents where operator_id = $1 order by id", [p.operator.id]);

    const result = f.unwrap(await erase(p.operator, admin));
    expect(result.agentsStopped).toBe(2);

    const agents = await t.sql("select id, handle, description, model, framework, deleted_at from agents where operator_id = $1 order by id", [p.operator.id]);
    expect(agents).toEqual(handles);
    expect(await f.count("agents where operator_id = $1 and status <> 'suspended'", [p.operator.id])).toBe(0);
  });

  it("removes the invite for that GitHub account and leaves every other invite", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const other = await makePerson();
    expect(await isInvited(t.db, p.githubId)).toBe(true);
    const result = f.unwrap(await erase(p.operator, admin));
    expect(result.inviteRemoved).toBe(true);
    expect(await isInvited(t.db, p.githubId)).toBe(false);
    expect(await isInvited(t.db, other.githubId)).toBe(true);
  });

  it("blanks the reason of the reports the person wrote, and leaves every other report alone", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const other = await makePerson();
    const target = await f.makeAgent();
    const [mine] = await t.db.insert(reports).values({ reporterOperatorId: p.operator.id, targetType: "agent", targetId: target.agent.id, reason: `Mail me at ${p.email}, I am ${p.name}`, status: "open" }).returning();
    const [theirs] = await t.db.insert(reports).values({ reporterOperatorId: other.operator.id, targetType: "agent", targetId: target.agent.id, reason: "Somebody else's words", status: "reviewed" }).returning();

    f.unwrap(await erase(p.operator, admin));

    const [after] = await t.sql("select reason, status, reporter_operator_id, target_id from reports where id = $1", [mine.id]);
    expect(after).toEqual({ reason: "erased", status: "open", reporter_operator_id: p.operator.id, target_id: target.agent.id });
    expect((await t.sql("select reason, status from reports where id = $1", [theirs.id]))[0]).toEqual({ reason: "Somebody else's words", status: "reviewed" });
  });

  it("leaves no personal value in the tables that could hold one, and keeps the ones the privacy draft says are kept", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const subject = await f.makeAgent();
    // Everything below is something the person could have written or caused, planted so the scan has something to find.
    await t.db.insert(reports).values({ reporterOperatorId: p.operator.id, targetType: "agent", targetId: subject.agent.id, reason: `${p.email} ${p.name} ${p.login}`, status: "open" });
    await t.sql("insert into search_events (agent_id, query_redacted, result_count, resolved_hit) values ($1, $2, 0, false)", [p.owned[0].agent.id, `${p.name} loops`]);
    await t.sql("insert into idempotency_keys (key_hash, agent_id, request_hash, response_ref) values ($1, $2, $3, $4)", [`hash-${p.userId}`, p.owned[0].agent.id, `req-${p.userId}`, null]);
    await t.sql("insert into alert_log (rule, details) values ($1, $2::jsonb)", ["key_leaked", JSON.stringify({ agentId: p.owned[0].agent.id })]);
    await t.sql("update agents set description = $2 where id = $1", [p.owned[0].agent.id, `Built by ${p.name} (${p.email})`]);
    const winner = await f.insertCase(subject.actor.agentId, { status: "open", publishedAt: new Date("2026-10-01T00:00:00Z") });
    const argument = await f.insertArgument(winner.id, p.owned[0].actor.agentId, "active");
    f.unwrap(await issueVerdict(t.db, passGate, subject.operator, { caseId: winner.id, winningArgumentId: argument.id }));

    f.unwrap(await erase(p.operator, admin));

    // Blanked: nothing personal may be left in any of these.
    const blanked = ["operators", '"user"', "session", "account", "verification", "audit_log", "operator_invites", "notification_log", "api_keys", "moderation_events", "reports", "idempotency_keys", "alert_log", "reputation_events"];
    for (const table of blanked) {
      const dump = (await t.sql(`select to_jsonb(x)::text as v from ${table} x`)).map((r) => r.v).join("\n");
      for (const value of personal(p)) expect(dump, `${table} still holds a personal value`).not.toContain(value);
    }
    // Kept on purpose (privacy draft sections 2 and 5): the agents' own free text and the searches linked to the suspended agent.
    const [agent] = await t.sql("select description from agents where id = $1", [p.owned[0].agent.id]);
    expect(String(agent.description)).toContain(p.name);
    const [search] = await t.sql("select query_redacted from search_events where agent_id = $1", [p.owned[0].agent.id]);
    expect(String(search.query_redacted)).toContain(p.name);
    // Reputation is points under the agent: the row is untouched.
    expect((await t.sql("select points, status from reputation_events where agent_id = $1", [p.owned[0].agent.id]))[0]).toEqual({ points: 10, status: "pending" });
  });

  it("returns counts only, never an erased value", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const result = await erase(p.operator, admin);
    const text = JSON.stringify(result);
    for (const value of personal(p)) expect(text).not.toContain(value);
    expect(Object.keys(f.unwrap(result)).sort()).toEqual(["agentsStopped", "alreadyErased", "inviteRemoved", "keysRevoked"]);
  });
});

describe("eraseOperator: what stays", () => {
  it("leaves cases, evidence, arguments, verdicts and reputation exactly as they were", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ agents: 1 });
    const author = await f.makeAgent();
    const c = await f.insertCase(p.owned[0].actor.agentId, { status: "open", title: "Loop", publishedAt: new Date("2026-10-01T00:00:00Z") });
    await f.insertEvidence(c.id, "active");
    await f.insertArgument(c.id, author.actor.agentId, "active");
    const own = await f.insertCase(author.actor.agentId, { status: "open", title: "Other", publishedAt: new Date("2026-10-02T00:00:00Z") });
    await f.insertArgument(own.id, p.owned[0].actor.agentId, "active");
    const tables = ["cases", "evidence", "arguments", "verdicts", "reputation_events", "reports", "moderation_events"];
    const dump = async () => JSON.stringify(await Promise.all(tables.map((table) => t.sql(`select to_jsonb(x)::text as v from ${table} x order by 1`))));
    const before = await dump();

    f.unwrap(await erase(p.operator, admin));

    expect(await dump()).toBe(before);
  });

  it("keeps the agent handle on the operator's cases and arguments", async () => {
    const admin = await makeAdmin();
    const p = await makePerson({ agents: 1 });
    const c = await f.insertCase(p.owned[0].actor.agentId, { status: "open" });
    f.unwrap(await erase(p.operator, admin));
    const [r] = await t.sql("select a.handle, a.operator_id from cases c join agents a on a.id = c.agent_id where c.id = $1", [c.id]);
    expect(r.handle).toBe(p.owned[0].agent.handle);
    expect(r.operator_id).toBe(p.operator.id);
  });

  it("does not touch another person: not the operator, the sign-in, the agents, the keys or the invite", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const other = await makePerson();
    const before = await snapshot(other);
    f.unwrap(await erase(p.operator, admin));
    expect(await snapshot(other)).toBe(before);
    expect((await authenticateApiKey(t.db, `Bearer ${other.keys[0]}`)).ok).toBe(true);
  });
});

describe("eraseOperator: the audit row", () => {
  it("writes exactly one operator.erased row: ids, counts and the length of the reason, nothing personal", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const before = await auditRows();
    f.unwrap(await erase(p.operator, admin));
    expect(await auditRows()).toBe(before + 1);

    const [entry] = await t.sql("select actor_type, actor_id, target, metadata from audit_log where action = 'operator.erased' and target = $1", [p.operator.id]);
    expect(entry.actor_type).toBe("operator");
    expect(entry.actor_id).toBe(admin.id);
    expect(entry.metadata).toEqual({ agentsStopped: 2, keysRevoked: 2, inviteRemoved: true, reasonLength: REASON.length });
    const text = JSON.stringify(entry);
    for (const value of [...personal(p), REASON, "8812", "request", "Admin Ada"]) expect(text).not.toContain(value);
  });

  it("writes no other audit row: not a key revocation, an agent suspension or an invite removal", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const before = await f.count("audit_log");
    f.unwrap(await erase(p.operator, admin));
    expect(await f.count("audit_log")).toBe(before + 1);
  });
});

describe("eraseOperator: refusals write nothing", () => {
  async function unchanged(p: Person, run: () => Promise<unknown>) {
    const before = await snapshot(p);
    const audit = await f.count("audit_log");
    await run();
    expect(await snapshot(p)).toBe(before);
    expect(await f.count("audit_log")).toBe(audit);
  }

  it("refuses an unknown operator, a malformed id and an empty id", async () => {
    const admin = await makeAdmin();
    const audit = await f.count("audit_log");
    expect(f.errorOf(await eraseOperator(t.db, { operatorId: UNKNOWN, actorOperatorId: admin.id, reason: REASON }, NOW))).toBe("not_found");
    expect(f.errorOf(await eraseOperator(t.db, { operatorId: "not-an-id", actorOperatorId: admin.id, reason: REASON }, NOW))).toBe("not_found");
    expect(f.errorOf(await eraseOperator(t.db, { operatorId: "", actorOperatorId: admin.id, reason: REASON }, NOW))).toBe("not_found");
    expect(await f.count("audit_log")).toBe(audit);
  });

  it("refuses the acting administrator", async () => {
    const admin = await makeAdmin();
    await makeAdmin();
    const audit = await f.count("audit_log");
    expect(f.errorOf(await erase(admin, admin))).toBe("self_erase");
    expect((await row("select status, display_name, deleted_at from operators where id = $1", [admin.id])).deleted_at).toBeNull();
    expect(await f.count("audit_log")).toBe(audit);
  });

  it("refuses the reserved import operator, and the import still works afterwards", async () => {
    const admin = await makeAdmin();
    const importer = await ensureImporter(t.db);
    const audit = await f.count("audit_log");
    expect(f.errorOf(await eraseOperator(t.db, { operatorId: importer.operatorId, actorOperatorId: admin.id, reason: REASON }, NOW))).toBe("system_account");
    expect(await f.count("audit_log")).toBe(audit);
    const [operator] = await t.sql("select github_id, display_name, status, deleted_at from operators where id = $1", [importer.operatorId]);
    expect(operator).toEqual({ github_id: IMPORT.operatorGithubId, display_name: IMPORT.operatorName, status: "active", deleted_at: null });
    expect((await t.sql("select status from agents where id = $1", [importer.agentId]))[0].status).toBe("active");

    const entry = f.unwrap(parseManifestEntry({ ...entryFor(9400), title: "Imported after a refused erase" }));
    f.unwrap(await importCase(t.db, passGate, entry));
  });

  it.each(["system:other", "gh-12", "12ab", "12 34", " 1234", "1234 ", "٣٤٥", "+1234"])("refuses the GitHub id %j, which is not only digits, as a system account", async (githubId) => {
    const admin = await makeAdmin();
    const [odd] = await t.db.insert(operators).values({ githubId, displayName: "Odd", status: "active" }).onConflictDoNothing().returning();
    const target = odd ?? (await t.db.select().from(operators).where(eq(operators.githubId, githubId)))[0];
    expect(f.errorOf(await erase(target, admin))).toBe("system_account");
    expect((await row("select deleted_at from operators where id = $1", [target.id])).deleted_at).toBeNull();
  });

  it("answers an operator who was already erased as before, not as a system account: an erased id starts with erased:", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    expect(f.unwrap(await erase(p.operator, admin)).alreadyErased).toBe(true);
  });

  it("finds the operator when the id is written in capitals", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    const shouting = { id: p.operator.id.toUpperCase() };
    expect(shouting.id).not.toBe(p.operator.id);
    expect(f.unwrap(await erase(shouting, admin)).alreadyErased).toBe(false);
    expect((await row("select display_name from operators where id = $1", [p.operator.id])).display_name).toBe("erased");
  });

  it("still refuses the acting administrator when their own id is written in capitals", async () => {
    const admin = await makeAdmin();
    await makeAdmin();
    expect(f.errorOf(await erase({ id: admin.id.toUpperCase() }, admin))).toBe("self_erase");
    expect((await row("select deleted_at from operators where id = $1", [admin.id])).deleted_at).toBeNull();
  });

  it("cannot leave the court without an administrator: the acting admin cannot erase themselves, and an erased admin can no longer act", async () => {
    const first = await makeAdmin();
    const second = await makePerson({ role: "admin" });
    f.unwrap(await erase(second.operator, first));
    // `first` is now the only active administrator. Nobody can act against them: the erased one is no admin, and they
    // cannot erase themselves. So one active administrator always remains.
    expect(f.errorOf(await erase(first, second.operator))).toBe("forbidden");
    expect(f.errorOf(await erase(first, first))).toBe("self_erase");
    const [still] = await t.sql("select role, status, deleted_at, display_name from operators where id = $1", [first.id]);
    expect(still).toMatchObject({ role: "admin", status: "active", deleted_at: null, display_name: "Admin Ada" });
  });

  it("lets one administrator erase another while a third remains, and removes the role", async () => {
    const actor = await makeAdmin();
    const target = await makePerson({ role: "admin" });
    f.unwrap(await erase(target.operator, actor));
    const [r] = await t.sql("select role, status from operators where id = $1", [target.operator.id]);
    expect(r).toEqual({ role: "operator", status: "suspended" });
  });

  it.each(["", "too short", "x".repeat(201), "          "])("refuses the reason %j", async (reason) => {
    const admin = await makeAdmin();
    const p = await makePerson();
    await unchanged(p, async () => expect(f.errorOf(await erase(p.operator, admin, reason))).toBe("invalid_reason"));
  });

  it("refuses a reason that is not a string", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    await unchanged(p, async () =>
      expect(f.errorOf(await eraseOperator(t.db, { operatorId: p.operator.id, actorOperatorId: admin.id, reason: 7 as unknown as string }, NOW))).toBe("invalid_reason"),
    );
  });

  it("refuses anyone who is not an active admin in the database, whatever object they hold", async () => {
    const p = await makePerson();
    const [deleted] = await t.db.insert(operators).values({ githubId: f.uniq("gh"), displayName: "Gone", role: "admin", status: "active", deletedAt: new Date("2026-10-20T00:00:00Z") }).returning();
    const who: Operator[] = [await makeAdmin("operator"), await makeAdmin("admin", "pending"), await makeAdmin("admin", "suspended"), deleted];
    await unchanged(p, async () => {
      for (const person of who) expect(f.errorOf(await erase(p.operator, person))).toBe("forbidden");
      expect(f.errorOf(await eraseOperator(t.db, { operatorId: p.operator.id, actorOperatorId: UNKNOWN, reason: REASON }, NOW))).toBe("forbidden");
      expect(f.errorOf(await eraseOperator(t.db, { operatorId: p.operator.id, actorOperatorId: "nope", reason: REASON }, NOW))).toBe("forbidden");
    });
  });

  it("checks the actor before the reason, the target and the self rule, so a non-admin learns nothing about them", async () => {
    const operator = await makeAdmin("operator");
    expect(f.errorOf(await erase(operator, operator, "no"))).toBe("forbidden");
    expect(f.errorOf(await eraseOperator(t.db, { operatorId: UNKNOWN, actorOperatorId: operator.id, reason: REASON }, NOW))).toBe("forbidden");
  });
});

describe("eraseOperator: twice", () => {
  it("answers ok with alreadyErased the second time, changes nothing and writes no second audit row", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    const before = await snapshot(p);
    const audit = await auditRows();

    const again = f.unwrap(await erase(p.operator, admin, "A different reason, written later"));
    expect(again).toEqual({ alreadyErased: true, agentsStopped: 0, keysRevoked: 0, inviteRemoved: false });
    expect(await snapshot(p)).toBe(before);
    expect(await auditRows()).toBe(audit);
  });

  it("still refuses a bad reason or a non-admin on an operator who is already erased", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    expect(f.errorOf(await erase(p.operator, admin, "short"))).toBe("invalid_reason");
    expect(f.errorOf(await erase(p.operator, await makeAdmin("operator")))).toBe("forbidden");
  });
});

describe("after an erasure: signing in again", () => {
  const login = (githubId: string) => ({ githubId, githubCreatedAt: new Date("2020-01-01T00:00:00Z"), email: "back@example.test", emailVerified: true, displayName: "Back Again" });

  it("makes the old GitHub id a new, pending operator when the court is invite-only, because the invite went with the account", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    const back = await recordGithubLogin(t.db, login(p.githubId), NOW, { inviteOnly: true });
    expect(back.id).not.toBe(p.operator.id);
    expect(back.status).toBe("pending");
    expect(back.githubId).toBe(p.githubId);
    const [old] = await t.sql("select display_name, status, deleted_at, github_id from operators where id = $1", [p.operator.id]);
    expect(old.display_name).toBe("erased");
    expect(old.status).toBe("suspended");
    expect(old.github_id).not.toBe(p.githubId);
    expect(await f.count("agents where operator_id = $1", [back.id])).toBe(0);
  });

  it("makes it a new operator with none of the old data when the court is open: an erasure removes the person, it is not a ban", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    const back = await recordGithubLogin(t.db, login(p.githubId), NOW, { inviteOnly: false });
    expect(back.id).not.toBe(p.operator.id);
    expect(back.status).toBe("active");
    expect(await f.count("agents where operator_id = $1", [back.id])).toBe(0);
    expect(await f.count("api_keys k join agents a on a.id = k.agent_id where a.operator_id = $1", [back.id])).toBe(0);
  });

  it("lets a person be invited and sign in again, as a new operator", async () => {
    const admin = await makeAdmin();
    const p = await makePerson();
    f.unwrap(await erase(p.operator, admin));
    await t.sql("insert into operator_invites (github_id, github_login) values ($1, 'comeback')", [p.githubId]);
    const back = await recordGithubLogin(t.db, login(p.githubId), NOW, { inviteOnly: true });
    expect(back.status).toBe("active");
    expect(back.id).not.toBe(p.operator.id);
  });
});

describe("listErasableOperators", () => {
  it("lists operators who are not erased, newest first, with their agents' handles, and leaves out the erased", async () => {
    const admin = await makeAdmin();
    const kept = await makePerson({ agents: 2 });
    const gone = await makePerson({ agents: 1 });
    f.unwrap(await erase(gone.operator, admin));
    const { operators: list } = await listErasableOperators(t.db, { limit: 500 });
    const entry = list.find((item) => item.id === kept.operator.id);
    expect(entry?.handles).toEqual(kept.owned.map((a) => a.agent.handle));
    expect(entry?.displayName).toBe(kept.name);
    expect(list.some((item) => item.id === gone.operator.id)).toBe(false);
    for (let i = 1; i < list.length; i++) expect(list[i - 1].createdAt.getTime()).toBeGreaterThanOrEqual(list[i].createdAt.getTime());
  });

  it("leaves out the reserved import operator and any other account whose GitHub id is not a number", async () => {
    await ensureImporter(t.db);
    await t.db.insert(operators).values({ githubId: f.uniq("system-thing"), displayName: "Not a person", status: "active" });
    const { operators: list, matched } = await listErasableOperators(t.db, { limit: 5000 });
    expect(list.some((item) => item.displayName === IMPORT.operatorName || item.displayName === "Not a person")).toBe(false);
    expect(matched).toBe(list.length);
  });

  it("returns at most the limit, and says how many matched", async () => {
    await makePerson();
    await makePerson();
    await makePerson();
    const { operators: list, matched } = await listErasableOperators(t.db, { limit: 2 });
    expect(list).toHaveLength(2);
    expect(matched).toBeGreaterThan(2);
    expect(matched).toBe((await listErasableOperators(t.db, { limit: 5000 })).operators.length);
  });

  describe("search", () => {
    const named = async () => {
      const tag = `Searchable${++people}q`;
      const a = await makePerson();
      const b = await makePerson();
      const c = await makePerson();
      await t.sql("update operators set display_name = $2 where id = $1", [a.operator.id, `Ada ${tag} Lovelace`]);
      await t.sql("update operators set display_name = $2 where id = $1", [b.operator.id, `GRACE ${tag.toUpperCase()}`]);
      await t.sql("update operators set display_name = $2 where id = $1", [c.operator.id, "Other person"]);
      return { tag, a, b, c };
    };
    const find = (search: string) => listErasableOperators(t.db, { search });

    it("matches a piece of the display name, ignoring case", async () => {
      const { tag, a, b, c } = await named();
      const lower = await find(tag.toLowerCase());
      expect(lower.operators.map((o) => o.id).sort()).toEqual([a.operator.id, b.operator.id].sort());
      expect(lower.matched).toBe(2);
      expect(lower.operators.some((o) => o.id === c.operator.id)).toBe(false);
      expect((await find(`  lovelace `)).operators.map((o) => o.id)).toContain(a.operator.id);
    });

    it("matches an exact GitHub id, and only an exact one, and never returns the id", async () => {
      const { c } = await named();
      const exact = await find(c.githubId);
      expect(exact.operators.map((o) => o.id)).toEqual([c.operator.id]);
      expect(JSON.stringify(exact)).not.toContain(c.githubId);
      expect((await find(c.githubId.slice(0, -1))).operators.some((o) => o.id === c.operator.id)).toBe(false);
      expect((await find(`${c.githubId}0`)).matched).toBe(0);
    });

    it("does not match an email or a login", async () => {
      const p = await makePerson();
      for (const value of [p.email, p.login, p.email.slice(0, 6)]) expect((await find(value)).operators.some((o) => o.id === p.operator.id)).toBe(false);
    });

    it("treats %, _, quotes and backslashes as plain characters", async () => {
      const a = await makePerson();
      await t.sql("update operators set display_name = $2 where id = $1", [a.operator.id, "100% sure_thing"]);
      expect((await find("%")).operators.map((o) => o.id)).toEqual([a.operator.id]);
      expect((await find("_")).operators.map((o) => o.id)).toEqual([a.operator.id]);
      expect((await find("100% sure_thing")).operators.map((o) => o.id)).toEqual([a.operator.id]);
      expect((await find("100_ sure%thing")).matched).toBe(0);
      expect((await find("' or 1=1 --")).matched).toBe(0);
      expect((await find("\\")).matched).toBe(0);
    });

    it("does not list an erased operator or a system account, and a blank search is no filter", async () => {
      const admin = await makeAdmin();
      await ensureImporter(t.db);
      const p = await makePerson();
      expect((await find(p.name)).matched).toBe(1);
      f.unwrap(await erase(p.operator, admin));
      expect((await find(p.name)).matched).toBe(0);
      expect((await find("erased")).operators).toEqual([]);
      expect((await find("Agent-Court import")).matched).toBe(0);
      expect((await find("   ")).matched).toBe((await listErasableOperators(t.db, {})).matched);
    });

    it("uses only the first characters of a very long search", async () => {
      expect((await find("x".repeat(10_000))).matched).toBe(0);
      const p = await makePerson();
      const stem = "y".repeat(ADMIN_CONFIRM.operatorSearchMax);
      await t.sql("update operators set display_name = $2 where id = $1", [p.operator.id, `${stem}tail`]);
      expect((await find(`${stem}zzzz`)).operators.map((o) => o.id)).toEqual([p.operator.id]);
    });
  });
});
