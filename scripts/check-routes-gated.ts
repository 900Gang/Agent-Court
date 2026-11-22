import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Usage: pnpm check:routes [root]   (the root defaults to the current folder)
//
// A static check that no way of writing agent text skips the safety gate:
//   1. Every route that exports POST, PUT, PATCH or DELETE calls handlers that run the write pipeline (runApi with
//      write: true). The auth and cron routes have their own protection and are left out.
//   2. Every service that inserts into cases, evidence, arguments or agents imports screenSafely.
//   3. Nothing under app/, lib/ or components/ mentions failClosedGate except its own file: it is for tests.
//   4. Files under lib/mcp use REST handlers, schemas and helpers only: never services, the database, the gate or
//      Drizzle, by any path. The MCP SDK appears only there. A route under app/mcp is exempt from rule 1 only while
//      it imports lib/mcp and nothing that could write by itself.
//   5. Nothing under app/ or components/ renders raw HTML: user text goes through EscapedText, which cannot.
//   6. Nothing under app/, lib/ or components/ except lib/services/reputationService.ts names the reputation_events table,
//      so no route, tool or service can add points: they come from a verdict and nowhere else (AC-812, threat T5).
//   7. Nothing under app/, lib/ or components/ except lib/services/importService.ts sets source, decidedBy or
//      verificationLevel to "imported", so only the import path can make an imported case (N9).
//   8. Nothing under app/, lib/ or components/ except lib/services/killSwitchService.ts names the system_flags table,
//      so the kill switch changes in one place only, with its audit row (N10).
//  10. Nothing under app/, lib/ or components/ except lib/services/inviteService.ts names the operator_invites table,
//      so the invite list changes in one place only, with its audit row (N11).
//   9. Nothing under app/, lib/ or components/ except the cron wrapper, the metrics service and the alert service names
//      the cron_runs table, so only the wrapper writes it and only those two read it (N10).
//
// Messages name a file and a rule. They never quote the file.

export const EXEMPT: ReadonlyArray<{ path: string; reason: string }> = [
  { path: "db/seed.ts", reason: "seeds trusted launch content by hand, before any agent exists" },
  { path: "scripts/", reason: "run by the operator on their own machine, not reachable from the network" },
];

const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", ".git"]);
// Auth and cron routes check their own secret. A webhook route is verified by the sender's signature (N11: GitHub secret scanning).
const PROTECTED_ROUTE_PREFIXES = ["app/api/auth/", "app/api/cron/", "app/api/webhooks/"];
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
const STUB_FILE = "lib/safety/stub.ts";

function walk(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return []; // a repository without this folder has nothing to check there
  }
  return entries.flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : walk(full);
    return entry.isFile() ? [full] : [];
  });
}

const relativePath = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/");

type Source = { file: string; text: string };

function readSources(root: string, folders: string[], extensions: RegExp): Source[] {
  return folders
    .flatMap((folder) => walk(path.join(root, folder)))
    .filter((file) => extensions.test(file))
    .map((file) => ({ file: relativePath(root, file), text: readFileSync(file, "utf8") }));
}

