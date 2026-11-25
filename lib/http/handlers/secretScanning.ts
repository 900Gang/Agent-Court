import { getDb } from "@/db/client";
import type { Database } from "@/db/types";
import { SECRET_SCANNING } from "@/lib/config/constants";
import { getServerEnv } from "@/lib/config/env";
import { logger } from "@/lib/config/logger";
import { getEmailProvider } from "@/lib/email/server";
import type { EmailProvider } from "@/lib/email/provider";
import { createKeyStore, parseReport, verifySignature, type KeyStore } from "@/lib/github/secretScanning";
import { handleLeakedTokens } from "@/lib/services/leakedKeyService";

// POST /api/webhooks/github-secret-scanning (N11, AC-1109). GitHub posts a JSON array of { token, type, url, source }
// whenever it finds something that matches our key format in public. Nothing is done before the signature is verified,
// every refusal is a fixed answer with no side effect, and the 401 does no database work.

export type SecretScanningDeps = {
  db: Database;
  keys: KeyStore;
  mailer: EmailProvider | null;
  baseUrl: string | null;
  now?: Date;
};

let keyStore: KeyStore | undefined;

/** The real wiring for the route file. */
export function getSecretScanningDeps(): SecretScanningDeps {
  keyStore ??= createKeyStore();
  return { db: getDb(), keys: keyStore, mailer: getEmailProvider(), baseUrl: getServerEnv().betterAuthUrl };
}

const answer = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

const UNAUTHORIZED = () => answer(401, { error: "unauthorized" });
const BAD_REQUEST = () => answer(400, { error: "bad_request" });
const TOO_LARGE = () => answer(413, { error: "too_large" });

/** The body as raw bytes, or null when it is larger than the limit. Stops reading as soon as the limit is passed. */
async function readLimited(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SECRET_SCANNING.maxBodyBytes) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > SECRET_SCANNING.maxBodyBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function handleSecretScanning(request: Request, deps: SecretScanningDeps): Promise<Response> {
  if (request.method !== "POST") return answer(405, { error: "method_not_allowed" }, { allow: "POST" });

  const identifier = request.headers.get("github-public-key-identifier");
  const signature = request.headers.get("github-public-key-signature");
  if (!identifier || !signature) return UNAUTHORIZED();

  const raw = await readLimited(request);
  if (raw === null) return TOO_LARGE();

  // The signature is checked over the raw bytes, as GitHub signed them, before the body is decoded, parsed or any token is
  // looked at. Decoding first would change the bytes (a byte order mark is dropped, invalid UTF-8 is replaced).
  const publicKeyPem = await deps.keys.getKey(identifier);
  if (publicKeyPem === null || !verifySignature({ body: raw, signature, publicKeyPem })) return UNAUTHORIZED();

  // Only now is the body read as text, and strictly: bytes that are not UTF-8 are a fixed 400. With ignoreBOM the byte
  // order mark stays in the text, so JSON.parse refuses it and a body that starts with one is also a 400. GitHub sends none.
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return BAD_REQUEST();
  }
  const report = parseReport(text);
  if (report === null) return BAD_REQUEST();

  const summary = await handleLeakedTokens(deps.db, report.items, { mailer: deps.mailer, baseUrl: deps.baseUrl, ...(deps.now ? { now: deps.now } : {}) });
  logger.info("secret scanning report", summary);
  return answer(200, summary);
}
