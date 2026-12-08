import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SEARCH_EVENT_RETENTION_DAYS, SESSION_RETENTION_AFTER_EXPIRY_DAYS } from "@/lib/config/constants";
import { parsePurgeArgs } from "@/scripts/purge-old-data";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = (file: string) => readFileSync(path.join(repo, file), "utf8");

describe("retention constants (privacy draft, sections 2 and 5)", () => {
  it("keeps search events 90 days and sessions 30 days after they expire", () => {
    expect(SEARCH_EVENT_RETENTION_DAYS).toBe(90);
    expect(SESSION_RETENTION_AFTER_EXPIRY_DAYS).toBe(30);
  });
});

describe("purge script", () => {
  it("accepts no option, and --dry-run", () => {
    expect(parsePurgeArgs([])).toEqual({ dryRun: false });
    expect(parsePurgeArgs(["--dry-run"])).toEqual({ dryRun: true });
  });

  it("refuses anything else instead of deleting", () => {
    expect(parsePurgeArgs(["--apply"])).toHaveProperty("error");
    expect(parsePurgeArgs(["--dry-run", "now"])).toHaveProperty("error");
  });

  it("is wired as pnpm db:purge and reads the owner address the way the role audit does", () => {
    const pkg = JSON.parse(source("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["db:purge"]).toMatch(/scripts\/purge-old-data\.ts/);
    expect(pkg.scripts["db:purge"]).toContain("--conditions=react-server");
    expect(pkg.scripts["db:purge"]).toContain("--env-file-if-exists=.env.local");
    const script = source("scripts/purge-old-data.ts");
    expect(script).toContain("process.env.DATABASE_URL_DIRECT");
    // The application address is never used: the app role may not delete these rows.
    expect(script).not.toMatch(/process\.env\.DATABASE_URL(?!_DIRECT)/);
    expect(script).not.toContain("getDb");
  });
});
