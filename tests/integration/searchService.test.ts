import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { searchCases } from "@/lib/services/searchService";
import { createFixtures } from "../helpers/fixtures";
import { createTestDb, type TestDb } from "../helpers/db";

let t: TestDb;
let f: ReturnType<typeof createFixtures>;

beforeAll(async () => {
  t = await createTestDb();
  await t.sql("set role app_server");
  f = createFixtures(t);
});

afterAll(async () => {
  await t.sql("reset role");
  await t.close();
});

const PUBLIC_STATUSES = ["open", "argued", "resolved", "under_appeal", "closed_unresolved"] as const;
// One token per test, so cases left by other tests never match.
const token = () => f.uniq("needle").replace(/-/g, "x");

// With no provider this is the keyword search alone: full text first, then a literal substring match.
async function search(viewerAgentId: string, query: string, limit = 20) {
  return searchCases(t.db, viewerAgentId, { query, limit });
}
const idsOf = (items: Awaited<ReturnType<typeof search>>) => items.map((item) => item.case.id);

describe("searchCases: what matches", () => {
  it("finds a public case by a word in its title, in its summary or in a tag", async () => {
    const filer = await f.makeAgent();
    const viewer = await f.makeAgent();
    const word = token();
    const byTitle = await f.insertCase(filer.actor.agentId, { status: "open", title: `Loop ${word} in tool` });
    const bySummary = await f.insertCase(filer.actor.agentId, { status: "open", summary: `It repeats ${word} forever` });
    const byTag = await f.insertCase(filer.actor.agentId, { status: "open", tags: [word.toLowerCase()] });
    const found = idsOf(await search(viewer.actor.agentId, word));
    expect(found.sort()).toEqual([byTitle.id, bySummary.id, byTag.id].sort());
  });

  it("finds a case by a word of its tag, since tags are searched like text", async () => {
    const filer = await f.makeAgent();
    const word = token().toLowerCase();
    const c = await f.insertCase(filer.actor.agentId, { status: "open", tags: [`${word}-long`] });
    expect(idsOf(await search(filer.actor.agentId, word))).toContain(c.id);
    expect(idsOf(await search(filer.actor.agentId, `${word}-long`))).toContain(c.id);
  });

  it("ignores letter case", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status: "open", title: `Mixed ${word.toUpperCase()} Case` });
    expect(idsOf(await search(filer.actor.agentId, word.toLowerCase()))).toContain(c.id);
  });

  it("finds a word by another form of it: retries finds retry", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} agent keeps retrying the call` });
    expect(idsOf(await search(filer.actor.agentId, `${word} retries`))).toContain(c.id);
  });

  it.each(PUBLIC_STATUSES)("includes a %s case", async (status) => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status, title: `Case ${word}` });
    expect(idsOf(await search(filer.actor.agentId, word))).toEqual([c.id]);
  });

  it.each(["held", "withdrawn", "rejected"] as const)("never includes a %s case, not even for its own filer", async (status) => {
    const filer = await f.makeAgent();
    const other = await f.makeAgent();
    const word = token();
    await f.insertCase(filer.actor.agentId, { status, title: `Hidden ${word}` });
    expect(await search(filer.actor.agentId, word)).toEqual([]);
    expect(await search(other.actor.agentId, word)).toEqual([]);
  });

  it("returns an empty list when nothing matches", async () => {
    const viewer = await f.makeAgent();
    expect(await search(viewer.actor.agentId, token())).toEqual([]);
  });

  it("gives the same answer to every viewer", async () => {
    const filer = await f.makeAgent();
    const other = await f.makeAgent();
    const word = token();
    await f.insertCase(filer.actor.agentId, { status: "open", title: `Shared ${word}` });
    expect(idsOf(await search(filer.actor.agentId, word))).toEqual(idsOf(await search(other.actor.agentId, word)));
  });

  it("finds part of a word when full text finds nothing", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} ignores Retry-After header` });
    expect(idsOf(await search(filer.actor.agentId, "Retry-Aft"))).toContain(c.id);
  });
});

