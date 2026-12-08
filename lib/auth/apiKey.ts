import { createHash, randomBytes } from "node:crypto";
import { API_KEY_BODY_LENGTH, API_KEY_CHECKSUM_LENGTH, API_KEY_PREFIX, API_KEY_RANDOM_LENGTH } from "@/lib/config/constants";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
// 248 = 4 * 62, the largest multiple of 62 that fits in a byte. Bytes at or above it are
// skipped, so every character is exactly equally likely (no modulo bias).
const BYTE_LIMIT = 248;
const PREFIX_LENGTH = 12;

const KEY_PATTERN = new RegExp(`^${API_KEY_PREFIX}[0-9A-Za-z]{${API_KEY_BODY_LENGTH}}$`);
const BEARER_PATTERN = /^Bearer (\S+)$/i;

// CRC-32 (IEEE 802.3, the one zlib and PNG use), table based. Built once when the module loads.
const CRC_TABLE: readonly number[] = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 of the ASCII bytes of `text`, as an unsigned 32 bit number. The CRC-32 of "123456789" is 0xCBF43926. */
export function crc32(text: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) crc = CRC_TABLE[(crc ^ text.charCodeAt(i)) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The checksum that ends a key: the CRC-32 of the random part, written in base62 and padded with "0" on the left to
 * exactly 6 characters (62^6 is more than 2^32, so it always fits). It is not a secret and adds no strength. It only lets
 * a mistyped or invented key be refused before it reaches the database.
 */
export function computeKeyChecksum(random: string): string {
  let value = crc32(random);
  let out = "";
  do {
    out = ALPHABET[value % ALPHABET.length] + out;
    value = Math.floor(value / ALPHABET.length);
  } while (value > 0);
  return out.padStart(API_KEY_CHECKSUM_LENGTH, "0");
}

function randomBody(length: number): string {
  let body = "";
  while (body.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (body.length === length) break;
      if (byte < BYTE_LIMIT) body += ALPHABET[byte % ALPHABET.length];
    }
  }
  return body;
}

/** SHA-256 of the exact key, lowercase hex. This is the only form of a key we store. */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A new key, its display prefix (first 12 characters) and the hash to store. */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const random = randomBody(API_KEY_RANDOM_LENGTH);
  const key = `${API_KEY_PREFIX}${random}${computeKeyChecksum(random)}`;
  return { key, prefix: key.slice(0, PREFIX_LENGTH), hash: hashApiKey(key) };
}

/** True for the exact key format: the prefix, 32 base62 characters, and the right checksum for those 32. Case matters. */
export function isWellFormedKey(value: string): boolean {
  if (!KEY_PATTERN.test(value)) return false;
  const random = value.slice(API_KEY_PREFIX.length, API_KEY_PREFIX.length + API_KEY_RANDOM_LENGTH);
  return value.endsWith(computeKeyChecksum(random));
}

/**
 * Reads a key from an `Authorization` header. Accepts only `Bearer <key>` with a single
 * space and a well-formed key. Anything else, including a key with a wrong checksum,
 * returns null so odd input never reaches the database.
 */
export function extractBearerKey(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = BEARER_PATTERN.exec(header);
  if (!match) return null;
  return isWellFormedKey(match[1]) ? match[1] : null;
}
