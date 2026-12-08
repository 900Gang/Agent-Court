import { describe, expect, it } from "vitest";
import {
  computeKeyChecksum,
  crc32,
  extractBearerKey,
  generateApiKey,
  hashApiKey,
  isWellFormedKey,
} from "@/lib/auth/apiKey";
import { API_KEY_BODY_LENGTH, API_KEY_CHECKSUM_LENGTH, API_KEY_PREFIX, API_KEY_RANDOM_LENGTH } from "@/lib/config/constants";
import { makeValidKey } from "../helpers/makeKey";

const KEY = makeValidKey(); // 8 prefix + 32 random + 6 checksum = 46 characters
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const RANDOM_START = API_KEY_PREFIX.length;
const CHECKSUM_START = RANDOM_START + API_KEY_RANDOM_LENGTH;

/** The same key with the character at `index` swapped for a different base62 character. */
const withCharChanged = (key: string, index: number) =>
  key.slice(0, index) + ALPHABET[(ALPHABET.indexOf(key[index]) + 1) % ALPHABET.length] + key.slice(index + 1);

describe("the key format constants", () => {
  it("add up: 8 + 32 + 6 = 46", () => {
    expect(API_KEY_RANDOM_LENGTH).toBe(32);
    expect(API_KEY_CHECKSUM_LENGTH).toBe(6);
    expect(API_KEY_BODY_LENGTH).toBe(38);
    expect(KEY).toHaveLength(API_KEY_PREFIX.length + API_KEY_BODY_LENGTH);
    expect(KEY).toHaveLength(46);
  });
});

describe("crc32", () => {
  it("matches the standard check value: CRC-32 of 123456789 is 0xCBF43926", () => {
    expect(crc32("123456789")).toBe(0xcbf43926);
    expect(crc32("123456789")).toBe(3421780262);
  });

  it("gives 0 for empty text and always an unsigned 32 bit number", () => {
    expect(crc32("")).toBe(0);
    for (const text of ["a", "zzzzzzzz", "\u00ff".repeat(5), "A1".repeat(16)]) {
      const value = crc32(text);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(2 ** 32);
    }
  });
});

describe("computeKeyChecksum", () => {
  it("is the CRC-32 in base62: 123456789 gives 3421780262, which is 3jZRME", () => {
    // Worked out here with BigInt, apart from the code under test.
    let rest = BigInt(3421780262);
    let expected = "";
    while (rest > BigInt(0)) {
      expected = ALPHABET[Number(rest % BigInt(62))] + expected;
      rest /= BigInt(62);
    }
    expect(expected).toBe("3jZRME");
    expect(computeKeyChecksum("123456789")).toBe(expected.padStart(6, "0"));
  });

  it("pads with zeros on the left: a CRC of 0 gives 000000", () => {
    expect(computeKeyChecksum("")).toBe("000000");
  });

  it("is always exactly 6 characters from 0-9A-Za-z", () => {
    for (let i = 0; i < 500; i++) {
      expect(computeKeyChecksum(generateApiKey().key.slice(RANDOM_START, CHECKSUM_START))).toMatch(/^[0-9A-Za-z]{6}$/);
    }
    for (const text of ["", "a", "123456789", "A".repeat(32), "z".repeat(32), "0".repeat(32)]) {
      expect(computeKeyChecksum(text)).toMatch(/^[0-9A-Za-z]{6}$/);
    }
  });

  it("is the same every time and differs for different input", () => {
    expect(computeKeyChecksum("A1".repeat(16))).toBe(computeKeyChecksum("A1".repeat(16)));
    expect(computeKeyChecksum("A1".repeat(16))).not.toBe(computeKeyChecksum("A2".repeat(16)));
  });
});

describe("generateApiKey", () => {
  it("produces ac_live_, 32 base62 characters and a 6 character checksum: 46 in all", () => {
    const { key } = generateApiKey();
    expect(key).toHaveLength(46);
    expect(key).toMatch(/^ac_live_[0-9A-Za-z]{38}$/);
    expect(key.slice(CHECKSUM_START)).toBe(computeKeyChecksum(key.slice(RANDOM_START, CHECKSUM_START)));
    expect(isWellFormedKey(key)).toBe(true);
  });

  it("makes 200 keys and every one is well formed", () => {
    for (let i = 0; i < 200; i++) expect(isWellFormedKey(generateApiKey().key)).toBe(true);
  });

  it("never repeats", () => {
    const keys = new Set(Array.from({ length: 1000 }, () => generateApiKey().key));
    expect(keys.size).toBe(1000);
  });

  it("uses the first 12 characters as the prefix", () => {
    const { key, prefix } = generateApiKey();
    expect(prefix).toBe(key.slice(0, 12));
    expect(prefix.startsWith("ac_live_")).toBe(true);
  });

  it("returns the hash of the key, as 64 lowercase hex characters", () => {
    const { key, hash } = generateApiKey();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashApiKey(key));
  });

  it("does not put any of the key in the hash", () => {
    const { key, hash } = generateApiKey();
    expect(hash).not.toContain(key.slice(8, 20));
  });

  it("uses all 62 characters about equally often (no modulo bias)", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      for (const char of generateApiKey().key.slice(RANDOM_START, CHECKSUM_START)) {
        counts.set(char, (counts.get(char) ?? 0) + 1);
      }
    }
    expect(counts.size).toBe(62);
    // 64000 characters over 62 symbols: about 1032 each, standard deviation about 32. Only the random part is counted,
    // because the checksum is not random in the same way.
    for (const [char, count] of counts) {
      expect(count, `character ${char}`).toBeGreaterThan(800);
      expect(count, `character ${char}`).toBeLessThan(1300);
    }
  });
});

