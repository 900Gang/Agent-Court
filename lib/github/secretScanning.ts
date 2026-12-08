import { createVerify } from "node:crypto";
import { isWellFormedKey } from "@/lib/auth/apiKey";
import { SECRET_SCANNING } from "@/lib/config/constants";

// The pure parts of GitHub's secret-scanning alert endpoint (N11, AC-1109): the public keys that sign GitHub's reports, the
// check of a signature, and the reading of a report. Nothing here reads a database or writes a log line.

// ---------------------------------------------------------------- signature

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const IDENTIFIER = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_SIGNATURE_LENGTH = 256;
const PEM = /^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/;

/**
 * True when `signature` (base64) is a valid ECDSA P-256 SHA-256 signature of the raw `body` under the PEM public key. A
 * request body should be passed as bytes: GitHub signs the bytes it sends, and decoding them to text first would change them
 * (a byte order mark is dropped, invalid UTF-8 is replaced).
 * Anything that is not a plain base64 string of a sensible length is refused before the key is touched. Never throws.
 */
export function verifySignature(input: { body: string | Uint8Array; signature: string; publicKeyPem: string }): boolean {
  const { body, signature, publicKeyPem } = input;
  if ((typeof body !== "string" && !(body instanceof Uint8Array)) || typeof signature !== "string" || typeof publicKeyPem !== "string") return false;
  if (signature.length === 0 || signature.length > MAX_SIGNATURE_LENGTH || !BASE64.test(signature)) return false;
  if (!PEM.test(publicKeyPem)) return false;
  try {
    const verifier = createVerify("SHA256");
    verifier.update(body);
    verifier.end();
    return verifier.verify(publicKeyPem, signature, "base64");
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the public keys

export interface KeyStore {
  /** The PEM public key for an identifier, or null when it is unknown or the keys cannot be had. Never throws. */
  getKey(identifier: string): Promise<string | null>;
}

type KeyMap = Map<string, string>;

function parseKeys(body: unknown): KeyMap | null {
  if (typeof body !== "object" || body === null) return null;
  const list = (body as { public_keys?: unknown }).public_keys;
  if (!Array.isArray(list)) return null;
  const keys: KeyMap = new Map();
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { key_identifier: identifier, key } = entry as { key_identifier?: unknown; key?: unknown };
    if (typeof identifier === "string" && IDENTIFIER.test(identifier) && typeof key === "string" && PEM.test(key)) keys.set(identifier, key);
  }
  return keys.size > 0 ? keys : null;
}

/**
 * Keeps GitHub's signing keys. They are fetched on first use and kept for `keyCacheMs`. An identifier that is not in the
 * kept list makes one fresh fetch, but never within `keyRefetchMinMs` of the last one, so a caller cannot make the server
 * fetch on every request. Calls that arrive during a fetch share it. A failed fetch keeps what was known.
 */
export function createKeyStore(
  options: { fetchImpl?: typeof fetch; now?: () => number; cacheMs?: number; refetchMinMs?: number; timeoutMs?: number } = {},
): KeyStore {
  const call = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? SECRET_SCANNING.keyCacheMs;
  const refetchMinMs = options.refetchMinMs ?? SECRET_SCANNING.keyRefetchMinMs;
  const timeoutMs = options.timeoutMs ?? SECRET_SCANNING.keyFetchTimeoutMs;

  let keys: KeyMap = new Map();
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | null = null;

  async function refresh(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await call(SECRET_SCANNING.keysUrl, { headers: { accept: "application/vnd.github+json", "user-agent": "Agent-Court" }, signal: controller.signal });
      if (!response.ok) return;
      const parsed = parseKeys(await response.json());
      if (parsed) keys = parsed;
    } catch {
      // Keep what was known. Nothing from the failure is kept.
    } finally {
      clearTimeout(timer);
      fetchedAt = now();
    }
  }

  function ensureFresh(): Promise<void> {
    inflight ??= refresh().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    async getKey(identifier) {
      if (typeof identifier !== "string" || !IDENTIFIER.test(identifier)) return null;
      const stale = now() - fetchedAt >= cacheMs;
      if (stale) await ensureFresh();
      const known = keys.get(identifier);
      if (known) return known;
      // Unknown identifier: one fresh fetch, but never more often than the minimum gap.
      if (!stale && now() - fetchedAt >= refetchMinMs) {
        await ensureFresh();
        return keys.get(identifier) ?? null;
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------- the report

export type ReportItem = { token: string; source: string | null };

const SOURCE_WORD = /^[a-z][a-z_-]{0,31}$/;

/**
 * True for a token in our key format and nothing else: the prefix, 32 letters or digits, then the right 6 character
 * checksum for those 32. A token with the wrong checksum can never be one of our keys, so it is refused here, before any
 * database lookup.
 */
export const isOurToken = (value: unknown): value is string => typeof value === "string" && value.length <= SECRET_SCANNING.maxTokenLength && isWellFormedKey(value);

/**
 * Reads the raw body of a report: a JSON array of at most `maxItems` objects, each with a string `token`. Returns the
 * items, or null when the body is not that. The reported `url` is never read, and `source` is kept only if it is a short
 * lower-case word.
 */
export function parseReport(rawBody: string): { items: ReportItem[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > SECRET_SCANNING.maxItems) return null;
  const items: ReportItem[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const { token, source } = entry as { token?: unknown; source?: unknown };
    if (typeof token !== "string" || token.length === 0 || token.length > SECRET_SCANNING.maxTokenLength) return null;
    items.push({ token, source: typeof source === "string" && SOURCE_WORD.test(source) ? source : null });
  }
  return { items };
}