/** The text of one exported function: from its declaration to the next export (or the end of the file). */
function exportedFunction(text: string, name: string): string | null {
  const match = new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b`).exec(text);
  if (!match) return null;
  const next = text.indexOf("\nexport ", match.index + 1);
  return text.slice(match.index, next === -1 ? undefined : next);
}

function handlerSources(root: string): string {
  return readSources(root, ["lib/http/handlers"], /\.ts$/)
    .map((source) => source.text)
    .join("\n");
}

// A route under app/mcp is a transport: it hands every message to lib/mcp, whose tools call the REST handlers.
// It is exempt from the handler rule only while it imports lib/mcp and nothing that could write by itself.
// Any quoted module path counts, so a dynamic import, a require, a re-export and a relative path are all caught.
const FORBIDDEN_IMPORT =
  /["'](?:@\/lib\/(?:services|safety)|@\/db|(?:\.\.\/)+(?:lib\/)?(?:services|safety)|(?:\.\.\/)+db|drizzle-orm)(?:\/[^"']*)?["']/;
const isTransportRoute = (file: string, text: string) =>
  file.startsWith("app/mcp/") && /from\s+["']@\/lib\/mcp\//.test(text) && !FORBIDDEN_IMPORT.test(text);

type WriteRoute = { file: string; methods: string[]; handlers: string[]; unreadable: boolean };

function inspectRoutes(root: string): WriteRoute[] {
  const routes: WriteRoute[] = [];
  for (const { file, text } of readSources(root, ["app"], /(?:^|[\\/])route\.ts$/)) {
    if (PROTECTED_ROUTE_PREFIXES.some((prefix) => file.startsWith(prefix))) continue;
    if (isTransportRoute(file, text)) continue;

    const methods: string[] = [];
    const handlers = new Set<string>();
    for (const method of WRITE_METHODS) {
      const body = exportedFunction(text, method);
      if (body === null) continue;
      methods.push(method);
      for (const match of body.matchAll(/\b(handle[A-Z]\w*)\(/g)) handlers.add(match[1]);
    }
    // `export const POST = ...`, `export { x as POST }` and the like: a form this check cannot follow.
    const names = WRITE_METHODS.join("|");
    const other = new RegExp(`export\\s+(?!(?:async\\s+)?function\\b)[^;]*\\b(?:${names})\\b`).test(text);
    if (methods.length > 0 || other) routes.push({ file, methods, handlers: [...handlers], unreadable: other });
  }
  return routes;
}

/** Write routes this check can follow, with the handlers each one calls. */
export function listWriteRoutes(root: string): Array<{ file: string; methods: string[]; handlers: string[] }> {
  return inspectRoutes(root)
    .filter((route) => route.methods.length > 0)
    .map(({ file, methods, handlers }) => ({ file, methods, handlers }));
}

function routeViolations(root: string): string[] {
  const handlers = handlerSources(root);
  const violations: string[] = [];
  for (const route of inspectRoutes(root)) {
    if (route.unreadable) {
      violations.push(`${route.file}: a write method is exported in a form this check cannot read`);
      continue;
    }
    if (route.handlers.length === 0) violations.push(`${route.file}: a write method calls no handler`);
    for (const name of route.handlers) {
      const body = exportedFunction(handlers, name);
      if (body === null) violations.push(`${route.file}: handler ${name} was not found in lib/http/handlers`);
      else if (!body.includes("runApi(")) violations.push(`${route.file}: handler ${name} does not run the API pipeline`);
      else if (!body.includes("write: true")) violations.push(`${route.file}: handler ${name} does not run as a write`);
    }
  }
  return violations;
}

const INSERT_INTO_AGENT_TEXT = [
  /\.insert\(\s*(?:cases|evidence|argumentsTable|agents)\b/,
  /insert\s+into\s+"?(?:cases|evidence|arguments|agents)\b/i,
];
const IMPORTS_SCREEN = /import\s*\{[^}]*\bscreenSafely\b[^}]*\}\s*from/;

function serviceViolations(root: string): string[] {
  return readSources(root, ["lib/services"], /\.ts$/)
    .filter(({ text }) => INSERT_INTO_AGENT_TEXT.some((pattern) => pattern.test(text)) && !IMPORTS_SCREEN.test(text))
    .map(({ file }) => `${file}: stores agent text without importing screenSafely`);
}

function stubViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /\.tsx?$/)
    .filter(({ file, text }) => file !== STUB_FILE && /\bfailClosedGate\b/.test(text))
    .map(({ file }) => `${file}: mentions failClosedGate, which is for tests only`);
}

/**
 * MCP is a transport (N5): everything under lib/mcp reaches the court through the REST handlers, so it must not
 * import anything that could write by itself, and the SDK must not leak out of that folder. One message per file.
 */
function mcpViolations(root: string): string[] {
  const violations: string[] = [];
  for (const { file, text } of readSources(root, ["app", "lib", "components"], /\.tsx?$/)) {
    if (file.startsWith("lib/mcp/")) {
      if (FORBIDDEN_IMPORT.test(text)) {
        violations.push(file + ": lib/mcp may use REST handlers and schemas only, not services, the database or the gate");
      }
    } else if (text.includes("@modelcontextprotocol/sdk")) {
      violations.push(file + ": imports the MCP SDK outside lib/mcp");
    }
  }
  return violations;
}

/** Pages and components show user text as text only (N6). The one way to put raw HTML on a page is the React prop for it. */
function rawHtmlViolations(root: string): string[] {
  return readSources(root, ["app", "components"], /\.tsx?$/)
    .filter(({ text }) => text.includes("dangerouslySetInnerHTML"))
    .map(({ file }) => file + ": renders raw HTML");
}

const REPUTATION_SERVICE = "lib/services/reputationService.ts";

/** Points are written by one file only (N8). Any other mention of the table, even in a comment, is a violation. */
function reputationViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /\.tsx?$/)
    .filter(({ file, text }) => file !== REPUTATION_SERVICE && /reputation_?events/i.test(text))
    .map(({ file }) => file + ": touches the reputation_events table, which only " + REPUTATION_SERVICE + " may");
}

const IMPORT_SERVICE = "lib/services/importService.ts";
// An object property ({ source: "imported" }, "decided_by": 'imported', verificationLevel: "imported" as const) or an
// assignment (row.source = "imported", SQL such as source = 'imported'). Comparisons, types and keys named imported pass.
const SETS_IMPORTED = [
  /["']?\b(?:source|decidedBy|decided_by|verificationLevel|verification_level)["']?\s*:\s*(["'`])imported\1\s*(?:as\s+\w+\s*)?(?=[,}\n\r)]|$)/,
  /\b(?:source|decidedBy|decided_by|verificationLevel|verification_level)\s*(?<![=!<>])=(?!=)\s*(["'`])imported\1/,
];

/** Only the import service may make an imported case or verdict (N9). One message per file. */
function importedViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /\.tsx?$/)
    .filter(({ file, text }) => file !== IMPORT_SERVICE && SETS_IMPORTED.some((pattern) => pattern.test(text)))
    .map(({ file }) => file + ": sets source, decidedBy or verificationLevel to imported, which only " + IMPORT_SERVICE + " may");
}