describe("hashApiKey", () => {
  it("is SHA-256 of the exact key, as lowercase hex", () => {
    expect(hashApiKey("ac_live_abcdefghijklmnopqrstuvwxyz012345")).toBe(
      "1fb370b02806e4de56b6cb3f2e961dc7dd13d5945c9cb9f0f2741096fdb0c909",
    );
  });

  it("is deterministic and sensitive to every character", () => {
    expect(hashApiKey(KEY)).toBe(hashApiKey(KEY));
    expect(hashApiKey(KEY)).not.toBe(hashApiKey(`${KEY} `));
    expect(hashApiKey(KEY)).not.toBe(hashApiKey(KEY.slice(0, -1) + "2"));
  });
});

describe("isWellFormedKey", () => {
  it("accepts a key with a 38 character base62 body and the right checksum", () => {
    expect(isWellFormedKey(KEY)).toBe(true);
    expect(isWellFormedKey(makeValidKey("Zz9"))).toBe(true);
    expect(isWellFormedKey(generateApiKey().key)).toBe(true);
  });

  it("rejects a change to any one character of the random part or the checksum", () => {
    for (const key of [KEY, makeValidKey("Zz9"), makeValidKey("q"), generateApiKey().key]) {
      for (let index = RANDOM_START; index < key.length; index++) {
        expect(isWellFormedKey(withCharChanged(key, index)), `${key} position ${index}`).toBe(false);
      }
    }
  });

  it("rejects a checksum with only the case of one letter changed", () => {
    let key = generateApiKey().key;
    while (!/[A-Za-z]/.test(key.slice(CHECKSUM_START))) key = generateApiKey().key;
    const at = CHECKSUM_START + [...key.slice(CHECKSUM_START)].findIndex((char) => /[A-Za-z]/.test(char));
    const swapped = key[at] === key[at].toUpperCase() ? key[at].toLowerCase() : key[at].toUpperCase();
    expect(isWellFormedKey(key.slice(0, at) + swapped + key.slice(at + 1))).toBe(false);
  });

  it("rejects a checksum taken from another key", () => {
    const other = makeValidKey("B2");
    expect(isWellFormedKey(KEY.slice(0, CHECKSUM_START) + other.slice(CHECKSUM_START))).toBe(false);
  });

  it("rejects the old 40 character format, which has no checksum", () => {
    expect(isWellFormedKey(`ac_live_${"A1".repeat(16)}`)).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["a 37 character body", KEY.slice(0, -1)],
    ["a 39 character body", `${KEY}a`],
    ["a 31 character random part and no checksum", `ac_live_${"a".repeat(31)}`],
    ["a symbol in the checksum", `${KEY.slice(0, -1)}-`],
    ["an underscore in the random part", `ac_live_${"a".repeat(5)}_${KEY.slice(RANDOM_START + 6)}`],
    ["a test key prefix", KEY.replace("ac_live_", "ac_test_")],
    ["an upper case prefix", KEY.replace("ac_live_", "AC_LIVE_")],
    ["no prefix", KEY.slice(RANDOM_START)],
    ["leading whitespace", ` ${KEY}`],
    ["trailing whitespace", `${KEY} `],
    ["a newline", `${KEY}\n`],
    ["a non-ASCII digit look-alike", `${KEY.slice(0, -1)}\u0661`],
  ])("rejects %s", (_label, value) => {
    expect(isWellFormedKey(value)).toBe(false);
  });
});

describe("extractBearerKey", () => {
  it.each(["Bearer", "bearer", "BEARER"])("returns the key for the scheme %s", (scheme) => {
    expect(extractBearerKey(`${scheme} ${KEY}`)).toBe(KEY);
  });

  it("returns a generated key", () => {
    const { key } = generateApiKey();
    expect(extractBearerKey(`Bearer ${key}`)).toBe(key);
  });

  it("returns null for a key whose checksum is wrong, so it never reaches the database", () => {
    expect(extractBearerKey(`Bearer ${withCharChanged(KEY, KEY.length - 1)}`)).toBeNull();
    expect(extractBearerKey(`Bearer ${withCharChanged(KEY, RANDOM_START)}`)).toBeNull();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["only the scheme", "Bearer"],
    ["the scheme and a space", "Bearer "],
    ["two tokens", `Bearer ${KEY} extra`],
    ["another scheme", `Basic ${KEY}`],
    ["no space", `Bearer${KEY}`],
    ["two spaces", `Bearer  ${KEY}`],
    ["a tab", `Bearer\t${KEY}`],
    ["leading whitespace", ` Bearer ${KEY}`],
    ["trailing whitespace", `Bearer ${KEY} `],
    ["a malformed key", "Bearer ac_live_short"],
    ["a test key", `Bearer ${KEY.replace("ac_live_", "ac_test_")}`],
    ["the old 40 character format", `Bearer ac_live_${"A1".repeat(16)}`],
    ["the bare key with no scheme", KEY],
  ])("returns null for %s", (_label, header) => {
    expect(extractBearerKey(header)).toBeNull();
  });
});
