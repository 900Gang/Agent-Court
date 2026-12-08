import { createSign, generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/types";
import { SECRET_SCANNING } from "@/lib/config/constants";
import { handleSecretScanning, type SecretScanningDeps } from "@/lib/http/handlers/secretScanning";
import type { KeyStore } from "@/lib/github/secretScanning";
import { issueKey } from "@/lib/services/keyService";
import { createRecordingMailer } from "../helpers/email";
import { createFixtures } from "../helpers/fixtures";
import { makeValidKey } from "../helpers/makeKey";
import { createTestDb, type TestDb } from "../helpers/db";
import { operators } from "@/db/schema";
import { eq } from "drizzle-orm";

// N11 Task 2 (AC-1109): the endpoint itself. The signature check is its only gate, so every way a request can be wrong is
// tried, and each must leave every key live, the audit log empty and the mail unsent. The 401 must not touch the database.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const BASE = "https://court.example.test";
const IDENTIFIER = "key-id-1";
const GITHUB = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const GITHUB_PEM = GITHUB.publicKey.export({ type: "spki", format: "pem" }).toString();
const ATTACKER = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const sign = (body: string | Uint8Array, privateKey = GITHUB.privateKey) => createSign("SHA256").update(body).sign(privateKey, "base64");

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

const spies = (["debug", "info", "warn", "error", "log"] as const).map((level) => vi.spyOn(console, level));
beforeEach(() => spies.forEach((spy) => spy.mockImplementation(() => undefined)));
afterEach(() => spies.forEach((spy) => spy.mockClear()));
const logged = () => spies.flatMap((spy) => spy.mock.calls.flat()).map(String).join("\n");

/** Knows GitHub's key under one identifier, and nothing else. */
const keys = (): KeyStore & { getKey: ReturnType<typeof vi.fn> } => ({ getKey: vi.fn(async (identifier: string) => (identifier === IDENTIFIER ? GITHUB_PEM : null)) });

/** A database that must never be touched: used to prove that a refusal does no database work. */
const untouchable = new Proxy({}, { get: () => { throw new Error("the database was touched"); } }) as unknown as Database;

async function liveKey() {
  const made = await f.makeAgent();
  await t.db.update(operators).set({ email: "owner@example.test" }).where(eq(operators.id, made.operator.id));
  const issued = f.unwrap(await issueKey(t.db, made.operator, made.agent.id, { scopes: ["read"] }));
  return { ...made, key: issued.key, keyId: issued.record.id };
}

const reportBody = (...tokens: string[]) => JSON.stringify(tokens.map((token) => ({ token, type: "agent_court_api_key", url: "https://example.test/private-place", source: "commit" })));

function post(body: string, headers: Record<string, string> | null = {}) {
  const withDefaults = headers === null ? {} : { "github-public-key-identifier": IDENTIFIER, "github-public-key-signature": sign(body), ...headers };
  return new Request(`${BASE}/api/webhooks/github-secret-scanning`, { method: "POST", headers: withDefaults, body });
}

const call = (request: Request, over: Partial<SecretScanningDeps> = {}) => {
  const mailer = createRecordingMailer();
  const deps: SecretScanningDeps = { db: t.db, keys: keys(), mailer, baseUrl: BASE, ...over };
  return { mailer, deps, done: handleSecretScanning(request, deps) };
};

const revoked = async (id: string) => (await t.sql("select revoked_at from api_keys where id = $1", [id]))[0].revoked_at;
const auditRows = async () => (await t.sql("select 1 from audit_log where action = 'key.leaked'")).length;

async function expectUntouched(a: { keyId: string }, mailer: { messages: unknown[] }) {
  expect(await revoked(a.keyId)).toBeNull();
  expect(await auditRows()).toBe(0);
  expect(mailer.messages).toHaveLength(0);
}

describe("a good request", () => {
  it("revokes the key, answers 200 with counts only, and tells the operator", async () => {
    const a = await liveKey();
    const { mailer, done } = call(post(reportBody(a.key)));
    const response = await done;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ items: 1, ignored: 0, unknown: 0, revoked: 1, alreadyInactive: 0, notified: 1 });
    expect(await revoked(a.keyId)).not.toBeNull();
    expect(await auditRows()).toBe(1);
    expect(mailer.messages).toHaveLength(1);
  });

  it("asks the key store for the identifier in the header, as it is written there", async () => {
    const a = await liveKey();
    const store = keys();
    await call(post(reportBody(a.key)), { keys: store }).done;
    expect(store.getKey).toHaveBeenCalledWith(IDENTIFIER);
  });

  it("does the same on a repeat: it answers 200, and changes and sends nothing more", async () => {
    const a = await liveKey();
    const body = reportBody(a.key);
    await call(post(body)).done;
    const second = call(post(body));
    const response = await second.done;
    expect(await response.json()).toMatchObject({ revoked: 0, alreadyInactive: 1, notified: 0 });
    expect(second.mailer.messages).toHaveLength(0);
    expect(await auditRows()).toBe(1);
  });

  it("accepts header names in any case", async () => {
    const a = await liveKey();
    const body = reportBody(a.key);
    const request = new Request(`${BASE}/api/webhooks/github-secret-scanning`, {
      method: "POST",
      headers: { "GITHUB-PUBLIC-KEY-IDENTIFIER": IDENTIFIER, "Github-Public-Key-Signature": sign(body) },
      body,
    });
    expect((await call(request).done).status).toBe(200);
  });

  it("takes an empty report and a report of tokens that are not ours, and revokes nothing", async () => {
    const a = await liveKey();
    for (const body of ["[]", reportBody("ghp_notours", "AKIAIOSFODNN7EXAMPLE")]) {
      const response = await call(post(body)).done;
      expect(response.status).toBe(200);
    }
    expect(await revoked(a.keyId)).toBeNull();
  });

  it("ignores a token with our shape but the wrong checksum, without touching the database", async () => {
    const real = makeValidKey("Rt");
    const lastChar = real.slice(-1);
    const wrongChecksum = real.slice(0, -1) + (lastChar === "a" ? "b" : "a");
    const wrongRandom = real.slice(0, 8) + (real[8] === "a" ? "b" : "a") + real.slice(9);
    const response = await call(post(reportBody(wrongChecksum, wrongRandom)), { db: untouchable }).done;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: 2, ignored: 2, unknown: 0, revoked: 0, alreadyInactive: 0, notified: 0 });
  });

  it("revokes the live key in a report that also holds a token with the wrong checksum", async () => {
    const a = await liveKey();
    const wrong = a.key.slice(0, -1) + (a.key.endsWith("a") ? "b" : "a");
    const { mailer, done } = call(post(reportBody(wrong, a.key)));
    const response = await done;
    expect(await response.json()).toEqual({ items: 2, ignored: 1, unknown: 0, revoked: 1, alreadyInactive: 0, notified: 1 });
    expect(await revoked(a.keyId)).not.toBeNull();
    expect(mailer.messages).toHaveLength(1);
  });

  it("does not revoke the real key when the report holds it with one character changed", async () => {
    const a = await liveKey();
    const wrong = a.key.slice(0, 20) + (a.key[20] === "a" ? "b" : "a") + a.key.slice(21);
    const { mailer, done } = call(post(reportBody(wrong)));
    expect(await (await done).json()).toMatchObject({ ignored: 1, revoked: 0 });
    await expectUntouched(a, mailer);
  });

  it("answers 200 and still revokes when the mail provider is not set", async () => {
    const a = await liveKey();
    const response = await call(post(reportBody(a.key)), { mailer: null }).done;
    expect(await response.json()).toMatchObject({ revoked: 1, notified: 0 });
  });

  it("accepts a body of exactly the size limit", async () => {
    const body = "[]" + " ".repeat(SECRET_SCANNING.maxBodyBytes - 2);
    expect(new TextEncoder().encode(body).byteLength).toBe(SECRET_SCANNING.maxBodyBytes);
    expect((await call(post(body)).done).status).toBe(200);
  });
});

