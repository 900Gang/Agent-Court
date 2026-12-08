import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { SECRET_SCANNING } from "@/lib/config/constants";
import { createKeyStore, isOurToken, parseReport, verifySignature } from "@/lib/github/secretScanning";
import { makeValidKey } from "../helpers/makeKey";

// N11 Task 2 (AC-1109): the pure parts of the secret-scanning endpoint. Keys are generated here, so the real cryptography is
// exercised end to end. GitHub's own sample signature belongs to GitHub's keys and cannot be reproduced.

function newKeyPair(curve: "prime256v1" | "secp384r1" = "prime256v1") {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: curve });
  return { pem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKey };
}
const sign = (body: string | Uint8Array, privateKey: ReturnType<typeof newKeyPair>["privateKey"]) => createSign("SHA256").update(body).sign(privateKey, "base64");

// Assembled at run time: the repository is public and scanners flag whole tokens. The checksum is worked out, not typed.
const TOKEN = makeValidKey(["AbCdEfGh", "IjKlMnOp", "QrStUvWx", "YzAbCdEf"].join(""));

describe("verifySignature", () => {
  const { pem, privateKey } = newKeyPair();
  const body = JSON.stringify([{ token: TOKEN, type: "agent_court_api_key", url: "https://example.test/x", source: "commit" }]);
  const good = sign(body, privateKey);

  it("accepts a signature made over exactly this body", () => {
    expect(verifySignature({ body, signature: good, publicKeyPem: pem })).toBe(true);
  });

  it("accepts a body with non-ASCII text and a body of zero length, when they are what was signed", () => {
    const text = JSON.stringify([{ token: TOKEN, source: "café ☕" }]);
    expect(verifySignature({ body: text, signature: sign(text, privateKey), publicKeyPem: pem })).toBe(true);
    expect(verifySignature({ body: "", signature: sign("", privateKey), publicKeyPem: pem })).toBe(true);
  });

  it("refuses a body that differs by a single character", () => {
    expect(verifySignature({ body: body.replace("commit", "commiT"), signature: good, publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body: body + " ", signature: good, publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body: " " + body, signature: good, publicKeyPem: pem })).toBe(false);
  });

  it("takes the body as raw bytes, and judges the bytes: a signature over bytes with a byte order mark fits only those bytes", () => {
    const withMark = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(body)]);
    expect(verifySignature({ body: withMark, signature: sign(withMark, privateKey), publicKeyPem: pem })).toBe(true);
    // The signature of the text without the mark does not fit bytes that have it, and the other way round.
    expect(verifySignature({ body: withMark, signature: good, publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body: new TextEncoder().encode(body), signature: sign(withMark, privateKey), publicKeyPem: pem })).toBe(false);
    // Bytes that are the text are the same as the text.
    expect(verifySignature({ body: new TextEncoder().encode(body), signature: good, publicKeyPem: pem })).toBe(true);
  });

  it("refuses a body that was parsed and written out again: the check is over the raw text", () => {
    const pretty = JSON.stringify(JSON.parse(body), null, 2);
    expect(verifySignature({ body: pretty, signature: good, publicKeyPem: pem })).toBe(false);
  });

  it("refuses a signature made with a different key", () => {
    const other = newKeyPair();
    expect(verifySignature({ body, signature: sign(body, other.privateKey), publicKeyPem: pem })).toBe(false);
  });

  it("refuses a signature from a different curve", () => {
    const wrongCurve = newKeyPair("secp384r1");
    expect(verifySignature({ body, signature: sign(body, wrongCurve.privateKey), publicKeyPem: pem })).toBe(false);
  });

  it("refuses a truncated, extended or altered signature", () => {
    expect(verifySignature({ body, signature: good.slice(0, -4), publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body, signature: good + "AAAA", publicKeyPem: pem })).toBe(false);
    const flipped = good.slice(0, 10) + (good[10] === "A" ? "B" : "A") + good.slice(11);
    expect(verifySignature({ body, signature: flipped, publicKeyPem: pem })).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["not base64", "not base64 at all!!"],
    ["base64 with url-safe characters", "abc-def_ghi"],
    ["with whitespace", "AAAA AAAA"],
    ["with a newline", "AAAA\nAAAA"],
    ["far too long", "A".repeat(2000)],
  ])("refuses a signature that is %s, without throwing", (_label, signature) => {
    expect(verifySignature({ body, signature, publicKeyPem: pem })).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["not a key", "hello"],
    ["a private-key header", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----"],
    ["a key with garbage inside", "-----BEGIN PUBLIC KEY-----\nAAAAAAAA\n-----END PUBLIC KEY-----"],
  ])("refuses a public key that is %s, without throwing", (_label, publicKeyPem) => {
    expect(verifySignature({ body, signature: good, publicKeyPem })).toBe(false);
  });

  it("refuses values that are not strings, without throwing", () => {
    expect(verifySignature({ body: 5 as never, signature: good, publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body, signature: null as never, publicKeyPem: pem })).toBe(false);
    expect(verifySignature({ body, signature: good, publicKeyPem: undefined as never })).toBe(false);
  });
});