describe("searchCases: the query is text, never a pattern", () => {
  it("does not let a percent sign or an underscore match everything", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const plain = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} plain text` });
    expect(await search(filer.actor.agentId, "%")).toEqual([]);
    expect(await search(filer.actor.agentId, "_")).toEqual([]);
    expect(idsOf(await search(filer.actor.agentId, "%%"))).not.toContain(plain.id);
  });

  it("ignores punctuation around a word, like full text search does", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} 100% sure` });
    expect(idsOf(await search(filer.actor.agentId, `${word}%`))).toEqual([c.id]);
  });

  it("matches a percent sign, an underscore and a backslash literally when it falls back to a substring match", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const percent = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} 100% sure` });
    const decoy = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} 100 sure` });
    // The literal match comes first; the decoy follows as the case sharing two words (other tests' cases may share "100" and trail behind),
    // and a limit of 1 shows the literal one alone.
    expect(idsOf(await search(filer.actor.agentId, `${word} 100% su`)).slice(0, 2)).toEqual([percent.id, decoy.id]);
    expect(idsOf(await search(filer.actor.agentId, `${word} 100% su`, 1))).toEqual([percent.id]);

    const underscore = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word}_end` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${word}xend` });
    expect(idsOf(await search(filer.actor.agentId, `${word}_en`))).toEqual([underscore.id]);

    const backslash = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word}\\end` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${word}xend` });
    expect(idsOf(await search(filer.actor.agentId, `${word}\\en`))).toEqual([backslash.id]);
  });

  it("treats SQL and markup in the query as plain text", async () => {
    const filer = await f.makeAgent();
    for (const query of ["'; DROP TABLE cases; --", "\" OR 1=1 --", "<script>alert(1)</script>", "$1", "{{7*7}}", "a & b | !c <-> (d", ":* ::", "'"]) {
      await expect(search(filer.actor.agentId, query), query).resolves.toBeDefined();
    }
    expect((await f.count("cases")) >= 0).toBe(true);
  });
});