describe("a request that is not a POST", () => {
  it.each(["GET", "PUT", "PATCH", "DELETE"])("%s is a fixed 405 that names POST, with no database work", async (method) => {
    const request = new Request(`${BASE}/api/webhooks/github-secret-scanning`, { method });
    const response = await handleSecretScanning(request, { db: untouchable, keys: keys(), mailer: null, baseUrl: BASE });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
  });
});

describe("a request that is not from GitHub: the same fixed 401, no database work, no side effect", () => {
  async function expectFixed401(request: Request, store: KeyStore = keys()) {
    const mailer = createRecordingMailer();
    const response = await handleSecretScanning(request, { db: untouchable, keys: store, mailer, baseUrl: BASE });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(mailer.messages).toHaveLength(0);
  }

  it("with no signature headers at all", async () => {
    await expectFixed401(post(reportBody("x"), null));
  });

  it("with only the identifier", async () => {
    const request = new Request(`${BASE}/x`, { method: "POST", headers: { "github-public-key-identifier": IDENTIFIER }, body: "[]" });
    await expectFixed401(request);
  });

  it("with only the signature", async () => {
    const request = new Request(`${BASE}/x`, { method: "POST", headers: { "github-public-key-signature": sign("[]") }, body: "[]" });
    await expectFixed401(request);
  });

  it("with empty header values", async () => {
    await expectFixed401(post("[]", { "github-public-key-identifier": "", "github-public-key-signature": "" }));
  });

  it("with an identifier that GitHub's keys do not have", async () => {
    await expectFixed401(post("[]", { "github-public-key-identifier": "some-other-id" }));
  });

  it("with a signature made by someone else's key", async () => {
    const body = reportBody("x");
    await expectFixed401(post(body, { "github-public-key-signature": sign(body, ATTACKER.privateKey) }));
  });

  it("with a body that was changed after it was signed", async () => {
    const body = reportBody("x");
    const request = new Request(`${BASE}/x`, { method: "POST", headers: { "github-public-key-identifier": IDENTIFIER, "github-public-key-signature": sign(body) }, body: body + " " });
    await expectFixed401(request);
  });

  it("with a signature over a different body", async () => {
    await expectFixed401(post(reportBody("x"), { "github-public-key-signature": sign(reportBody("y")) }));
  });

  it.each(["", "AAAA", "not base64!", "A".repeat(500)])("with the signature %j", async (signature) => {
    await expectFixed401(post(reportBody("x"), { "github-public-key-signature": signature }));
  });

  it("when GitHub's keys cannot be had at all", async () => {
    await expectFixed401(post(reportBody("x")), { getKey: async () => null });
  });

  it("with a body that would be refused as bad JSON: the signature is judged first, so it is a 401, not a 400", async () => {
    await expectFixed401(post("not json", { "github-public-key-signature": sign("not json", ATTACKER.privateKey) }));
  });

  it("whatever the body holds, and without reading a token", async () => {
    const a = await liveKey();
    const { mailer, done } = call(post(reportBody(a.key), { "github-public-key-signature": sign(reportBody(a.key), ATTACKER.privateKey) }));
    expect((await done).status).toBe(401);
    await expectUntouched(a, mailer);
  });

  it("answers the same body for every kind of failure", async () => {
    const bodies = new Set<string>();
    for (const request of [post("[]", null), post("[]", { "github-public-key-identifier": "nope" }), post("[]", { "github-public-key-signature": sign("[]", ATTACKER.privateKey) })]) {
      const response = await handleSecretScanning(request, { db: untouchable, keys: keys(), mailer: null, baseUrl: BASE });
      bodies.add(`${response.status} ${await response.text()}`);
    }
    expect([...bodies]).toEqual(['401 {"error":"unauthorized"}']);
  });
});

