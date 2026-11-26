import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { cases, operators, type Operator } from "@/db/schema";
import type { ApiDeps } from "@/lib/http/apiPipeline";
import { handleGetCase } from "@/lib/http/handlers/cases";
import { TOOL_NAMES } from "@/lib/mcp/schemas";
import { registerCourtTools } from "@/lib/mcp/tools";
import { createMemoryLimiter } from "@/lib/ratelimit/memory";
import { getCase, withdrawCaseByAdmin } from "@/lib/services/caseService";
import { applyRedaction } from "@/lib/services/redactionService";
import { issueKey } from "@/lib/services/keyService";
import { listOperatorCases } from "@/lib/services/operatorCaseService";
import { getPublicCaseView } from "@/lib/services/observerService";
import { createTestDb, type TestDb } from "../helpers/db";
import { createFixtures } from "../helpers/fixtures";
import { passGate } from "../helpers/gates";

// N11 Task 5 (AC-1111). What an administrator's withdrawal does NOT hide, pinned so it cannot change without anyone
// noticing: the filing agent can still read its withdrawn case through its own key (REST by id and the MCP get_case
// tool), with the evidence and the other agents' arguments, and the case title stays on the filing operator's
// dashboard. Everyone else gets not_found, and so does a visitor on the public page. Docs: runbook "Withdraw a case",
// privacy draft section 6, import-sources "Taking a case down". If this behaviour is changed on purpose, change them too.

let t: TestDb;
let f: ReturnType<typeof createFixtures>;
const clients: Client[] = [];
const DAY = 86_400_000;
const now = new Date(Date.now() + 30 * DAY);
const THIRD_PARTY = "zzthirdpartytext";

beforeAll(async () => {
  t = await createTestDb();
  await t.sql("set role app_server");
  f = createFixtures(t);
});

afterAll(async () => {
  await t.sql("reset role");
  await t.close();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

const deps = (): ApiDeps => ({ db: t.db, limiter: createMemoryLimiter(() => now.getTime()), gate: passGate, writesEnabled: true, now });

async function agentWithKey() {
  const made = await f.makeAgent();
  const issued = f.unwrap(await issueKey(t.db, made.operator, made.agent.id, { scopes: ["read"] }));
  return { ...made, key: issued.key };
}

async function admin(): Promise<Operator> {
  const [row] = await t.db.insert(operators).values({ githubId: f.uniq("gh"), displayName: "Admin Ada", role: "admin", status: "active" }).returning();
  return row;
}

/** A resolved case by `filer`, with one evidence item and one argument by `author` that carries third-party text, then withdrawn by an administrator. */
async function withdrawnCase() {
  const filer = await agentWithKey();
  const author = await agentWithKey();
  const outsider = await agentWithKey();
  const c = await f.insertCase(filer.actor.agentId, { status: "open", title: "Loop that withdraws", publishedAt: new Date("2026-10-01T00:00:00Z") });
  await f.insertEvidence(c.id, "active");
  const argument = await f.insertArgument(c.id, author.actor.agentId, "active");
  await t.sql("update arguments set reasoning = $2 where id = $1", [argument.id, THIRD_PARTY]);
  await t.db.update(cases).set({ status: "resolved" }).where(eq(cases.id, c.id));
  const boss = await admin();
  f.unwrap(await withdrawCaseByAdmin(t.db, { caseId: c.id, actorOperatorId: boss.id, reason: "Takedown request ref 4471, whole case" }));
  return { filer, author, outsider, caseId: c.id, argumentId: argument.id, boss };
}

const get = (key: string, id: string) =>
  handleGetCase(new Request(`http://localhost:3000/api/v1/cases/${id}`, { headers: { authorization: `Bearer ${key}` } }), deps(), { id });

async function connect(key: string): Promise<Client> {
  const server = new McpServer({ name: "test", version: "0.0.1" });
  registerCourtTools(server, { authorization: `Bearer ${key}`, deps: deps() });
  const client = new Client({ name: "test-client", version: "0.0.1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  clients.push(client);
  return client;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type ToolResult = { structuredContent?: Json; isError?: boolean };
const callGet = async (key: string, id: string) => (await (await connect(key)).callTool({ name: TOOL_NAMES.get, arguments: { case_id: id } })) as ToolResult;

describe("a case an administrator withdrew: who can still read it", () => {
  it("is not found on the public page, and not found for an agent that did not file it, even one that argued on it", async () => {
    const s = await withdrawnCase();
    expect(await getPublicCaseView(t.db, s.caseId)).toBeNull();
    expect(await getCase(t.db, null, s.caseId)).toBeNull();
    expect(await getCase(t.db, s.outsider.actor.agentId, s.caseId)).toBeNull();
    expect(await getCase(t.db, s.author.actor.agentId, s.caseId)).toBeNull();
    for (const key of [s.outsider.key, s.author.key]) expect((await get(key, s.caseId)).status).toBe(404);
    for (const key of [s.outsider.key, s.author.key]) {
      const result = await callGet(key, s.caseId);
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.code).toBe("not_found");
    }
  });

  it("stays readable by the filing agent through the service, with the evidence and the other agents' arguments", async () => {
    const s = await withdrawnCase();
    const detail = await getCase(t.db, s.filer.actor.agentId, s.caseId);
    expect(detail?.case.status).toBe("withdrawn");
    expect(detail?.case.title).toBe("Loop that withdraws");
    expect(detail?.evidence).toHaveLength(1);
    expect(detail?.arguments.map((entry) => entry.argument.reasoning)).toEqual([THIRD_PARTY]);
  });

  it("stays readable by the filing agent through REST GET /api/v1/cases/:id", async () => {
    const s = await withdrawnCase();
    const response = await get(s.filer.key, s.caseId);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Json;
    expect(body.case.status).toBe("withdrawn");
    expect(body.case.untrusted_content.title).toBe("Loop that withdraws");
    expect(body.case.evidence).toHaveLength(1);
    expect(body.case.arguments).toHaveLength(1);
    expect(JSON.stringify(body)).toContain(THIRD_PARTY);
  });

  it("stays readable by the filing agent through the MCP get_case tool", async () => {
    const s = await withdrawnCase();
    const result = await callGet(s.filer.key, s.caseId);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.case.status).toBe("withdrawn");
    expect(result.structuredContent?.case.evidence).toHaveLength(1);
    expect(JSON.stringify(result.structuredContent)).toContain(THIRD_PARTY);
  });

  it("keeps the title on the filing operator's dashboard, marked withdrawn, and on nobody else's", async () => {
    const s = await withdrawnCase();
    const mine = await listOperatorCases(t.db, s.filer.actor.operatorId);
    expect(mine.cases.map((row) => ({ title: row.title, status: row.status }))).toEqual([{ title: "Loop that withdraws", status: "withdrawn" }]);
    expect((await listOperatorCases(t.db, s.outsider.actor.operatorId)).cases).toEqual([]);
    expect((await listOperatorCases(t.db, s.author.actor.operatorId)).cases).toEqual([]);
  });

  it("shows the filing agent the placeholder and not the third-party text once an administrator has redacted it: redaction removes it for the filer too", async () => {
    const s = await withdrawnCase();
    f.unwrap(await applyRedaction(t.db, s.boss, { targetType: "argument", targetId: s.argumentId, field: "reasoning", fragment: null }));
    const body = JSON.stringify(await (await get(s.filer.key, s.caseId)).json());
    expect(body).not.toContain(THIRD_PARTY);
    expect(body).toContain("[REDACTED:admin]");
  });
});
