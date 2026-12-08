import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { operators } from "@/db/schema";
import { hashApiKey } from "@/lib/auth/apiKey";
import { handleLeakedTokens, type LeakDeps } from "@/lib/services/leakedKeyService";
import { issueKey, revokeKey } from "@/lib/services/keyService";
import { createRecordingMailer, throwingMailer } from "../helpers/email";
import { createFixtures } from "../helpers/fixtures";
import { makeValidKey } from "../helpers/makeKey";
import { createTestDb, type TestDb } from "../helpers/db";

// N11 Task 2 (AC-1109): what happens to a key that GitHub reports. Revoked once, audited once, the operator told once.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const BASE = "https://court.example.test";
const NOW = new Date("2026-11-22T12:00:00.000Z");

beforeAll(async () => {
  t = await createTestDb();
  await t.sql("set role app_server");
  f = createFixtures(t);
});

afterAll(async () => {
  await t.sql("reset role");
  await t.close();
});

beforeEach(async () => {
  await t.sql("reset role");
  await t.sql("truncate audit_log, notification_log");
  await t.sql("set role app_server");
});

async function liveKey(over: { email?: string | null } = {}) {
  const made = await f.makeAgent();
  await t.db.update(operators).set({ email: over.email === undefined ? "owner@example.test" : over.email }).where(eqId(made.operator.id));
  const issued = f.unwrap(await issueKey(t.db, made.operator, made.agent.id, { scopes: ["read"] }));
  return { ...made, key: issued.key, keyId: issued.record.id, prefix: issued.record.keyPrefix };
}

const deps = (over: Partial<LeakDeps> = {}): LeakDeps => ({ mailer: createRecordingMailer(), baseUrl: BASE, now: NOW, ...over });
const report = (...tokens: string[]) => tokens.map((token) => ({ token, source: "commit" as string | null }));
const keyRow = async (id: string) => (await t.sql("select revoked_at from api_keys where id = $1", [id]))[0];
const audit = () => t.sql("select * from audit_log where action = 'key.leaked' order by created_at");
const claims = () => t.sql("select * from notification_log where kind = 'key_leaked'");

describe("a live key", () => {
  it("is revoked, audited with no token in the row, and its operator is told once", async () => {
    const a = await liveKey();
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    expect(summary).toEqual({ items: 1, ignored: 0, unknown: 0, revoked: 1, alreadyInactive: 0, notified: 1 });

    expect((await keyRow(a.keyId)).revoked_at).not.toBeNull();
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: "system", actor_id: null, target: a.keyId });
    expect(rows[0].metadata).toEqual({ agentId: a.agent.id, source: "commit" });
    expect(JSON.stringify(rows)).not.toContain(a.key);
    expect(await claims()).toHaveLength(1);

    expect(mailer.messages).toHaveLength(1);
    expect(mailer.messages[0].to).toBe("owner@example.test");
    expect(mailer.messages[0].subject).toBe("Agent-Court: an API key of yours was found in public and revoked");
    expect(mailer.messages[0].text).toContain(a.prefix);
    expect(mailer.messages[0].text).toContain(a.agent.handle);
    expect(mailer.messages[0].text).toContain(`${BASE}/dashboard/agents/${a.agent.id}/keys`);
  });

  it("is not revoked again by a second report, and no second email is sent", async () => {
    const a = await liveKey();
    const mailer = createRecordingMailer();
    await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    const again = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    expect(again).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 0 });
    expect(await audit()).toHaveLength(1);
    expect(mailer.messages).toHaveLength(1);
  });

  it("is counted once when the same token appears twice in one report", async () => {
    const a = await liveKey();
    const summary = await handleLeakedTokens(t.db, report(a.key, a.key), deps());
    expect(summary).toMatchObject({ items: 2, revoked: 1, alreadyInactive: 0 });
    expect(await audit()).toHaveLength(1);
  });

  it("revokes several keys of several operators in one report, each with its own notice", async () => {
    const a = await liveKey();
    const b = await liveKey();
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(a.key, b.key), deps({ mailer }));
    expect(summary).toMatchObject({ revoked: 2, notified: 2 });
    expect(mailer.messages.map((message) => message.to)).toEqual(["owner@example.test", "owner@example.test"]);
  });

  it("stops the key working: its hash is still there and it is marked revoked", async () => {
    const a = await liveKey();
    await handleLeakedTokens(t.db, report(a.key), deps());
    const [row] = await t.sql("select key_hash, revoked_at from api_keys where id = $1", [a.keyId]);
    expect(row.key_hash).toBe(hashApiKey(a.key));
    expect(new Date(row.revoked_at as string)).toEqual(NOW);
  });

  it("leaves the agent's other keys alone", async () => {
    const a = await liveKey();
    const second = f.unwrap(await issueKey(t.db, a.operator, a.agent.id, { scopes: ["read"] }));
    await handleLeakedTokens(t.db, report(a.key), deps());
    expect((await keyRow(second.record.id)).revoked_at).toBeNull();
  });

  it("records no source when GitHub's word is not a plain one", async () => {
    const a = await liveKey();
    await handleLeakedTokens(t.db, [{ token: a.key, source: null }], deps());
    expect((await audit())[0].metadata).toEqual({ agentId: a.agent.id });
  });
});

