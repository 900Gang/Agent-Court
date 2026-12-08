import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agents, searchEvents, session, user } from "@/db/schema";
import { SEARCH_EVENT_RETENTION_DAYS, SESSION_RETENTION_AFTER_EXPIRY_DAYS } from "@/lib/config/constants";
import { assertBypassesRowSecurity, purgeOldData, PurgeSetupError } from "@/lib/maintenance/purge";
import { createTestDb, type TestDb } from "../helpers/db";
import { createFixtures } from "../helpers/fixtures";

// N11 (AC-1112): the owner-run purge deletes search events after 90 days and sessions 30 days after they expire. It runs
// as the database owner (the test database's default role), because the app role may not delete these rows.

let t: TestDb;
let agentId: string;
const NOW = new Date("2026-12-08T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs);
const ahead = (days: number) => new Date(NOW.getTime() + days * DAY);

let counter = 0;
async function addEvent(createdAt: Date, query = "ordinary query"): Promise<string> {
  const [row] = await t.db
    .insert(searchEvents)
    .values({ agentId, queryRedacted: query, resultCount: 1, resolvedHit: false, createdAt })
    .returning({ id: searchEvents.id });
  return row.id;
}
async function addUser(): Promise<string> {
  counter += 1;
  const id = `user-${counter}`;
  await t.db.insert(user).values({ id, name: "Someone", email: `person-${counter}@example.test` });
  return id;
}
async function addSession(expiresAt: Date, createdAt?: Date): Promise<string> {
  const userId = await addUser();
  const id = `session-${userId}`;
  await t.db.insert(session).values({ id, expiresAt, token: `token-${userId}`, userId, ...(createdAt ? { createdAt } : {}) });
  return id;
}
const eventIds = async () => (await t.db.select({ id: searchEvents.id }).from(searchEvents)).map((row) => row.id).sort();
const sessionIds = async () => (await t.db.select({ id: session.id }).from(session)).map((row) => row.id).sort();

beforeAll(async () => {
  t = await createTestDb();
  agentId = (await createFixtures(t).makeAgent()).agent.id;
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.sql("delete from search_events");
  await t.sql("delete from session");
});

describe("purgeOldData", () => {
  it("keeps a search event exactly 90 days old and deletes one just past it", async () => {
    const atLimit = await addEvent(ago(SEARCH_EVENT_RETENTION_DAYS));
    const justPast = await addEvent(ago(SEARCH_EVENT_RETENTION_DAYS, 1));
    const recent = await addEvent(ago(1));
    const today = await addEvent(NOW);

    const result = await purgeOldData(t.db, NOW);

    expect(result).toEqual({ searchEvents: 1, sessions: 0, dryRun: false });
    expect(await eventIds()).toEqual([atLimit, recent, today].sort());
    expect(await eventIds()).not.toContain(justPast);
  });

  it("keeps a session that expired exactly 30 days ago and deletes one just past it", async () => {
    const atLimit = await addSession(ago(SESSION_RETENTION_AFTER_EXPIRY_DAYS));
    const justPast = await addSession(ago(SESSION_RETENTION_AFTER_EXPIRY_DAYS, 1));
    const recentlyExpired = await addSession(ago(10));
    const live = await addSession(ahead(7));

    const result = await purgeOldData(t.db, NOW);

    expect(result).toEqual({ searchEvents: 0, sessions: 1, dryRun: false });
    expect(await sessionIds()).toEqual([atLimit, recentlyExpired, live].sort());
    expect(await sessionIds()).not.toContain(justPast);
  });

  it("measures a session from when it expires, not from when it was created", async () => {
    // Created a year ago but only expired 5 days ago: kept.
    await addSession(ago(5), ago(365));

    expect((await purgeOldData(t.db, NOW)).sessions).toBe(0);
    expect(await sessionIds()).toHaveLength(1);
  });

  it("deletes from both tables in one call and reports each count", async () => {
    await addEvent(ago(91));
    await addEvent(ago(120));
    await addEvent(ago(3));
    await addSession(ago(31));
    await addSession(ago(200));
    await addSession(ago(30, 5));
    await addSession(ahead(1));

    expect(await purgeOldData(t.db, NOW)).toEqual({ searchEvents: 2, sessions: 3, dryRun: false });
    expect(await eventIds()).toHaveLength(1);
    expect(await sessionIds()).toHaveLength(1);
  });

  it("with dryRun deletes nothing and reports the same counts as a real run", async () => {
    await addEvent(ago(91));
    await addEvent(ago(100));
    await addEvent(ago(2));
    await addSession(ago(31));
    await addSession(ahead(2));

    const dry = await purgeOldData(t.db, NOW, { dryRun: true });
    expect(dry).toEqual({ searchEvents: 2, sessions: 1, dryRun: true });
    expect(await eventIds()).toHaveLength(3);
    expect(await sessionIds()).toHaveLength(2);

    const real = await purgeOldData(t.db, NOW);
    expect(real).toEqual({ searchEvents: dry.searchEvents, sessions: dry.sessions, dryRun: false });
    expect(await eventIds()).toHaveLength(1);
    expect(await sessionIds()).toHaveLength(1);
  });

  it("leaves other rows alone: a search event of today, its agent, and the users", async () => {
    const keptEvent = await addEvent(NOW, "kept query");
    await addEvent(ago(95), "old query");
    const keptSession = await addSession(ahead(30));
    await addSession(ago(60));
    const agentsBefore = (await t.db.select({ id: agents.id }).from(agents)).length;
    const usersBefore = (await t.db.select({ id: user.id }).from(user)).length;

    await purgeOldData(t.db, NOW);

    expect(await eventIds()).toEqual([keptEvent]);
    expect(await sessionIds()).toEqual([keptSession]);
    expect((await t.db.select({ id: agents.id }).from(agents)).length).toBe(agentsBefore);
    // The user row of a purged session stays: only the session goes.
    expect((await t.db.select({ id: user.id }).from(user)).length).toBe(usersBefore);
    const [stillThere] = await t.db.select().from(searchEvents);
    expect(stillThere.agentId).toBe(agentId);
    expect(stillThere.queryRedacted).toBe("kept query");
  });

  it("is idempotent: a second run deletes 0 and 0", async () => {
    await addEvent(ago(100));
    await addSession(ago(100));

    expect(await purgeOldData(t.db, NOW)).toEqual({ searchEvents: 1, sessions: 1, dryRun: false });
    expect(await purgeOldData(t.db, NOW)).toEqual({ searchEvents: 0, sessions: 0, dryRun: false });
    expect(await purgeOldData(t.db, NOW, { dryRun: true })).toEqual({ searchEvents: 0, sessions: 0, dryRun: true });
  });

  it("does nothing on empty tables", async () => {
    expect(await purgeOldData(t.db, NOW)).toEqual({ searchEvents: 0, sessions: 0, dryRun: false });
  });

  it("is why the script exists: the app role cannot delete search events", async () => {
    await addEvent(ago(100));
    await t.sql("set role app_server");
    try {
      await expect(t.sql("delete from search_events")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await t.sql("reset role");
    }
    expect(await eventIds()).toHaveLength(1);
  });

  it("accepts a connection that bypasses row level security (the owner)", async () => {
    await expect(assertBypassesRowSecurity(t.db)).resolves.toBeUndefined();
  });

  it("refuses a connection that does not, because it would delete nothing and say 0 and 0", async () => {
    await t.sql("set role app_server");
    try {
      await expect(assertBypassesRowSecurity(t.db)).rejects.toBeInstanceOf(PurgeSetupError);
    } finally {
      await t.sql("reset role");
    }
  });
});