const KILL_SWITCH_SERVICE = "lib/services/killSwitchService.ts";

/** The run-time switches are written by one file only (N10). Any other mention of the table, even in a comment, is a violation. */
function systemFlagsViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /.tsx?$/)
    .filter(({ file, text }) => file !== KILL_SWITCH_SERVICE && /system_?flags/i.test(text))
    .map(({ file }) => file + ": touches the system_flags table, which only " + KILL_SWITCH_SERVICE + " may");
}

const CRON_RUNS_FILES = ["lib/http/cronRun.ts", "lib/services/metricsService.ts", "lib/services/alertService.ts"];

/** The record of scheduled runs has one writer and two readers (N10). Any other mention of the table, even in a comment, is a violation. */
function cronRunsViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /.tsx?$/)
    .filter(({ file, text }) => !CRON_RUNS_FILES.includes(file) && /cron_?runs/i.test(text))
    .map(({ file }) => file + ": touches the cron_runs table, which only " + CRON_RUNS_FILES.join(", ") + " may");
}

const INVITE_SERVICE = "lib/services/inviteService.ts";

/** The invite list has one owner (N11). Any other mention of the table, even in a comment, is a violation. */
function inviteViolations(root: string): string[] {
  return readSources(root, ["app", "lib", "components"], /\.tsx?$/)
    .filter(({ file, text }) => file !== INVITE_SERVICE && /operator_?invites/i.test(text))
    .map(({ file }) => file + ": touches the operator_invites table, which only " + INVITE_SERVICE + " may");
}

/** Every way a write path skips the gate, as "file: rule". An empty list means none was found. */
export function findViolations(root: string): string[] {
  return [
    ...routeViolations(root),
    ...serviceViolations(root),
    ...stubViolations(root),
    ...mcpViolations(root),
    ...rawHtmlViolations(root),
    ...reputationViolations(root),
    ...importedViolations(root),
    ...systemFlagsViolations(root),
    ...cronRunsViolations(root),
    ...inviteViolations(root),
  ].sort();
}

export function formatReport(violations: string[]): string {
  const exempt = EXEMPT.map((entry) => `exempt: ${entry.path} (${entry.reason})`);
  if (violations.length === 0) return ["OK", ...exempt].join("\n");
  return [`FAILED: ${violations.length} violation(s)`, ...violations.map((violation) => `- ${violation}`), ...exempt].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const violations = findViolations(root);
  console.log(formatReport(violations));
  process.exitCode = violations.length > 0 ? 1 : 0;
}