describe("keys that need nothing done", () => {
  it("counts a key that is already revoked, and changes and sends nothing", async () => {
    const a = await liveKey();
    await t.sql("reset role");
    await t.sql("update api_keys set revoked_at = $2 where id = $1", [a.keyId, new Date(NOW.getTime() - 86_400_000).toISOString()]);
    await t.sql("set role app_server");
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    expect(summary).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 0 });
    expect(await audit()).toHaveLength(0);
    expect(mailer.messages).toHaveLength(0);
  });

  it("counts an expired key as inactive and leaves its row alone", async () => {
    const a = await liveKey();
    await t.sql("reset role");
    await t.sql("update api_keys set expires_at = $2 where id = $1", [a.keyId, new Date(NOW.getTime() - 1000).toISOString()]);
    await t.sql("set role app_server");
    const summary = await handleLeakedTokens(t.db, report(a.key), deps());
    expect(summary).toMatchObject({ revoked: 0, alreadyInactive: 1 });
    expect((await keyRow(a.keyId)).revoked_at).toBeNull();
  });

  it("counts a well-formed token that matches no key as unknown, and changes nothing", async () => {
    const a = await liveKey();
    const other = makeValidKey("Un");
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(other), deps({ mailer }));
    expect(summary).toEqual({ items: 1, ignored: 0, unknown: 1, revoked: 0, alreadyInactive: 0, notified: 0 });
    expect((await keyRow(a.keyId)).revoked_at).toBeNull();
    expect(mailer.messages).toHaveLength(0);
  });

  it.each([
    ["a token with another prefix", (key: string) => key.replace("ac_live_", "ac_test_")],
    ["a token with a character it cannot have", (key: string) => key.slice(0, -1) + "-"],
    ["a token with the wrong checksum", (key: string) => key.slice(0, -1) + (key.endsWith("a") ? "b" : "a")],
    ["a token with one random character changed", (key: string) => key.slice(0, 10) + (key[10] === "a" ? "b" : "a") + key.slice(11)],
    ["a token with text around it", (key: string) => `token=${key}`],
    ["the hash of the key", (key: string) => hashApiKey(key)],
    ["a token that is too long", (key: string) => key + key],
    ["an empty token", () => ""],
  ])("ignores %s, and the real key stays live", async (_label, change) => {
    const a = await liveKey();
    const summary = await handleLeakedTokens(t.db, report(change(a.key)), deps());
    expect(summary).toMatchObject({ ignored: 1, revoked: 0, unknown: 0 });
    expect((await keyRow(a.keyId)).revoked_at).toBeNull();
  });

  it("handles an empty report", async () => {
    expect(await handleLeakedTokens(t.db, [], deps())).toEqual({ items: 0, ignored: 0, unknown: 0, revoked: 0, alreadyInactive: 0, notified: 0 });
  });
});

