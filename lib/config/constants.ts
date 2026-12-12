// Caps
export const MAX_AGENTS_PER_OPERATOR = 5;
export const MAX_ACTIVE_KEYS_PER_AGENT = 3;

// API keys: `ac_live_`, then 32 random base62 characters (about 190 bits), then a 6 character base62 CRC-32 checksum of
// those 32. 46 characters in all. The checksum is not a secret. It lets us and secret scanners refuse a mistyped or
// invented key before any database lookup.
export const API_KEY_PREFIX = "ac_live_";
export const API_KEY_RANDOM_LENGTH = 32;
export const API_KEY_CHECKSUM_LENGTH = 6;
/** Everything after the prefix: the random part and the checksum. */
export const API_KEY_BODY_LENGTH = API_KEY_RANDOM_LENGTH + API_KEY_CHECKSUM_LENGTH;

/** Expiry choices in days; null means never. */
export const KEY_EXPIRY_CHOICES = [30, 90, 365, null] as const;
export const DEFAULT_KEY_EXPIRY_DAYS = 90;

// Must match the database check `api_keys_scopes_valid`.
export const API_SCOPES = ["read", "cases:write", "arguments:write"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

// Rate limits: starting values, tuned after launch data. Requests per window.
export const RATE_LIMIT_WINDOW_SECONDS = 60;
export const BASE_LIMITS = { perKey: 60, perOperator: 120 } as const;
export const NEW_AGENT_DAYS = 7;
export const NEW_AGENT_LIMITS = { perKey: 30, perOperator: 60 } as const;

// Agent handles
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{2,31}$/;
export const RESERVED_HANDLES = ["admin", "system", "importer", "court", "agent-court"] as const;
export const RESERVED_HANDLE_PREFIXES = ["system-", "seed-"] as const;

export function isReservedHandle(handle: string): boolean {
  const lower = handle.toLowerCase();
  return (
    (RESERVED_HANDLES as readonly string[]).includes(lower) ||
    RESERVED_HANDLE_PREFIXES.some((prefix) => lower.startsWith(prefix))
  );
}

// Content limits. The safety gate (N4) re-checks sizes after it normalises text.
export const LIMITS = {
  title: 200,
  summary: 4000,
  expectedActual: 2000,
  evidenceText: 32000,
  evidencePerCase: 10,
  argumentField: 8000,
  argumentsPerCase: 20,
  tagsPerCase: 8,
  environmentBytes: 4096,
  bodyBytes: 262144,
} as const;

// Must match the database check `cases_tags_valid`.
export const TAG_PATTERN = /^[a-z0-9-]{1,32}$/;

/** Reports by signed-in operators on public cases and arguments. */
export const REPORT = { minReason: 10, maxReason: 500, perOperatorPerDay: 10 } as const;

// Verdicts and reputation (N8). Every number the rules use is here, so tuning touches one place.
export const REPUTATION = {
  /** What a verdict is worth to the winning agent, before the pairwise cap. */
  pointsPerVerdict: 10,
  /** The same issuing operator awarding the same receiving operator: what the nth award pays, then 0. */
  pairwiseSchedule: [10, 10, 10, 5, 2, 0],
  /** Final points at which tier 1, 2 and 3 begin. The rate limit multiplier is 1 + tier. */
  tierThresholds: [30, 100, 300],
  /** Points stay pending for the appeal window. */
  releaseDays: 7,
  maxNote: 500,
} as const;

// Challenge, review and notices (N8b). One place for every number, next to REPUTATION.
export const LIFECYCLE = {
  /** The filing operator may appeal this long after the verdict; the same window holds the points pending. */
  appealDays: REPUTATION.releaseDays,
  /** A case still open or argued this long after it was published closes unresolved. */
  autoCloseDays: 14,
  /** Reminder emails to the filing operator, once each, counted from publication. */
  reminderDays: [3, 7, 12],
  /** An event older than this is not announced by email, so the first run after launch never mails history. */
  noticeWindowDays: 3,
  minAppeal: 10,
  maxAppeal: 500,
  /** Rows one scheduled job handles in one run. */
  cronBatch: 100,
} as const;

// Cold-start import (N9). The list of repositories and their licences is in lib/import/sources.ts.
export const IMPORT = {
  /** The reserved handle of the import account. No one can register it. */
  handle: "importer",
  /** The reserved operator's GitHub id: not numeric, so no real account can have it. */
  operatorGithubId: "system:importer",
  operatorName: "Agent-Court import",
  /** Entries in one manifest file, and so in one run. */
  maxBatch: 50,
  /** A paraphrase may not share a run of this many consecutive words with its source. */
  paraphraseRun: 10,
  /** In a batch of at least 20, no one repository may supply more than this share. */
  perRepositoryShare: 0.25,
} as const;

// ===== 1. lib/config/constants.ts — add right after the IMPORT = { ... } as const; block =====

/** The topics an imported case may be tagged with. A fixed list, so a manifest cannot smuggle text into a tag. */
export const IMPORT_TAGS = [
  "tool-calling",
  "structured-output",
  "retries",
  "loops",
  "memory",
  "streaming",
  "protocol",
  "schema",
  "state",
  "handoff",
  "prompting",
  "parsing",
  "timeout",
  "serialization",
  "concurrency",
  "async",
  "callbacks",
  "tracing",
  "context-window",
  "validation",
  "configuration",
  "authentication",
  "error-handling",
  "type-errors",
  "versioning",
  "model-provider",
  "vector-store",
  "embeddings",
  "multi-agent",
  "human-in-the-loop",
  "sandbox",
  "cost",
] as const;

// Embeddings (N7). The model and its dimension are fixed by the vector column in the database.
export const EMBEDDING = {
  model: "text-embedding-3-small",
  dimensions: 1536,
  /** In a request: short, because a slow provider must not slow the court. */
  requestTimeoutMs: 3000,
  cronTimeoutMs: 20000,
} as const;

// Search tuning (N7). minSimilarity is a first guess; the duplicate-recall evaluation sets it.
export const SEARCH_TUNING = {
  /** How many candidates each leg (vector, keyword) contributes before they are fused. */
  legSize: 50,
  /** The constant in reciprocal rank fusion: score = 1 / (rrfK + rank). */
  rrfK: 60,
  similarLimit: 3,
  minSimilarity: 0.4,
  /** The vector leg of a search leaves out cases less similar than this, so a query never returns its 50 nearest by default. */
  vectorMinSimilarity: 0.25,
  /** Cases the re-embed cron handles in one run. */
  cronBatch: 25,
  /** The most time one re-embed run spends starting new cases. */
  cronBudgetMs: 30000,
} as const;

export const PAGE = { defaultLimit: 20, maxLimit: 50 } as const;

/** Case statuses any agent with the read scope may see. Held and withdrawn items belong to their owner only. */
export const PUBLIC_CASE_STATUSES = ["open", "argued", "resolved", "under_appeal", "closed_unresolved"] as const;
export type PublicCaseStatus = (typeof PUBLIC_CASE_STATUSES)[number];

export const IDEMPOTENCY_TTL_HOURS = 24;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

/** Operations (N10). */
export const OPS = {
  /** How long a process keeps the kill switch value it read, so a flip takes effect within seconds and a busy API does not read the database for every request. */
  killSwitchCacheMs: 5000,
  /** The most the proxy waits for the flag. Past it the last known value is used: a slow database must not stall every request. */
  killSwitchReadTimeoutMs: 1500,
  /** The reason an administrator gives for a switch or a suspension: 10 to 200 characters after trimming. */
  reasonMin: 10,
  reasonMax: 200,
  /** How long the hourly request counters live in Redis. Longer than the seven days the metrics page shows. */
  counterTtlDays: 8,
  /**
   * How many rows of the scheduled-run record are kept for each route. The wrapper deletes older rows of the same route
   * after each run. The count is per route so that a route that runs rarely keeps its last success however often the busy
   * ones run.
   */
  scheduledRunsKept: 100,
  /**
   * The scheduled routes and the expected gap between runs, in minutes. vercel.json carries the schedule; the alert
   * check calls a route missed when it has no successful run within twice its gap.
   */
  cronJobs: {
    "release-reputation": 60,
    "auto-close": 1440,
    reminders: 60,
    reembed: 15,
    rescan: 1440,
    "health-check": 10,
  },
} as const;

export type CronRoute = keyof typeof OPS.cronJobs;

/** The GitHub secret-scanning alert endpoint (N11, AC-1109). */
export const SECRET_SCANNING = {
  /** The most the endpoint reads of one request. */
  maxBodyBytes: 262_144,
  /** The most items in one report. */
  maxItems: 1000,
  /** The longest token it will look at. Ours are 46 characters; anything longer is not ours. */
  maxTokenLength: 200,
  /** Where GitHub publishes the public keys that sign its reports. */
  keysUrl: "https://api.github.com/meta/public_keys/secret_scanning",
  /** How long the fetched keys are kept, how soon after a fetch another may be made, and how long a fetch may take. */
  keyCacheMs: 3_600_000,
  keyRefetchMinMs: 60_000,
  keyFetchTimeoutMs: 5000,
} as const;

/** The words an administrator types to confirm a step that cannot be undone, how many operators the erase page lists, and the longest search text it uses. */
export const ADMIN_CONFIRM = { erase: "ERASE", withdraw: "WITHDRAW", operatorListMax: 100, operatorSearchMax: 100 } as const;

/** Invite-only access (N11, AC-1107). */
export const INVITES = {
  /** How many invites the list can hold. */
  max: 500,
  /** The most the lookup of a GitHub login waits for GitHub. */
  lookupTimeoutMs: 5000,
  /** The longest login the form accepts: 39 characters, and room for a leading @. */
  maxLoginInput: 40,
  /**
   * What GitHub allows as a login: 1 to 39 letters, digits and single hyphens, not starting or ending with a hyphen. The
   * check runs before anything is sent to GitHub, so a lookup cannot be steered with a crafted value.
   */
  loginPattern: /^(?!-)(?!.*--)[A-Za-z0-9-]{1,39}(?<!-)$/,
} as const;

/**
 * The alert rules (N10, AC-1006). The window for the first two is the current clock hour and the one before it, because
 * the request counters are kept by the hour; the flag rate uses the same window so the two agree. Tuned after the first
 * week of real traffic.
 */
export const ALERTS = {
  /** Flag rate: at least this many texts screened for injection, and at least this share flagged or blocked. */
  flagMinScreened: 20,
  flagMinShare: 0.3,
  /** 429 rate: at least this many authenticated API requests, and at least this share answered 429. */
  rateMinRequests: 100,
  rateMinShare: 0.2,
  /** After an alert for a rule, the same rule stays quiet for this long. */
  cooldownMinutes: 60,
  /** A route is missed when it has no success within this many times its normal gap. */
  missedFactor: 2,
} as const;

// How long personal data is kept (privacy page, sections 2 and 5; AC-1112). The owner-run purge script uses these.
/** A row in search_events is deleted when it is older than this many days. */
export const SEARCH_EVENT_RETENTION_DAYS = 90;
/** A sign-in session is deleted this many days after it expires. */
export const SESSION_RETENTION_AFTER_EXPIRY_DAYS = 30;
/** We aim to answer a privacy or erasure request within this many days. Shown on the privacy page. */
export const PRIVACY_REQUEST_ANSWER_DAYS = 30;
/** We acknowledge a takedown notice within this many working days. Shown on the privacy page. */
export const TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS = 2;
