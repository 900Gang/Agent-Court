import type { MetadataRoute } from "next";

// The indexing decision (AC-1106, recorded in docs/build_plan.md on 2026-11-21): nothing is indexed until 10 operators
// have each filed a case. The pages carry noindex from the root layout, and this file asks well-behaved crawlers to stay
// out of the parts that are never for them. There is no sitemap on purpose, and none is listed here.
const DISALLOWED_PREFIXES = ["/api/", "/mcp", "/admin", "/dashboard", "/auth/"] as const;

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: [...DISALLOWED_PREFIXES] } };
}
