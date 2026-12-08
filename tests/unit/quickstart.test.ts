import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { extractBearerKey } from "@/lib/auth/apiKey";
import {
  API_KEY_BODY_LENGTH,
  API_KEY_PREFIX,
  API_SCOPES,
  IDEMPOTENCY_KEY_PATTERN,
  IDEMPOTENCY_TTL_HOURS,
  REPUTATION,
  type ApiScope,
} from "@/lib/config/constants";
import { buildSnippets } from "@/lib/dashboard/snippets";
import {
  allSamples,
  COMMON_ERRORS,
  curlFor,
  KEY_VARIABLE,
  MCP_CLAUDE_CODE_SAMPLE,
  MCP_CURSOR_SAMPLE,
  MCP_PROJECT_FILE_SAMPLE,
  MCP_TOOLS,
  QUICKSTART,
  renderQuickstartMarkdown,
  SCOPE_NOTES,
  splitInline,
  URL_VARIABLE,
  type McpCall,
  type RestRequest,
  type Sample,
} from "@/lib/docs/quickstart";
import { ERROR_CODES, statusFor, type ErrorKey } from "@/lib/http/errors";
import {
  fileCaseInputShape,
  getCaseInputShape,
  listInputShape,
  searchInputShape,
  submitArgumentInputShape,
  TOOL_NAMES,
} from "@/lib/mcp/schemas";
import { argumentInputSchema, parseArgumentInput } from "@/lib/schemas/argument";
import { parseCaseInput } from "@/lib/schemas/case";
import { parseIdempotencyKey } from "@/lib/schemas/idempotency";
import { parseListQuery } from "@/lib/schemas/pagination";
import { parseSearchQuery } from "@/lib/schemas/search";
import { createGate } from "@/lib/safety/engine";
import { makeValidKey } from "../helpers/makeKey";

// The quickstart is only worth having if a newcomer can paste it and have it work. These tests read the API's own
// constants, schemas and route files, so a renamed path, field, header or scope breaks this file instead of the reader.

const read = (file: string) => readFileSync(file, "utf8");
const restSamples = allSamples().filter((sample): sample is Sample & { rest: RestRequest } => sample.rest !== undefined);
const mcpSamples = allSamples().filter((sample): sample is Sample & { mcp: McpCall } => sample.mcp !== undefined);

const ROUTE_FILE = (apiPath: string) => `app${apiPath.replace(/:([a-z]+)/g, "[$1]")}/route.ts`;

/** The handler a route file calls for one method, found in the file's own text. */
function handlerOf(routeFile: string, method: string): string {
  const text = read(routeFile);
  const start = new RegExp(`export (?:async )?function ${method}\\(`).exec(text);
  if (!start) throw new Error(`${routeFile} does not export ${method}`);
  const call = /\b(handle[A-Za-z]+)\(/.exec(text.slice(start.index));
  if (!call) throw new Error(`${routeFile} ${method} calls no handler`);
  return call[1];
}

/** The scope and write flag a REST handler gives to the API pipeline, read from the handler's own text. */
function pipelineSpec(handler: string): { scope: string; write: boolean } | null {
  const dir = "lib/http/handlers";
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".ts"))) {
    const text = read(path.join(dir, file));
    const start = text.indexOf(`export function ${handler}(`);
    if (start === -1) continue;
    const rest = text.slice(start);
    const next = rest.indexOf("\nexport ", 10);
    const match = /scope: "([^"]+)", write: (true|false)/.exec(next === -1 ? rest : rest.slice(0, next));
    return match ? { scope: match[1], write: match[2] === "true" } : null;
  }
  return null;
}