describe("the signature is over the raw bytes, not over decoded text", () => {
  const BOM = [0xef, 0xbb, 0xbf];
  const bytesOf = (...parts: (number[] | string)[]) =>
    new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...new TextEncoder().encode(part)] : part)));
  const postBytes = (body: Uint8Array, signature: string) =>
    new Request(`${BASE}/api/webhooks/github-secret-scanning`, {
      method: "POST",
      headers: { "github-public-key-identifier": IDENTIFIER, "github-public-key-signature": signature },
      body: new Uint8Array(body),
    });

  it("accepts a signature made over bytes with a byte order mark, then refuses the body as not a report (400, never 401)", async () => {
    // With ignoreBOM the mark stays in the decoded text, and JSON.parse does not accept it. That strictness is deliberate:
    // GitHub does not send a mark, so a body with one is not what GitHub signed and sent.
    const a = await liveKey();
    const body = bytesOf(BOM, reportBody(a.key));
    const { mailer, done } = call(postBytes(body, sign(body)));
    const response = await done;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_request" });
    await expectUntouched(a, mailer);
  });

  it("refuses the same bytes when the signature is the one for the body without the mark: 401", async () => {
    const a = await liveKey();
    const plain = reportBody(a.key);
    const withMark = bytesOf(BOM, plain);
    const { mailer, done } = call(postBytes(withMark, sign(plain)));
    expect((await done).status).toBe(401);
    await expectUntouched(a, mailer);
  });

  it("answers a signed body that is not UTF-8 with the fixed 400, not a 401, and does nothing", async () => {
    const a = await liveKey();
    const body = bytesOf("[]", [0xff]);
    const { mailer, done } = call(postBytes(body, sign(body)));
    const response = await done;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_request" });
    await expectUntouched(a, mailer);
  });

  it("answers an unsigned body that is not UTF-8 with 401, before it is decoded", async () => {
    const body = bytesOf("[]", [0xff]);
    const response = await handleSecretScanning(postBytes(body, sign("[]", ATTACKER.privateKey)), { db: untouchable, keys: keys(), mailer: null, baseUrl: BASE });
    expect(response.status).toBe(401);
  });
});

