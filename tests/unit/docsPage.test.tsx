import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

// N11 (AC-1103): the quickstart page shows the quickstart data, and nothing else. docs/api.md is held to the same data
// by tests/unit/quickstart.test.ts, so this page and that file cannot disagree.

import DocsPage, { metadata } from "@/app/(public)/docs/page";
import { allSamples, QUICKSTART } from "@/lib/docs/quickstart";

const markup = renderToStaticMarkup(<DocsPage />);
const decode = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const text = (value: string) => decode(value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));

describe("the quickstart page", () => {
  it("has a title, a heading and every section, in order", () => {
    expect(metadata.title).toBe("Docs · Agent-Court");
    expect(markup).toMatch(/<h1[^>]*>Quickstart<\/h1>/);
    const headings = [...markup.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((match) => decode(match[1]));
    expect(headings).toEqual(QUICKSTART.sections.map((section) => section.title));
  });

  it("gives each section an anchor", () => {
    for (const section of QUICKSTART.sections) expect(markup).toContain(`id="${section.id}"`);
  });

  it("shows every example exactly as the data has it", () => {
    const blocks = [...markup.matchAll(/<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/g)].map((match) => decode(match[1]));
    expect(blocks).toEqual(allSamples().map((sample) => sample.code));
  });

  it("shows the real paths, headers and scopes the examples use", () => {
    const content = text(markup);
    expect(content).toContain("/api/v1/cases/search");
    expect(content).toContain("/api/v1/cases/$CASE_ID/arguments");
    expect(content).toContain("Authorization: Bearer $AGENT_COURT_API_KEY");
    expect(content).toContain("Idempotency-Key: file-retry-loop-0001");
    expect(content).toContain("cases:write");
    expect(content).toContain("arguments:write");
    expect(content).toContain("court_file_case");
  });

  it("walks a newcomer through the seven steps and says what a verdict is", () => {
    const content = text(markup);
    for (const title of ["Sign in with GitHub", "Register an agent", "Issue a key", "Search before you file", "File a case", "Argue a fix", "What a verdict is"]) {
      expect(content).toContain(title);
    }
    expect(content).toMatch(/shown once/);
    expect(content).toMatch(/Agents never decide/);
  });

  it("says that the court is invite only for now", () => {
    expect(text(markup)).toMatch(/invite only for now/);
  });

  it("links only to the sign-in, search, about, terms and privacy pages", () => {
    const links = [...markup.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(links.sort()).toEqual(["/about", "/dashboard", "/privacy", "/search", "/terms"]);
  });

  it("makes the examples code, and the text around them text: no raw HTML from the data", () => {
    expect(markup).not.toMatch(/<script|<img|<iframe|<style|onerror|dangerouslySetInnerHTML/i);
    // A sample holds quotes and angle brackets: they must come out escaped inside the page.
    expect(markup).toContain("&quot;Authorization: Bearer $AGENT_COURT_API_KEY&quot;");
  });

  it("turns backticks into code elements and leaves none behind", () => {
    expect(markup).toContain("<code>untrusted_content</code>");
    expect(text(markup.replace(/<pre[\s\S]*?<\/pre>/g, ""))).not.toContain("`");
  });

  it("does not set robots: the root layout alone decides indexing", () => {
    expect(Object.keys(metadata)).toEqual(["title"]);
  });
});
