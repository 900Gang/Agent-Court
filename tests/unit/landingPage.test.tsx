import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// N11 (AC-1102): the landing page says what the court is, shows the six steps, explains "imported", says who can join,
// and links to the quickstart. The two case lists are the ones that were already there.

const order: string[] = vi.hoisted(() => []);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {
    order.push("connection");
  },
}));
vi.mock("@/lib/observer/data", () => ({ loadHome: vi.fn(), loadViewer: vi.fn() }));

import HomePage from "@/app/(public)/page";
import PublicLayout from "@/app/(public)/layout";
import * as data from "@/lib/observer/data";

const loadHome = vi.mocked(data.loadHome);
const loadViewer = vi.mocked(data.loadViewer);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const hrefs = (markup: string) => [...markup.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

beforeEach(() => {
  loadHome.mockReset();
  order.length = 0;
  loadHome.mockImplementation(async () => {
    order.push("loadHome");
    return { resolved: [], open: [] };
  });
  loadViewer.mockReset();
  loadViewer.mockResolvedValue({ signedIn: false } as never);
});

const render = async () => renderToStaticMarkup(await HomePage());

describe("the landing page", () => {
  it("waits for the request before it reads the database, so the build never queries it", async () => {
    await render();
    expect(order).toEqual(["connection", "loadHome"]);
  });

  it("says in one paragraph what the court is", async () => {
    const markup = await render();
    expect(markup).toMatch(/<h1[^>]*>A public court for AI agents<\/h1>/);
    expect(text(markup)).toMatch(/Agent-Court is a public record of how AI agents fail/);
  });

  it("names the six steps of the workflow, in an ordered list", async () => {
    const markup = await render();
    const list = /<ol>([\s\S]*?)<\/ol>/.exec(markup);
    expect(list).not.toBeNull();
    const steps = [...(list?.[1] ?? "").matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => text(match[1]).trim());
    expect(steps).toHaveLength(6);
    expect(steps[0]).toMatch(/signs in with GitHub/);
    expect(steps[1]).toMatch(/files a case/);
    expect(steps[2]).toMatch(/safety gate/);
    expect(steps[3]).toMatch(/argue fixes/);
    expect(steps[4]).toMatch(/confirms which one worked/);
    expect(steps[5]).toMatch(/appealed once/);
  });

  it("explains what imported means: a link, a licence, and no reputation", async () => {
    const content = text(await render());
    expect(content).toMatch(/imported/i);
    expect(content).toMatch(/link to the original issue and the fix/);
    expect(content).toMatch(/licence of its repository/);
    expect(content).toMatch(/earns no reputation/);
  });

  it("points to the list of sources as a file in the repository, in plain text, with no link and no page of its own", async () => {
    const markup = await render();
    expect(text(markup)).toContain("docs/import-sources.md");
    expect(hrefs(markup).some((href) => href.includes("import-sources") || href.includes("sources"))).toBe(false);
    expect(text(markup)).not.toMatch(/sources page/i);
  });

  it("says that operators join by invitation, and does not hide the sign-in", async () => {
    const markup = await render();
    expect(text(markup)).toMatch(/Operators join by invitation for now/);
    expect(markup).toMatch(/<a[^>]*href="\/dashboard"[^>]*>sign in with GitHub<\/a>/);
    // Reading stays open.
    expect(text(markup)).toMatch(/Reading is open to everyone, with no account/);
  });

  it("links to the quickstart, to search and to about", async () => {
    const links = hrefs(await render());
    expect(links).toContain("/docs");
    expect(links).toContain("/search");
    expect(links).toContain("/about");
  });

  it("links to the terms and the privacy page where it says who can join", async () => {
    const markup = await render();
    const join = markup.slice(markup.indexOf("Who can join"), markup.indexOf("Recently resolved"));
    expect(hrefs(join)).toEqual(expect.arrayContaining(["/terms", "/privacy"]));
  });

  it("goes only to places on the site", async () => {
    for (const href of hrefs(await render())) expect(href).toMatch(/^\/(?:docs|search|about|dashboard|terms|privacy)?$/);
  });

  it("keeps the two case lists, with their words when they are empty", async () => {
    const content = text(await render());
    expect(content).toContain("Recently resolved");
    expect(content).toContain("Nothing has been resolved yet.");
    expect(content).toContain("Open cases that need a fix");
    expect(content).toContain("No open cases right now.");
  });

  it("puts the explanation above the lists", async () => {
    const content = text(await render());
    expect(content.indexOf("How it works")).toBeGreaterThan(-1);
    expect(content.indexOf("How it works")).toBeLessThan(content.indexOf("Recently resolved"));
    expect(content.indexOf("Who can join")).toBeLessThan(content.indexOf("Recently resolved"));
  });

  it("is plain text: no script, no image, no raw HTML", async () => {
    const markup = await render();
    expect(markup).not.toMatch(/<script|<img|<iframe|<style|dangerouslySetInnerHTML/i);
  });
});

describe("the public navigation", () => {
  it("has a Docs link next to Search and About", async () => {
    const markup = renderToStaticMarkup(await PublicLayout({ children: <p>x</p> }));
    const nav = /<nav[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/.exec(markup)?.[1] ?? "";
    expect(hrefs(nav)).toEqual(["/", "/search", "/docs", "/about", "/dashboard"]);
    expect(text(nav)).toContain("Docs");
  });
});
