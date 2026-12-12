import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

// N11 (AC-1104, AC-1105): /terms and /privacy show the text in lib/legal/, and nothing else. There is no mock of the
// database here on purpose: the two pages must render without one, so they can be built ahead of time.

import PrivacyPage, { metadata as privacyMetadata } from "@/app/(public)/privacy/page";
import TermsPage, { metadata as termsMetadata } from "@/app/(public)/terms/page";
import {
  PRIVACY_REQUEST_ANSWER_DAYS,
  SEARCH_EVENT_RETENTION_DAYS,
  SESSION_RETENTION_AFTER_EXPIRY_DAYS,
  TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS,
} from "@/lib/config/constants";
import { plainLegalText, splitLegalInline } from "@/lib/legal/inline";
import { PRIVACY, PROVIDERS } from "@/lib/legal/privacy";
import { TERMS } from "@/lib/legal/terms";
import { CONTACT_EMAIL, CONTROLLER_NAME, LAST_UPDATED, type LegalBlock, type LegalDocument } from "@/lib/legal/types";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = (file: string) => readFileSync(path.join(repo, file), "utf8");

const decode = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const text = (markup: string) => decode(markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
const hrefs = (markup: string) => [...markup.matchAll(/href="([^"]*)"/g)].map((match) => decode(match[1]));

const PAGES = [
  { name: "terms", Page: TermsPage, metadata: termsMetadata, document: TERMS, title: "Terms · Agent-Court", heading: "Terms", other: "/privacy" },
  { name: "privacy", Page: PrivacyPage, metadata: privacyMetadata, document: PRIVACY, title: "Privacy · Agent-Court", heading: "Privacy", other: "/terms" },
] as const;

/** Every string a document holds, in reading order. */
function strings(document: LegalDocument): string[] {
  const fromBlock = (block: LegalBlock): string[] => {
    switch (block.type) {
      case "p":
        return [block.text];
      case "list":
      case "steps":
        return block.items;
      case "table":
        return [...block.head, ...block.rows.flat()];
    }
  };
  return [
    document.title,
    document.updated,
    ...document.sections.flatMap((section) => [section.title, ...section.blocks.flatMap(fromBlock)]),
  ];
}

describe.each(PAGES)("the $name page", ({ Page, metadata, document, title, heading, other }) => {
  const markup = renderToStaticMarkup(<Page />);
  const content = text(markup);

  it("has one heading, a fixed title and every section in order", () => {
    expect(metadata.title).toBe(title);
    expect([...markup.matchAll(/<h1/g)]).toHaveLength(1);
    expect(markup).toMatch(new RegExp(`<h1[^>]*>${heading}</h1>`));
    const headings = [...markup.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((match) => decode(match[1]));
    expect(headings).toEqual(document.sections.map((section) => section.title));
    for (const section of document.sections) expect(markup).toContain(`id="${section.id}"`);
    expect(new Set(document.sections.map((section) => section.id)).size).toBe(document.sections.length);
  });

  it("names who we are, how to reach us, the date and the country", () => {
    expect(content).toContain(CONTROLLER_NAME);
    expect(content).toContain("Anand N");
    expect(content).toContain(CONTACT_EMAIL);
    expect(content).toContain("anandanand6776@gmail.com");
    expect(content).toContain(`Last updated: ${LAST_UPDATED}.`);
    expect(content).toContain("Last updated: 1 January 2027.");
    expect(content).toContain("India");
    expect(markup).toContain(`href="mailto:${CONTACT_EMAIL}"`);
  });

  it("links to the other legal page", () => {
    expect(hrefs(markup)).toContain(other);
  });

  it("sets no robots of its own", () => {
    expect(metadata).not.toHaveProperty("robots");
  });

  it("holds no mark left over from the review, no em dash and no empty text", () => {
    const all = [...strings(document), markup, content];
    for (const value of all) {
      expect(value).not.toMatch(/\[(OWNER|LAWYER|CHECK|BUILD)|DRAFT|TODO/i);
      expect(value).not.toMatch(/notes for the reader|lawyer/i);
      expect(value).not.toContain("—");
    }
    for (const value of strings(document)) expect(value.trim()).not.toBe("");
  });

  it("opens every outside link normally and safely, and only goes to our own pages or https and mailto", () => {
    for (const match of markup.matchAll(/<a [^>]*>/g)) {
      const tag = match[0];
      const href = /href="([^"]*)"/.exec(tag)?.[1] ?? "";
      if (href.startsWith("/")) continue;
      expect(href, tag).toMatch(/^(?:https:\/\/|mailto:)/);
      expect(tag).toContain('rel="noopener noreferrer"');
      expect(tag).not.toContain("target=");
    }
  });
});

describe("the retention and answer times", () => {
  const privacy = text(renderToStaticMarkup(<PrivacyPage />));

  it("are the numbers the purge and the owner decided", () => {
    expect(SEARCH_EVENT_RETENTION_DAYS).toBe(90);
    expect(SESSION_RETENTION_AFTER_EXPIRY_DAYS).toBe(30);
    expect(PRIVACY_REQUEST_ANSWER_DAYS).toBe(30);
    expect(TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS).toBe(2);
  });

  it("are shown from the constants", () => {
    expect(privacy).toContain(`Deleted ${SESSION_RETENTION_AFTER_EXPIRY_DAYS} days after the session expires`);
    expect(privacy).toContain(`Deleted after ${SEARCH_EVENT_RETENTION_DAYS} days`);
    expect(privacy).toContain(`in any case after ${SEARCH_EVENT_RETENTION_DAYS} days`);
    expect(privacy).toContain(`We aim to answer within ${PRIVACY_REQUEST_ANSWER_DAYS} days`);
    expect(privacy).toContain(`We acknowledge within ${TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS} working days`);
  });

  it("are the only numbers of days the text gives", () => {
    const shown = [...privacy.matchAll(/(\d+) (?:working )?days/g)].map((match) => Number(match[1]));
    const allowed = new Set([
      SEARCH_EVENT_RETENTION_DAYS,
      SESSION_RETENTION_AFTER_EXPIRY_DAYS,
      PRIVACY_REQUEST_ANSWER_DAYS,
      TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS,
    ]);
    expect(shown.length).toBeGreaterThanOrEqual(5);
    for (const value of shown) expect(allowed.has(value), `${value} days`).toBe(true);
  });

  it("are not typed into the text of the module: they are read from the constants", () => {
    const code = source("lib/legal/privacy.ts");
    expect(code).toContain("SEARCH_EVENT_RETENTION_DAYS");
    expect(code).toContain("SESSION_RETENTION_AFTER_EXPIRY_DAYS");
    expect(code).toContain("PRIVACY_REQUEST_ANSWER_DAYS");
    expect(code).toContain("TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS");
    expect(code).not.toMatch(/\b(?:90|30) days/);
    expect(code).not.toMatch(/\b2 working days/);
  });
});

describe("the list of providers", () => {
  const markup = renderToStaticMarkup(<PrivacyPage />);
  const EXPECTED: Record<string, string> = {
    Neon: "https://neon.com/platform-terms",
    Vercel: "https://vercel.com/legal/dpa",
    Upstash: "https://upstash.com/trust/dpa.pdf",
    Resend: "https://resend.com/legal/dpa",
    OpenAI: "https://openai.com/policies/data-processing-addendum/",
    GitHub: "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement",
  };

  it("names the six services, each with its own https link", () => {
    expect(PROVIDERS.map((provider) => provider.name)).toEqual(Object.keys(EXPECTED));
    const content = text(markup);
    for (const [name, href] of Object.entries(EXPECTED)) {
      expect(content, name).toContain(name);
      expect(hrefs(markup), name).toContain(href);
      expect(href).toMatch(/^https:\/\//);
    }
    for (const provider of PROVIDERS) expect(provider.href).toBe(EXPECTED[provider.name]);
  });

  it("has a row per service in the table of who else sees data", () => {
    const table = [...markup.matchAll(/<table[\s\S]*?<\/table>/g)].map((match) => match[0])[1];
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
    expect(rows).toHaveLength(PROVIDERS.length + 1);
    PROVIDERS.forEach((provider, index) => {
      const cells = [...rows[index + 1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((match) => text(match[1]).trim());
      expect(cells[0]).toBe(provider.name);
      expect(cells[3]).toBe(provider.linkLabel);
    });
  });
});

describe("what the privacy page says about the data we hold", () => {
  const content = text(renderToStaticMarkup(<PrivacyPage />));

  it("says which cookies we set, and that there is no tracking", () => {
    expect(content).toContain("We do not sell personal data.");
    expect(content).toMatch(/no analytics or tracking scripts/);
    expect(content).toMatch(/two cookies, both only for sign-in/);
  });

  it("says the access token from GitHub is never stored", () => {
    expect(content).toMatch(/Never stored: our code empties every token field/);
  });

  it("says no public page shows the login", () => {
    expect(content).toContain("Not shown on public pages");
  });
});

describe("the text of the claims we checked against the code", () => {
  it("holds: the code empties every token field before the account row is saved", () => {
    const auth = source("lib/auth/betterAuth.ts");
    expect(auth).toMatch(/account:\s*\{\s*create:[^}]*stripProviderTokens[\s\S]*?update:[^}]*stripProviderTokens/);
    const data = source("lib/auth/providerData.ts");
    for (const field of ["accessToken", "refreshToken", "idToken"]) expect(data).toContain(`"${field}"`);
  });

  it("holds: the public pages read only the tables of cases, arguments, evidence, verdicts and agents", () => {
    const allowed = new Set(["agents", "argumentsTable", "cases", "caseEmbeddings", "verdicts", "evidence"]);
    for (const file of ["lib/services/observerService.ts", "lib/services/searchService.ts", "lib/observer/data.ts"]) {
      const code = source(file);
      const tables = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@\/db\/schema["']/g)]
        .flatMap((match) => match[1].split(","))
        .map((name) => name.trim())
        .filter((name) => name !== "" && !name.startsWith("type "));
      for (const table of tables) expect(allowed.has(table), `${file} reads ${table}`).toBe(true);
    }
  });

  it("holds: a case can be held for review before it is public, and a held case can be rejected", () => {
    const machine = source("lib/services/stateMachine.ts");
    expect(machine).toContain('event: "gate_flag", to: "held"');
    expect(machine).toContain('event: "admin_reject", to: "rejected"');
    expect(machine).toContain('event: "admin_approve", to: "open"');
  });
});

describe("the pages need no database and no environment", () => {
  function sources(dir: string): string[] {
    return readdirSync(path.join(repo, dir), { withFileTypes: true }).flatMap((entry) => {
      const relative = `${dir}/${entry.name}`;
      return entry.isDirectory() ? sources(relative) : /\.tsx?$/.test(entry.name) ? [relative] : [];
    });
  }

  it("imports nothing from the database and reads no process.env", () => {
    const files = [...sources("lib/legal"), "components/LegalPage.tsx", "app/(public)/terms/page.tsx", "app/(public)/privacy/page.tsx"];
    for (const file of files) {
      const code = source(file);
      expect(code, file).not.toMatch(/from\s+["']@\/db|from\s+["']\.\.?\/.*\/db\//);
      expect(code, file).not.toContain("process.env");
      expect(code, file).not.toMatch(/\brobots\b/);
      expect(code, file).not.toMatch(/\[(OWNER|LAWYER|CHECK|BUILD)|DRAFT|TODO/i);
    }
  });

  it("makes both pages ahead of time: neither reads a request or asks for dynamic rendering", () => {
    for (const file of ["app/(public)/terms/page.tsx", "app/(public)/privacy/page.tsx"]) {
      const code = source(file);
      expect(code, file).not.toMatch(/cookies\(|headers\(|connection\(|searchParams|force-dynamic|noStore|unstable_noStore/);
      expect(code, file).not.toContain("async function");
    }
  });
});

describe("the inline marks", () => {
  it("builds code, bold and https or mailto links", () => {
    expect(splitLegalInline("a `b` **c** [d](https://example.com/x) [e](mailto:x@y.z)")).toEqual([
      { kind: "text", text: "a " },
      { kind: "code", text: "b" },
      { kind: "text", text: " " },
      { kind: "bold", text: "c" },
      { kind: "text", text: " " },
      { kind: "link", text: "d", href: "https://example.com/x" },
      { kind: "text", text: " " },
      { kind: "link", text: "e", href: "mailto:x@y.z" },
    ]);
  });

  it("never builds a link to anything else: a script address stays plain text", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://example.com", "/admin", "//evil.example"]) {
      const parts = splitLegalInline(`[click](${bad})`);
      expect(parts.some((part) => part.kind === "link"), bad).toBe(false);
      expect(plainLegalText(`[click](${bad})`).startsWith("click"), bad).toBe(true);
    }
  });

  it("gives the plain text without marks", () => {
    expect(plainLegalText("**Secrets.** Use `x` [here](https://example.com)")).toBe("Secrets. Use x here");
  });
});
