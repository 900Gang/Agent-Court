import { and, desc, eq, ilike, inArray, notInArray, or, sql } from "drizzle-orm";
import { agents, argumentsTable, caseEmbeddings, cases } from "@/db/schema";
import type { Database } from "@/db/types";
import { EMBEDDING, PUBLIC_CASE_STATUSES, SEARCH_TUNING } from "@/lib/config/constants";
import type { EmbeddingProvider } from "@/lib/embeddings/provider";
import { prepareQuery } from "@/lib/search/query";
import { fuse, resolvedFirst } from "@/lib/search/rank";
import type { SearchQuery } from "@/lib/schemas/search";
import type { CaseListItem } from "@/lib/serializers/toAgentView";

const PUBLIC = [...PUBLIC_CASE_STATUSES];

/** The query is text, not a pattern: LIKE wildcards and the escape character are matched literally. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (character) => `\\${character}`);

export type SearchDeps = {
  /** The embeddings provider. Without one, only the keyword leg runs. */
  provider?: EmbeddingProvider | null;
  timeoutMs?: number;
  /** Which legs to run. Both by default. Only the duplicate-recall evaluation sets it, to score each leg alone. */
  legs?: ReadonlyArray<"keyword" | "vector">;
};

/**
 * The most distinct words the any-word fill looks at. A query is at most 200 characters, so this only bounds the
 * size of the statement; a longer query still has its all-word match in full.
 */
const MAX_FILL_WORDS = 10;

/**
 * The words of a query the way a person typed them: split on spaces, a word with a leading minus is one the query
 * excludes (as in the all-word match), and the same word typed twice counts once.
 */
function queryWords(text: string): { include: string[]; exclude: string[] } {
  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const chunk of text.split(/\s+/)) {
    const negated = /^-+[^-]/.test(chunk);
    const word = chunk.replace(/^-+/, "");
    if (word === "") continue;
    (negated ? exclude : include).add(word.toLowerCase());
  }
  return { include: [...include].slice(0, MAX_FILL_WORDS), exclude: [...exclude].slice(0, MAX_FILL_WORDS) };
}

/**
 * Turns each word into the text of its full text query, the way the database stems it, and drops the words it ignores
 * (the, of, in...) and the repeats. The result is what the fill matches on, so a stop word can never match every case.
 */
async function usableQueries(db: Database, words: string[]): Promise<string[]> {
  if (words.length === 0) return [];
  const list = sql.join(words.map((word) => sql`${word}`), sql`, `);
  const rows = await db
    .selectDistinct({ q: sql<string>`plainto_tsquery('english', w)::text` })
    .from(sql`unnest(array[${list}]::text[]) as w`)
    .where(sql`numnode(plainto_tsquery('english', w)) > 0`);
  return rows.map((row) => row.q);
}

/**
 * The any-word fill: public cases that match at least one word of the query, the cases with the most matching words
 * first, then the best full text rank, then the newest. `skip` holds the cases already found, so none repeats.
 */
async function anyWordMatches(db: Database, text: string, skip: string[], count: number): Promise<string[]> {
  const words = queryWords(text);
  const included = await usableQueries(db, words.include);
  // One word is the same question the all-word match already asked.
  if (included.length < 2) return [];
  const excluded = await usableQueries(db, words.exclude);

  const matched = included.map((query) => sql`("cases"."search_tsv" @@ ${query}::tsquery)::int`);
  const matchedCount = sql`(${sql.join(matched, sql` + `)})`;
  const anyWord = sql`${sql.join(included.map((query) => sql`${query}::tsquery`), sql` || `)}`;
  const notExcluded = excluded.map((query) => sql`not ("cases"."search_tsv" @@ ${query}::tsquery)`);

  const rows = await db
    .select({ id: cases.id })
    .from(cases)
    .where(
      and(
        inArray(cases.status, PUBLIC),
        sql`"cases"."search_tsv" @@ (${anyWord})`,
        ...notExcluded,
        skip.length > 0 ? notInArray(cases.id, skip) : undefined,
      ),
    )
    .orderBy(sql`${matchedCount} desc`, sql`ts_rank_cd("cases"."search_tsv", ${anyWord}) desc`, desc(cases.createdAt), desc(cases.id))
    .limit(count);
  return rows.map((row) => row.id);
}

/**
 * Keyword leg: full text search over title, tags, summary, expected and actual (the title counts most), best first,
 * newest first among equals. It asks for every word of the query. When that finds nothing, a literal substring match on
 * title and summary fills in, so a partial word or an identifier still matches. When the answer is still shorter than
 * `want`, cases that match some of the words come after, the ones with more matching words first. Public cases only.
 */