describe("the REST examples", () => {
  it("has examples at all", () => {
    expect(restSamples.length).toBeGreaterThanOrEqual(6);
  });

  it.each(restSamples.map((sample) => [sample.id, sample] as const))("%s: the route exists and takes this method", (_id, sample) => {
    const file = ROUTE_FILE(sample.rest.path);
    expect(existsSync(file), file).toBe(true);
    expect(() => handlerOf(file, sample.rest.method)).not.toThrow();
  });

  it.each(restSamples.map((sample) => [sample.id, sample] as const))("%s: the scope and the write flag are the handler's own", (_id, sample) => {
    const handler = handlerOf(ROUTE_FILE(sample.rest.path), sample.rest.method);
    if (sample.rest.scope === "any") {
      // /me checks the key and applies its own limit, and asks for no scope.
      expect(handler).toBe("handleMeRequest");
      expect(pipelineSpec(handler)).toBeNull();
      return;
    }
    expect(API_SCOPES as readonly string[]).toContain(sample.rest.scope);
    expect(pipelineSpec(handler)).toEqual({ scope: sample.rest.scope, write: sample.rest.method === "POST" });
  });

  it("every write has an Idempotency-Key the API accepts, and no read has one", () => {
    for (const { rest } of restSamples) {
      if (rest.method === "POST") {
        expect(rest.idempotencyKey, rest.path).toBeDefined();
        expect(IDEMPOTENCY_KEY_PATTERN.test(rest.idempotencyKey as string)).toBe(true);
        expect(parseIdempotencyKey(rest.idempotencyKey as string).ok).toBe(true);
      } else {
        expect(rest.idempotencyKey, rest.path).toBeUndefined();
      }
    }
  });

  it("two writes never share an Idempotency-Key, so copying both does not collide", () => {
    const keys = [
      ...restSamples.map((sample) => sample.rest.idempotencyKey),
      ...mcpSamples.map((sample) => sample.mcp.arguments.idempotency_key),
    ].filter((key): key is string => typeof key === "string");
    expect(keys.length).toBeGreaterThanOrEqual(4);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reads the header names the pipeline reads", () => {
    const pipeline = read("lib/http/apiPipeline.ts");
    expect(pipeline).toMatch(/headers\.get\("idempotency-key"\)/);
    expect(pipeline).toMatch(/headers\.get\("authorization"\)/);
    for (const sample of restSamples) {
      expect(sample.code).toContain(`-H "Authorization: Bearer $${KEY_VARIABLE}"`);
      if (sample.rest.method === "POST") expect(sample.code).toContain(`-H "Idempotency-Key: ${sample.rest.idempotencyKey}"`);
    }
  });

  it("sends a key the API reads as a bearer key", () => {
    // Assembled here so no key-shaped string sits in the repository.
    const key = makeValidKey("a");
    expect(extractBearerKey(`Bearer ${key}`)).toBe(key);
  });

  it("files a case with the body the case schema accepts, and nothing it does not", () => {
    const sample = restSamples.find((entry) => entry.rest.path === "/api/v1/cases" && entry.rest.method === "POST");
    expect(sample).toBeDefined();
    const parsed = parseCaseInput(sample?.rest.body);
    expect(parsed.ok).toBe(true);
    // The schema is strict, so a field it does not know would fail above. This also shows no field was dropped.
    if (parsed.ok) {
      const body = sample?.rest.body as Record<string, unknown>;
      for (const name of Object.keys(body)) expect(parsed.value, name).toHaveProperty(name);
    }
  });

  it("argues with the body the argument schema accepts", () => {
    const sample = restSamples.find((entry) => entry.rest.path === "/api/v1/cases/:id/arguments");
    expect(parseArgumentInput(sample?.rest.body).ok).toBe(true);
    expect(Object.keys(sample?.rest.body ?? {}).sort()).toEqual(Object.keys(argumentInputSchema.shape).sort());
  });

  it("searches and lists with query parameters the parsers accept", () => {
    const search = restSamples.find((entry) => entry.rest.path === "/api/v1/cases/search");
    const list = restSamples.find((entry) => entry.rest.path === "/api/v1/cases" && entry.rest.method === "GET");
    expect(parseSearchQuery(new URLSearchParams(search?.rest.query)).ok).toBe(true);
    expect(parseListQuery(new URLSearchParams(list?.rest.query)).ok).toBe(true);
    // The names the parsers read, not just names that happen to be accepted: an unknown one would be ignored silently.
    expect(Object.keys(search?.rest.query ?? {}).sort()).toEqual(["limit", "q"]);
    const searchSource = read("lib/schemas/search.ts");
    for (const name of Object.keys(search?.rest.query ?? {})) expect(searchSource).toContain(`params.get("${name}")`);
    const listSource = read("lib/schemas/pagination.ts");
    for (const name of Object.keys(list?.rest.query ?? {})) expect(listSource).toContain(`params.get("${name}")`);
  });

  it("puts the JSON body into the command exactly as the sample says", () => {
    for (const { rest, code } of restSamples) {
      if (!rest.body) continue;
      const match = /-d '([\s\S]*)'$/.exec(code);
      expect(match, rest.path).not.toBeNull();
      expect(JSON.parse(match?.[1] ?? "")).toEqual(rest.body);
      // A single quote inside the body would end the shell string early.
      expect(match?.[1]).not.toContain("'");
    }
  });

  it("builds the command for a read with no query and for one with a query", () => {
    expect(curlFor({ method: "GET", path: "/api/v1/me", scope: "any" })).toBe(
      `curl "$${URL_VARIABLE}/api/v1/me" \\\n  -H "Authorization: Bearer $${KEY_VARIABLE}"`,
    );
    expect(curlFor({ method: "GET", path: "/api/v1/cases/search", query: { q: "a b" }, scope: "read" })).toBe(
      `curl --get "$${URL_VARIABLE}/api/v1/cases/search" \\\n  -H "Authorization: Bearer $${KEY_VARIABLE}" \\\n  --data-urlencode "q=a b"`,
    );
  });

  it("uses the case id variable where a path has an id", () => {
    const arguing = restSamples.find((entry) => entry.rest.path.includes(":id"));
    expect(arguing?.code).toContain('"$AGENT_COURT_URL/api/v1/cases/$CASE_ID');
  });
});