describe("isOurToken", () => {
  it("accepts our key format exactly: 46 characters with the right checksum", () => {
    expect(TOKEN).toHaveLength(46);
    expect(isOurToken(TOKEN)).toBe(true);
  });

  it.each([
    ["too short", TOKEN.slice(0, -1)],
    ["the right shape with the wrong checksum", TOKEN.slice(0, -1) + (TOKEN.endsWith("a") ? "b" : "a")],
    ["the right shape with one random character changed", TOKEN.slice(0, 12) + (TOKEN[12] === "a" ? "b" : "a") + TOKEN.slice(13)],
    ["a checksum with its letters in the other case", TOKEN.slice(0, 40) + TOKEN.slice(40).replace(/[A-Za-z]/g, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()))],
    ["the old 40 character format, with no checksum", TOKEN.slice(0, 40)],
    ["too long", TOKEN + "x"],
    ["another prefix", TOKEN.replace("ac_live_", "ac_test_")],
    ["no prefix", TOKEN.slice(8)],
    ["a character outside base62", TOKEN.slice(0, -1) + "-"],
    ["surrounded by spaces", ` ${TOKEN} `],
    ["with a newline", `${TOKEN}\n`],
    ["upper-case prefix", TOKEN.replace("ac_live_", "AC_LIVE_")],
    ["empty", ""],
  ])("refuses a token that is %s", (_label, value) => {
    expect(isOurToken(value)).toBe(false);
  });

  it.each([null, undefined, 5, {}, [], [TOKEN]])("refuses a value that is not a string (%s)", (value) => {
    expect(isOurToken(value)).toBe(false);
  });
});

describe("parseReport", () => {
  const item = (over: Record<string, unknown> = {}) => ({ token: TOKEN, type: "agent_court_api_key", url: "https://example.test/x", source: "commit", ...over });

  it("reads the token and a plain source word, and ignores everything else", () => {
    expect(parseReport(JSON.stringify([item()]))).toEqual({ items: [{ token: TOKEN, source: "commit" }] });
  });

  it("never reads the reported address", () => {
    const text = JSON.stringify(parseReport(JSON.stringify([item({ url: "https://secret-place.example/private" })])));
    expect(text).not.toContain("secret-place");
  });

  it("accepts an empty report", () => {
    expect(parseReport("[]")).toEqual({ items: [] });
  });

  it("keeps a token that is not ours: the service ignores it, the parser does not judge it", () => {
    expect(parseReport(JSON.stringify([item({ token: "ghp_something" })]))?.items[0].token).toBe("ghp_something");
  });

  it.each([
    ["is not a short lower-case word", "Commit!"],
    ["has spaces", "a b"],
    ["is far too long", "a".repeat(40)],
    ["is a number", 5],
    ["is an object", { x: 1 }],
  ])("drops a source that %s", (_label, source) => {
    expect(parseReport(JSON.stringify([item({ source })]))?.items[0].source).toBeNull();
  });

  it("gives a null source when there is none", () => {
    expect(parseReport(JSON.stringify([{ token: TOKEN, type: "agent_court_api_key" }]))?.items[0].source).toBeNull();
  });

  it.each([
    ["not JSON", "not json"],
    ["an empty body", ""],
    ["an object", '{"token":"x"}'],
    ["a string", '"x"'],
    ["null", "null"],
    ["a number", "5"],
    ["an array with a string in it", '["x"]'],
    ["an array with null in it", "[null]"],
    ["an array with an array in it", "[[]]"],
    ["an item with no token", '[{"type":"x"}]'],
    ["an item with an empty token", '[{"token":""}]'],
    ["an item whose token is a number", '[{"token":5}]'],
    ["an item whose token is too long", JSON.stringify([{ token: "a".repeat(SECRET_SCANNING.maxTokenLength + 1) }])],
  ])("refuses %s", (_label, body) => {
    expect(parseReport(body)).toBeNull();
  });

  it("refuses a report with more than the limit of items, and accepts exactly the limit", () => {
    const many = (n: number) => JSON.stringify(Array.from({ length: n }, () => item()));
    expect(parseReport(many(SECRET_SCANNING.maxItems + 1))).toBeNull();
    expect(parseReport(many(SECRET_SCANNING.maxItems))?.items).toHaveLength(SECRET_SCANNING.maxItems);
  });

  it("refuses the whole report when one item is bad: nothing is half-read", () => {
    expect(parseReport(JSON.stringify([item(), { type: "x" }, item()]))).toBeNull();
  });
});