async function keywordLeg(db: Database, text: string, want: number): Promise<string[]> {
  const tsquery = sql`websearch_to_tsquery('english', ${text})`;
  const matches = await db
    .select({ id: cases.id })
    .from(cases)
    .where(and(inArray(cases.status, PUBLIC), sql`"cases"."search_tsv" @@ ${tsquery}`))
    .orderBy(sql`ts_rank_cd("cases"."search_tsv", ${tsquery}) desc`, desc(cases.createdAt), desc(cases.id))
    .limit(SEARCH_TUNING.legSize);
  let found = matches.map((row) => row.id);

  if (found.length === 0) {
    const pattern = `%${escapeLike(text)}%`;
    const fallback = await db
      .select({ id: cases.id })
      .from(cases)
      .where(and(inArray(cases.status, PUBLIC), or(ilike(cases.title, pattern), ilike(cases.summary, pattern))))
      .orderBy(desc(cases.createdAt), desc(cases.id))
      .limit(SEARCH_TUNING.legSize);
    found = fallback.map((row) => row.id);
  }

  if (found.length >= want) return found;
  return [...found, ...(await anyWordMatches(db, text, found, want - found.length))];
}

/**
 * Vector leg: the public cases whose stored vector is nearest to the query's, above a similarity floor. A provider that
 * is off, slow, failing or answering with something odd gives an empty leg, never an error.
 */
async function vectorLeg(db: Database, provider: EmbeddingProvider, text: string, timeoutMs: number | undefined): Promise<string[]> {
  let vector: number[] | undefined;
  try {
    vector = (await provider.embed([text], { timeoutMs: timeoutMs ?? EMBEDDING.requestTimeoutMs }))[0];
  } catch {
    return [];
  }
  if (!Array.isArray(vector) || vector.length !== provider.dimensions || !vector.every((value) => typeof value === "number" && Number.isFinite(value))) return [];

  const distance = sql`${caseEmbeddings.embedding} <=> ${`[${vector.join(",")}]`}::vector`;
  const rows = await db
    .select({ id: cases.id })
    .from(caseEmbeddings)
    .innerJoin(cases, eq(cases.id, caseEmbeddings.caseId))
    .where(and(eq(caseEmbeddings.model, provider.model), inArray(cases.status, PUBLIC), sql`${distance} <= ${1 - SEARCH_TUNING.vectorMinSimilarity}`))
    .orderBy(distance, desc(cases.id))
    .limit(SEARCH_TUNING.legSize);
  return rows.map((row) => row.id);
}

export async function loadItems(db: Database, ids: string[]): Promise<Map<string, CaseListItem>> {
  const rows = await db
    .select({
      row: cases,
      handle: agents.handle,
      argumentCount: sql<number>`(select count(*)::int from ${argumentsTable}
        where ${argumentsTable.caseId} = ${cases.id} and ${argumentsTable.status} in ('active', 'won'))`,
    })
    .from(cases)
    .innerJoin(agents, eq(agents.id, cases.agentId))
    .where(and(inArray(cases.id, ids), inArray(cases.status, PUBLIC)));
  return new Map(rows.map((entry) => [entry.row.id, { case: entry.row, filedBy: { handle: entry.handle }, argumentCount: entry.argumentCount }]));
}

async function rankedSearch(db: Database, { query, limit }: SearchQuery, deps: SearchDeps): Promise<CaseListItem[]> {
  const prepared = prepareQuery(query);
  if (!prepared.searchable) return [];

  const legs = deps.legs ?? ["keyword", "vector"];
  const [keyword, vector] = await Promise.all([
    legs.includes("keyword") ? keywordLeg(db, prepared.text, Math.min(limit, SEARCH_TUNING.legSize)) : Promise.resolve<string[]>([]),
    legs.includes("vector") && deps.provider ? vectorLeg(db, deps.provider, prepared.text, deps.timeoutMs) : Promise.resolve<string[]>([]),
  ]);
  const fused = fuse([keyword, vector], SEARCH_TUNING.rrfK);
  if (fused.length === 0) return [];

  const items = await loadItems(db, fused.map((entry) => entry.id));
  const ordered = fused.flatMap((entry) => {
    const item = items.get(entry.id);
    return item ? [item] : [];
  });
  return resolvedFirst(ordered, (item) => item.case.status === "resolved").slice(0, limit);
}

/**
 * Search over public cases (N7): a keyword leg and, when a provider is given, a vector leg, fused by reciprocal rank
 * fusion, resolved cases first. Held, withdrawn and rejected cases never match, whoever asks, so the viewer does not
 * change the answer. Results are list items only: no vector and no score leave this function.
 */
export async function searchCases(
  db: Database,
  _viewerAgentId: string,
  query: SearchQuery,
  deps: SearchDeps = {},
): Promise<CaseListItem[]> {
  return rankedSearch(db, query, deps);
}

/** The keyword leg alone, for the public search page. It never touches the embeddings provider. */
export async function searchKeyword(db: Database, query: SearchQuery): Promise<CaseListItem[]> {
  return rankedSearch(db, query, {});
}
