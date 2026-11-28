import { describe, expect, it } from "vitest";

// N11 (AC-1106): the decision is to stay noindex until 10 operators have each filed a case, with no sitemap.
// robots.txt asks well-behaved crawlers to stay out of the parts that are never for them.

import robots from "@/app/robots";
import { metadata } from "@/app/layout";

describe("robots.txt", () => {
  const result = robots();
  const rules = Array.isArray(result.rules) ? result.rules : [result.rules];

  it("applies to every crawler", () => {
    expect(rules).toHaveLength(1);
    expect(rules[0].userAgent).toBe("*");
  });

  it("disallows exactly the API, the MCP endpoint, the admin area, the dashboard and the sign-in pages", () => {
    const disallow = rules[0].disallow;
    expect(disallow).toEqual(["/api/", "/mcp", "/admin", "/dashboard", "/auth/"]);
  });

  it("does not allow anything on purpose: the public pages are held back by noindex, not by this file", () => {
    expect(rules[0].allow).toBeUndefined();
  });

  it("has no robots.txt file in public/, which clashes with app/robots.ts and makes /robots.txt answer 500 in dev", async () => {
    const { existsSync } = await import("node:fs");
    expect(existsSync("public/robots.txt")).toBe(false);
  });

  it("lists no sitemap, and the app has no sitemap file", async () => {
    expect(result.sitemap).toBeUndefined();
    const { existsSync } = await import("node:fs");
    for (const file of ["app/sitemap.ts", "app/sitemap.xml", "app/sitemap.js", "public/sitemap.xml"]) {
      expect(existsSync(file), file).toBe(false);
    }
  });

  it("leaves the pages noindex and nofollow, through the root layout", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