describe("createKeyStore", () => {
  const first = newKeyPair().pem;
  const second = newKeyPair().pem;
  const listing = (keys: Record<string, string>) =>
    new Response(JSON.stringify({ public_keys: Object.entries(keys).map(([key_identifier, key]) => ({ key_identifier, key, is_current: true })) }), { status: 200 });

  function setup(responses: Array<() => Response | Promise<Response>>) {
    let clock = 1_000_000;
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      const make = responses[Math.min(call, responses.length - 1)];
      call += 1;
      return make();
    });
    const store = createKeyStore({ fetchImpl: fetchImpl as never, now: () => clock });
    return { store, fetchImpl, advance: (ms: number) => (clock += ms) };
  }

  it("fetches GitHub's keys on first use, from the published address, with no credentials", async () => {
    const { store, fetchImpl } = setup([() => listing({ abc: first })]);
    expect(await store.getKey("abc")).toBe(first);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SECRET_SCANNING.keysUrl);
    expect(Object.keys(init.headers as Record<string, string>).join(",").toLowerCase()).not.toContain("authorization");
  });

  it("keeps the keys for an hour, then fetches again", async () => {
    const { store, fetchImpl, advance } = setup([() => listing({ abc: first })]);
    await store.getKey("abc");
    advance(SECRET_SCANNING.keyCacheMs - 1);
    await store.getKey("abc");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    advance(1);
    await store.getKey("abc");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("makes one fresh fetch for an identifier it does not know, but not within a minute of the last fetch", async () => {
    const { store, fetchImpl, advance } = setup([() => listing({ abc: first }), () => listing({ abc: first, def: second })]);
    await store.getKey("abc");
    expect(await store.getKey("def")).toBeNull(); // the keys were just fetched
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    advance(SECRET_SCANNING.keyRefetchMinMs);
    expect(await store.getKey("def")).toBe(second);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("cannot be made to fetch on every request by asking for unknown identifiers", async () => {
    const { store, fetchImpl, advance } = setup([() => listing({ abc: first })]);
    await store.getKey("abc");
    for (let index = 0; index < 50; index += 1) await store.getKey(`unknown-${index}`);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    advance(SECRET_SCANNING.keyRefetchMinMs);
    for (let index = 0; index < 50; index += 1) await store.getKey(`other-${index}`);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each(["", "has space", "a/b", "../x", "x".repeat(200), "a?b=c", "new\nline"])("answers null without any fetch for the identifier %j", async (identifier) => {
    const { store, fetchImpl } = setup([() => listing({ abc: first })]);
    expect(await store.getKey(identifier)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("shares one fetch between calls that arrive together", async () => {
    let release: (response: Response) => void = () => undefined;
    const { store, fetchImpl } = setup([() => new Promise<Response>((resolve) => (release = resolve)) as never]);
    const calls = [store.getKey("abc"), store.getKey("abc"), store.getKey("abc")];
    release(listing({ abc: first }));
    expect(await Promise.all(calls)).toEqual([first, first, first]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("answers null, and keeps going, when the fetch fails", async () => {
    const { store, advance } = setup([
      () => {
        throw new Error("network down: secret-host");
      },
      () => listing({ abc: first }),
    ]);
    expect(await store.getKey("abc")).toBeNull();
    advance(SECRET_SCANNING.keyRefetchMinMs);
    expect(await store.getKey("abc")).toBe(first);
  });

  it("keeps the keys it had when a later fetch fails or answers nonsense", async () => {
    const { store, advance } = setup([() => listing({ abc: first }), () => new Response("oops", { status: 500 }), () => new Response("not json", { status: 200 })]);
    expect(await store.getKey("abc")).toBe(first);
    advance(SECRET_SCANNING.keyCacheMs);
    expect(await store.getKey("abc")).toBe(first);
    advance(SECRET_SCANNING.keyCacheMs);
    expect(await store.getKey("abc")).toBe(first);
  });

  it.each([
    ["not an object", "[]"],
    ["no public_keys", "{}"],
    ["public_keys that is not a list", '{"public_keys":5}'],
    ["a list with no usable key", '{"public_keys":[{"key_identifier":"abc","key":"not a pem"},{"key":"x"},null,5]}'],
  ])("treats an answer that is %s as having no keys", async (_label, body) => {
    const { store } = setup([() => new Response(body, { status: 200 })]);
    expect(await store.getKey("abc")).toBeNull();
  });

  it("skips an entry that is not usable and still reads the ones that are", async () => {
    const body = JSON.stringify({ public_keys: [{ key_identifier: "bad id", key: first }, { key_identifier: "good", key: first }, { key_identifier: "worse", key: "nope" }] });
    const { store } = setup([() => new Response(body, { status: 200 })]);
    expect(await store.getKey("good")).toBe(first);
    expect(await store.getKey("worse")).toBeNull();
  });

  it("gives up on a fetch that takes too long", async () => {
    const hang = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
    const store = createKeyStore({ fetchImpl: hang as never, timeoutMs: 20 });
    expect(await store.getKey("abc")).toBeNull();
  });
});