describe("the operator's notice", () => {
  it("is not sent when there is no mail provider or no site address, but the key is still revoked", async () => {
    const a = await liveKey();
    const summary = await handleLeakedTokens(t.db, report(a.key), deps({ mailer: null }));
    expect(summary).toMatchObject({ revoked: 1, notified: 0 });
    expect((await keyRow(a.keyId)).revoked_at).not.toBeNull();
    const b = await liveKey();
    expect(await handleLeakedTokens(t.db, report(b.key), deps({ baseUrl: null }))).toMatchObject({ revoked: 1, notified: 0 });
    expect(await claims()).toHaveLength(0);
  });

  it("is not sent when the operator has no address, and nothing is claimed", async () => {
    const a = await liveKey({ email: null });
    const mailer = createRecordingMailer();
    expect(await handleLeakedTokens(t.db, report(a.key), deps({ mailer }))).toMatchObject({ revoked: 1, notified: 0 });
    expect(mailer.messages).toHaveLength(0);
    expect(await claims()).toHaveLength(0);
  });

  it("is not sent to an operator who is suspended or deleted", async () => {
    const a = await liveKey();
    await t.sql("reset role");
    await t.sql("update operators set status = 'suspended' where id = $1", [a.operator.id]);
    await t.sql("set role app_server");
    const mailer = createRecordingMailer();
    expect(await handleLeakedTokens(t.db, report(a.key), deps({ mailer }))).toMatchObject({ revoked: 1, notified: 0 });
    expect(mailer.messages).toHaveLength(0);
  });

  it("gives the claim back when the send fails, and still revokes the key", async () => {
    const a = await liveKey();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mailer = createRecordingMailer();
    mailer.failNext();
    const first = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    expect(first).toMatchObject({ revoked: 1, notified: 0 });
    expect(await claims()).toHaveLength(0);
    expect(mailer.messages).toHaveLength(0);
    expect((await keyRow(a.keyId)).revoked_at).not.toBeNull();
  });

  it("tells the operator on a later report when the first send failed, once, and not on a third", async () => {
    const a = await liveKey();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = createRecordingMailer();
    failing.failNext();
    const first = await handleLeakedTokens(t.db, report(a.key), deps({ mailer: failing }));
    expect(first).toMatchObject({ revoked: 1, alreadyInactive: 0, notified: 0 });
    expect(failing.messages).toHaveLength(0);

    // The key is already revoked now, but the operator was never told, so this report sends the notice.
    const working = createRecordingMailer();
    const second = await handleLeakedTokens(t.db, report(a.key), deps({ mailer: working }));
    expect(second).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 1 });
    expect(working.messages).toHaveLength(1);
    expect(working.messages[0].to).toBe("owner@example.test");
    expect(working.messages[0].text).toContain(a.prefix);
    expect(await claims()).toHaveLength(1);
    // No second revocation and no second audit row.
    expect(await audit()).toHaveLength(1);

    const third = await handleLeakedTokens(t.db, report(a.key), deps({ mailer: working }));
    expect(third).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 0 });
    expect(working.messages).toHaveLength(1);
    expect(await claims()).toHaveLength(1);
  });

  it("does not email about a key the operator revoked themselves, which has no key.leaked row", async () => {
    const a = await liveKey();
    f.unwrap(await revokeKey(t.db, a.operator, a.keyId, new Date(NOW.getTime() - 3_600_000)));
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    expect(summary).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 0 });
    expect(mailer.messages).toHaveLength(0);
    expect(mailer.attempts).toBe(0);
    expect(await claims()).toHaveLength(0);
    expect(await audit()).toHaveLength(0);
  });

  it("logs the class of a send failure and nothing from its message", async () => {
    const a = await liveKey();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await handleLeakedTokens(t.db, report(a.key), deps({ mailer: throwingMailer }));
    const text = warn.mock.calls.flat().join("\n");
    warn.mockRestore();
    expect(text).toContain("leaked key notice failed");
    expect(text).not.toContain("SENTINEL_FAILURE_TEXT");
    expect(text).not.toContain(a.key);
  });
});

describe("what leaves the service", () => {
  it("holds no token anywhere: not in the summary, the audit row, the claim or the email", async () => {
    const a = await liveKey();
    const mailer = createRecordingMailer();
    const summary = await handleLeakedTokens(t.db, report(a.key), deps({ mailer }));
    const everything = JSON.stringify([summary, await audit(), await claims(), mailer.messages]);
    expect(everything).not.toContain(a.key);
    expect(everything).not.toContain(a.key.slice(12));
  });
});

import { eq } from "drizzle-orm";
function eqId(id: string) {
  return eq(operators.id, id);
}