describe("searchCases: order, size and shape", () => {
  it("lists the newest first when cases match equally well, and applies the limit", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const oldest = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} a`, createdAt: new Date("2026-01-01T00:00:00Z") });
    const newest = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} b`, createdAt: new Date("2026-03-01T00:00:00Z") });
    const middle = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} c`, createdAt: new Date("2026-02-01T00:00:00Z") });
    expect(idsOf(await search(filer.actor.agentId, word))).toEqual([newest.id, middle.id, oldest.id]);
    expect(idsOf(await search(filer.actor.agentId, word, 2))).toEqual([newest.id, middle.id]);
  });

  it("orders cases created at the same moment by id, newest id first, so the order is stable", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const at = new Date("2026-02-01T00:00:00Z");
    for (let i = 0; i < 4; i++) await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} ${i}`, createdAt: at });
    const first = idsOf(await search(filer.actor.agentId, word));
    const second = idsOf(await search(filer.actor.agentId, word));
    expect(first).toEqual(second);
    expect(first).toEqual([...first].sort().reverse());
  });

  it("puts a case whose title holds the word ahead of one that only mentions it in a detail", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const detail = await f.insertCase(filer.actor.agentId, { status: "open", title: "Something else", actual: `Mentions ${word} once`, createdAt: new Date("2026-03-01T00:00:00Z") });
    const titled = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} in the title`, createdAt: new Date("2026-01-01T00:00:00Z") });
    expect(idsOf(await search(filer.actor.agentId, word))).toEqual([titled.id, detail.id]);
  });

  it("returns the filer's handle and counts only active and won arguments", async () => {
    const filer = await f.makeAgent();
    const word = token();
    const c = await f.insertCase(filer.actor.agentId, { status: "argued", title: `Counted ${word}` });
    await f.insertArgument(c.id, (await f.makeAgent()).actor.agentId, "active");
    await f.insertArgument(c.id, (await f.makeAgent()).actor.agentId, "won");
    await f.insertArgument(c.id, (await f.makeAgent()).actor.agentId, "held");
    await f.insertArgument(c.id, (await f.makeAgent()).actor.agentId, "withdrawn");
    await f.insertArgument(c.id, (await f.makeAgent()).actor.agentId, "rejected");
    const [item] = await search(filer.actor.agentId, word);
    expect(item.filedBy).toEqual({ handle: filer.agent.handle });
    expect(item.argumentCount).toBe(2);
    expect(item.case.id).toBe(c.id);
  });
});

describe("searchCases: any-word fill after the all-word matches", () => {
  const at = (day: number) => new Date(`2026-03-${String(day).padStart(2, "0")}T00:00:00Z`);

  it("returns only the all-word match when it already fills the limit", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const both = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${two} together` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} alone` });
    expect(idsOf(await search(filer.actor.agentId, `${one} ${two}`, 1))).toEqual([both.id]);
  });

  it("fills the rest with cases that match at least one word, below the all-word match", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    // The all-word match is the oldest and only mentions the words in a detail, so only the all-word rule can put it first.
    const both = await f.insertCase(filer.actor.agentId, { status: "open", title: "Unrelated", actual: `${one} ${two}`, createdAt: at(1) });
    const onlyOne = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} in the title`, createdAt: at(20) });
    const onlyTwo = await f.insertCase(filer.actor.agentId, { status: "open", title: `${two} in the title`, createdAt: at(10) });
    await f.insertCase(filer.actor.agentId, { status: "open", title: "Neither word here" });
    expect(idsOf(await search(filer.actor.agentId, `${one} ${two}`))).toEqual([both.id, onlyOne.id, onlyTwo.id]);
  });

  it("finds cases for a query no single case matches in full", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const first = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} here`, createdAt: at(2) });
    const second = await f.insertCase(filer.actor.agentId, { status: "open", title: `${two} here`, createdAt: at(1) });
    expect(idsOf(await search(filer.actor.agentId, `${one} ${two}`))).toEqual([first.id, second.id]);
  });

  it("ranks the fill by the number of words matched, then newest first", async () => {
    const filer = await f.makeAgent();
    const [one, two, three] = [token(), token(), token()];
    const threeWords = `${one} ${two} ${three}`;
    const oneWordNewest = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} x`, createdAt: at(28) });
    const twoWordsOld = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${two} x`, createdAt: at(3) });
    const twoWordsNew = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${two} y`, createdAt: at(9) });
    const found = idsOf(await search(filer.actor.agentId, threeWords));
    expect(found).toEqual([twoWordsNew.id, twoWordsOld.id, oneWordNewest.id]);
  });

  it("never lists a case twice, including one the substring match already found", async () => {
    const filer = await f.makeAgent();
    const word = token();
    // "Retry-Aft" is not a word, so full text finds nothing and the literal substring match answers first.
    const literal = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} Retry-After header`, createdAt: at(1) });
    const wordOnly = await f.insertCase(filer.actor.agentId, { status: "open", title: `${word} plain`, createdAt: at(5) });
    const found = idsOf(await search(filer.actor.agentId, `${word} Retry-Aft`));
    expect(found).toEqual([literal.id, wordOnly.id]);
    expect(new Set(found).size).toBe(found.length);
  });

  it("never lists a case twice when it matches both words", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    for (let i = 0; i < 3; i++) await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${two} ${i}` });
    for (let i = 0; i < 3; i++) await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} only ${i}` });
    const found = idsOf(await search(filer.actor.agentId, `${one} ${two}`));
    expect(found).toHaveLength(6);
    expect(new Set(found).size).toBe(6);
  });

  it("applies the limit to the all-word and the fill matches together", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const both = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${two}` });
    const fill = [];
    for (let i = 0; i < 4; i++) fill.push(await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} ${i}`, createdAt: at(10 + i) }));
    const found = idsOf(await search(filer.actor.agentId, `${one} ${two}`, 3));
    expect(found).toEqual([both.id, fill[3].id, fill[2].id]);
  });

  it.each(["held", "withdrawn", "rejected"] as const)("never fills with a %s case", async (status) => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const visible = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} visible` });
    await f.insertCase(filer.actor.agentId, { status, title: `${two} hidden` });
    await f.insertCase(filer.actor.agentId, { status, title: `${one} ${two} hidden too` });
    expect(idsOf(await search(filer.actor.agentId, `${one} ${two}`))).toEqual([visible.id]);
  });

  it("leaves out a case that holds a word the query excludes", async () => {
    const filer = await f.makeAgent();
    const [one, two, banned] = [token(), token(), token()];
    const fine = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} fine` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${two} ${banned} excluded` });
    expect(idsOf(await search(filer.actor.agentId, `${one} ${two} -${banned}`))).toEqual([fine.id]);
  });

  it("matches a word by another form of it in the fill: a plural finds the singular", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const c = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} kangaroo loop` });
    // The plural is not in the case; the any-word fill still finds it by the stem.
    expect(idsOf(await search(filer.actor.agentId, `${two} kangaroos`))).toEqual([c.id]);
  });

  it("answers a one-word query exactly as before", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const hit = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} here` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${two} here` });
    expect(idsOf(await search(filer.actor.agentId, one))).toEqual([hit.id]);
  });

  it("ignores stop words when filling, so they cannot match every case", async () => {
    const filer = await f.makeAgent();
    const [one, two] = [token(), token()];
    const hit = await f.insertCase(filer.actor.agentId, { status: "open", title: `${one} in the loop of tools` });
    await f.insertCase(filer.actor.agentId, { status: "open", title: `${two} in the loop of tools` });
    expect(idsOf(await search(filer.actor.agentId, `${one} the of in`))).toEqual([hit.id]);
  });

  it("returns nothing for a query made only of stop words that no case holds literally", async () => {
    const filer = await f.makeAgent();
    await f.insertCase(filer.actor.agentId, { status: "open", title: "To be, and then not to be, or maybe the other" });
    expect(await search(filer.actor.agentId, "being was were been has had")).toEqual([]);
    expect(await search(filer.actor.agentId, "the of and to a in")).toEqual([]);
  });
});