describe("a request that is signed but is not a report: a fixed 400, no side effect", () => {
  it.each([
    ["not JSON", "not json"],
    ["an empty body", ""],
    ["an object", '{"token":"x"}'],
    ["a string", '"x"'],
    ["an array of strings", '["x"]'],
    ["an array with a bad item among good ones", '[{"token":"ac_live_x"},{"type":"y"}]'],
    ["an item with a token that is too long", JSON.stringify([{ token: "a".repeat(SECRET_SCANNING.maxTokenLength + 1) }])],
    ["more items than the limit", JSON.stringify(Array.from({ length: SECRET_SCANNING.maxItems + 1 }, () => ({ token: "x" })))],
  ])("%s", async (_label, body) => {
    const a = await liveKey();
    const { mailer, done } = call(post(body));
    const response = await done;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_request" });
    await expectUntouched(a, mailer);
  });

  it("does not revoke a key that is in a report with a bad item: nothing is half-done", async () => {
    const a = await liveKey();
    const body = JSON.stringify([{ token: a.key }, { nope: true }]);
    const { mailer, done } = call(post(body));
    expect((await done).status).toBe(400);
    await expectUntouched(a, mailer);
  });
});

describe("a body that is too large: a fixed 413", () => {
  it("is refused from the declared length, before anything is read or any key is asked for", async () => {
    const store = keys();
    const request = post("[]", { "content-length": String(SECRET_SCANNING.maxBodyBytes + 1) });
    const response = await handleSecretScanning(request, { db: untouchable, keys: store, mailer: null, baseUrl: BASE });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "too_large" });
    expect(store.getKey).not.toHaveBeenCalled();
  });

  it("is refused while it is being read, when it does not declare its length", async () => {
    const big = "[" + " ".repeat(SECRET_SCANNING.maxBodyBytes + 10) + "]";
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big));
        controller.close();
      },
    });
    const request = new Request(`${BASE}/x`, {
      method: "POST",
      headers: { "github-public-key-identifier": IDENTIFIER, "github-public-key-signature": sign(big) },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const response = await handleSecretScanning(request, { db: untouchable, keys: keys(), mailer: null, baseUrl: BASE });
    expect(response.status).toBe(413);
  });

  it("is refused one byte over the limit, even with a valid signature", async () => {
    const a = await liveKey();
    const body = "[]" + " ".repeat(SECRET_SCANNING.maxBodyBytes - 1);
    const { mailer, done } = call(post(body));
    expect((await done).status).toBe(413);
    await expectUntouched(a, mailer);
  });
});

describe("what gets logged", () => {
  it("is counts only: no token, no reported address, no signature, no key identifier", async () => {
    const a = await liveKey();
    const body = reportBody(a.key);
    const signature = sign(body);
    await call(post(body, { "github-public-key-signature": signature })).done;
    const text = logged();
    expect(text).toContain("secret scanning report");
    expect(text).not.toContain(a.key);
    expect(text).not.toContain(a.key.slice(12));
    expect(text).not.toContain("private-place");
    expect(text).not.toContain(signature);
  });

  it("is nothing from the body when the request is refused", async () => {
    const a = await liveKey();
    const body = reportBody(a.key);
    await call(post(body, { "github-public-key-signature": sign(body, ATTACKER.privateKey) })).done;
    await call(post("not json")).done;
    const text = logged();
    expect(text).not.toContain(a.key);
    expect(text).not.toContain("private-place");
    expect(text).not.toContain("not json");
  });
});

describe("the route file", () => {
  it("exports POST only", async () => {
    const route = await import("@/app/api/webhooks/github-secret-scanning/route");
    expect(typeof route.POST).toBe("function");
    expect(Object.keys(route).sort()).toEqual(["POST", "dynamic"]);
  });
});