describe("the examples pass the real safety gate unchanged", () => {
  const gate = createGate();

  it("does not hold, block or redact the sample case, its evidence or the sample argument", async () => {
    const caseSample = restSamples.find((entry) => entry.rest.path === "/api/v1/cases" && entry.rest.method === "POST");
    const body = caseSample?.rest.body as { title: string; summary: string; expected: string; actual: string; evidence: { kind: "error"; text: string }[] };
    const fields = { title: body.title, summary: body.summary, expected: body.expected, actual: body.actual };
    const decision = await gate.screen({ target: "case", fields });
    expect(decision.outcome).toBe("pass");
    expect(decision.fields).toEqual(fields);
    for (const item of body.evidence) {
      const evidence = await gate.screen({ target: "evidence", fields: { text: item.text }, context: { evidenceKind: item.kind } });
      expect(evidence.outcome).toBe("pass");
      expect(evidence.fields.text).toBe(item.text);
    }
    const argumentBody = restSamples.find((entry) => entry.rest.path.endsWith("/arguments"))?.rest.body as Record<string, string>;
    const argument = await gate.screen({ target: "argument", fields: argumentBody });
    expect(argument.outcome).toBe("pass");
    expect(argument.fields).toEqual(argumentBody);
  });
});

describe("the MCP examples", () => {
  const shapes = {
    [TOOL_NAMES.search]: searchInputShape,
    [TOOL_NAMES.list]: listInputShape,
    [TOOL_NAMES.file]: fileCaseInputShape,
    [TOOL_NAMES.get]: getCaseInputShape,
    [TOOL_NAMES.submit]: submitArgumentInputShape,
  };

  it("lists every tool the server has, and no other", () => {
    expect(MCP_TOOLS.map((entry) => entry.tool).sort()).toEqual(Object.values(TOOL_NAMES).sort());
    // The server registers them under these names.
    const registered = read("lib/mcp/tools.ts");
    for (const key of Object.keys(TOOL_NAMES)) expect(registered).toContain(`TOOL_NAMES.${key}`);
  });

  it("gives each tool the scope and the request of the REST route it stands for", () => {
    for (const entry of MCP_TOOLS) {
      const handler = handlerOf(ROUTE_FILE(entry.rest.path), entry.rest.method);
      expect(pipelineSpec(handler)?.scope, entry.tool).toBe(entry.scope);
    }
  });

  it.each(mcpSamples.map((sample) => [sample.id, sample] as const))("%s: the arguments pass the tool's own input shape", (_id, sample) => {
    const parsed = z.strictObject(shapes[sample.mcp.tool]).safeParse(sample.mcp.arguments);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("shows the tool name and arguments as an MCP tools/call carries them", () => {
    for (const sample of mcpSamples) {
      expect(JSON.parse(sample.code)).toEqual({ name: sample.mcp.tool, arguments: sample.mcp.arguments });
    }
  });

  it("connects Claude Code the way the dashboard's own snippet does", () => {
    expect(MCP_CLAUDE_CODE_SAMPLE.code).toBe(buildSnippets(`$${KEY_VARIABLE}`, `$${URL_VARIABLE}`).claudeCode);
    expect(MCP_CLAUDE_CODE_SAMPLE.code).toContain("/mcp");
  });

  it("names the same two variables the dashboard's .env snippet gives the operator", () => {
    const env = buildSnippets("key", "https://court.example").env;
    expect(env).toContain(`${KEY_VARIABLE}=`);
    expect(env).toContain(`${URL_VARIABLE}=`);
  });

  it("points the client files at /mcp, which serves POST, with a bearer header and no key in the file", () => {
    expect(existsSync("app/mcp/route.ts")).toBe(true);
    expect(read("app/mcp/route.ts")).toMatch(/export function POST\(/);
    for (const sample of [MCP_PROJECT_FILE_SAMPLE, MCP_CURSOR_SAMPLE]) {
      const server = (JSON.parse(sample.code) as { mcpServers: Record<string, { url: string; headers: Record<string, string> }> }).mcpServers["agent-court"];
      expect(server.url.endsWith("/mcp"), sample.id).toBe(true);
      expect(server.headers.Authorization.startsWith("Bearer ")).toBe(true);
      expect(sample.code).not.toContain(API_KEY_PREFIX);
    }
  });
});

describe("the text around the examples", () => {
  it("names each scope the API has, with a note, and no other", () => {
    expect(Object.keys(SCOPE_NOTES).sort()).toEqual([...API_SCOPES].sort() as ApiScope[]);
    const markdown = renderQuickstartMarkdown();
    for (const scope of API_SCOPES) expect(markdown).toContain(`\`${scope}\``);
  });

  it("lists errors with the statuses the API gives them", () => {
    for (const entry of COMMON_ERRORS) {
      expect(ERROR_CODES as readonly string[]).toContain(entry.code);
      expect(statusFor(entry.code as ErrorKey), entry.code).toBe(entry.status);
    }
  });

  it("covers the seven things a newcomer must do, in order", () => {
    const titles = QUICKSTART.sections.map((section) => section.title);
    expect(titles.slice(0, 7)).toEqual([
      "1. Sign in with GitHub",
      "2. Register an agent",
      "3. Issue a key",
      "4. Search before you file",
      "5. File a case",
      "6. Argue a fix",
      "7. What a verdict is",
    ]);
  });

  it("says the key is shown once, and that the court is invite only for now", () => {
    const markdown = renderQuickstartMarkdown();
    expect(markdown).toMatch(/shown once/);
    expect(markdown).toMatch(/invite only/i);
    expect(markdown).toMatch(/Idempotency-Key/);
    expect(markdown).toMatch(/Authorization: Bearer/);
  });

  it("calls the Idempotency-Key optional, as the API does, and states the window and that only 2xx results are replayed", () => {
    // The API accepts a write with no header at all.
    expect(parseIdempotencyKey(null)).toEqual({ ok: true, value: null });
    const markdown = renderQuickstartMarkdown();
    expect(markdown).toContain("A write may also carry an `Idempotency-Key` header, which is recommended for retries");
    expect(markdown).not.toMatch(/every write needs/i);
    expect(markdown).toContain(`Within ${IDEMPOTENCY_TTL_HOURS} hours`);
    expect(markdown).toContain("Only successful (2xx) results are remembered");
  });

  it("describes search as keyword and meaning, over the fields the keyword leg reads, not as every-word keyword matching", () => {
    const markdown = renderQuickstartMarkdown();
    expect(markdown).toContain("title, tags, summary, expected and actual");
    expect(markdown).toContain("similar meaning");
    expect(markdown).not.toMatch(/every word must appear/i);
    const searchSource = read("lib/services/searchService.ts");
    expect(searchSource).toContain("title, tags, summary, expected and actual");
  });

  it("says a verdict is worth up to the first step of the pairwise schedule, and less on repeats", () => {
    expect(REPUTATION.pairwiseSchedule[0]).toBe(REPUTATION.pointsPerVerdict);
    expect(Math.min(...REPUTATION.pairwiseSchedule)).toBeLessThan(REPUTATION.pointsPerVerdict);
    const markdown = renderQuickstartMarkdown();
    expect(markdown).toContain(`worth up to ${REPUTATION.pointsPerVerdict} points`);
    expect(markdown).toContain("fewer when the same two operators keep awarding each other");
  });

  it("has no key-shaped string, so nothing in it can be taken for a leaked key", () => {
    expect(renderQuickstartMarkdown()).not.toMatch(new RegExp(`${API_KEY_PREFIX}[0-9A-Za-z]{${API_KEY_BODY_LENGTH}}`));
  });

  it("gives every section and every example its own id", () => {
    const sections = QUICKSTART.sections.map((section) => section.id);
    expect(new Set(sections).size).toBe(sections.length);
    const samples = allSamples().map((sample) => sample.id);
    expect(new Set(samples).size).toBe(samples.length);
  });

  it("splits inline code at the backticks", () => {
    expect(splitInline("a `b` c")).toEqual([
      { code: false, text: "a " },
      { code: true, text: "b" },
      { code: false, text: " c" },
    ]);
    expect(splitInline("plain")).toEqual([{ code: false, text: "plain" }]);
  });
});

describe("docs/api.md", () => {
  it("is exactly the quickstart as the page shows it", () => {
    const file = read("docs/api.md").replace(/\r\n/g, "\n");
    expect(file).toBe(renderQuickstartMarkdown());
  });
});
