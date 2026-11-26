import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { EraseOperatorForm, OperatorSearchForm, OperatorTable } from "@/components/admin/EraseForms";

// N11 Task 5 (AC-1111): /admin/erase. Admin only, plain text, fixed messages, the word ERASE to confirm.

vi.mock("@/lib/admin/eraseData", () => ({ loadErasePage: vi.fn() }));
vi.mock("@/lib/auth/requireAdmin", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/app/admin/actions", () => ({ eraseOperatorFormAction: vi.fn() }));

import ErasePage from "@/app/admin/erase/page";
import * as eraseData from "@/lib/admin/eraseData";
import * as requireAdminModule from "@/lib/auth/requireAdmin";

const loadErasePage = vi.mocked(eraseData.loadErasePage);
const requireAdmin = vi.mocked(requireAdminModule.requireAdmin);
const HOSTILE = '<script>alert(1)</script><img src=x onerror="alert(1)"> "q" & ‮evil';
const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const at = new Date("2026-11-21T09:30:00.000Z");

const withoutReactScript = (markup: string) => markup.replace(/<script>addEventListener\("submit"[\s\S]*?<\/script>/, "");
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = vi.fn();

const data = () => ({
  operators: [
    { id: ID_A, displayName: "Ada Lovelace", role: "operator" as const, status: "active" as const, createdAt: at, handles: ["ada-bot", "ada-two"] },
    { id: ID_B, displayName: HOSTILE, role: "admin" as const, status: "pending" as const, createdAt: at, handles: [] },
  ],
  matched: 2,
});

async function render(search: Record<string, string> = {}) {
  return withoutReactScript(renderToStaticMarkup(await ErasePage({ searchParams: Promise.resolve(search) })));
}

beforeEach(() => {
  requireAdmin.mockReset();
  requireAdmin.mockResolvedValue({ id: "a", role: "admin", status: "active" } as never);
  loadErasePage.mockReset();
  loadErasePage.mockResolvedValue(data() as never);
});

describe("EraseOperatorForm", () => {
  const view = (operatorId?: string) => withoutReactScript(renderToStaticMarkup(<EraseOperatorForm action={noop} operatorId={operatorId} />));

  it("has an operator id, a reason and a confirmation field, all required, and no hidden field", () => {
    const markup = view();
    for (const name of ["operatorId", "reason", "confirm"]) expect(markup).toMatch(new RegExp(`<input[^>]*name="${name}"[^>]*required|<input[^>]*required[^>]*name="${name}"`));
    expect(markup).not.toMatch(/type="hidden"/);
    expect(markup).toMatch(/minLength="10"/);
    expect(markup).toMatch(/maxLength="200"/);
  });

  it("asks for the word ERASE and says it cannot be undone and what the reason is for", () => {
    const body = text(view());
    expect(body).toContain("Type ERASE to confirm");
    expect(body).toContain("cannot be undone");
    expect(body).toContain("audit log keeps only how long it was");
  });

  it("fills the id in when one is given, and has a submit button", () => {
    expect(view(ID_A)).toContain(`value="${ID_A}"`);
    expect(view()).toMatch(/<button[^>]*type="submit"[^>]*>ERASE/);
  });
});

describe("OperatorTable", () => {
  it("shows name, id, role, status, date and handles, with a link that fills the id in", () => {
    const content = text(renderToStaticMarkup(<OperatorTable operators={data().operators} />));
    expect(content).toContain("Ada Lovelace");
    expect(content).toContain(ID_A);
    expect(content).toContain("OPERATOR");
    expect(content).toContain("ACTIVE");
    expect(content).toContain("2026-11-21 09:30 UTC");
    expect(content).toContain("ada-bot, ada-two");
    const markup = renderToStaticMarkup(<OperatorTable operators={data().operators} />);
    expect(markup).toContain(`href="/admin/erase?operator=${ID_A}"`);
    expect(markup).toContain(`href="/admin/erase?operator=${ID_B}"`);
  });

  it("shows hostile text as plain characters", () => {
    const markup = renderToStaticMarkup(<OperatorTable operators={data().operators} />);
    expect(markup).not.toMatch(/<script/i);
    expect(markup).not.toMatch(/<img/i);
    expect(markup.replace(/="[^"]*"/g, '=""')).not.toMatch(/<[^>]*\sonerror\s*=/i);
    expect(text(markup)).toContain("alert(1)");
  });
});

describe("the erase page", () => {
  it("checks for an admin itself, before it reads anything", async () => {
    requireAdmin.mockRejectedValueOnce(new Error("NEXT_NOT_FOUND"));
    await expect(render()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(loadErasePage).not.toHaveBeenCalled();
  });

  it("has the form and the list under fixed headings", async () => {
    const markup = await render();
    const content = text(markup);
    expect(content).toContain("ERASE AN OPERATOR");
    expect(content).toContain("OPERATORS (2)");
    expect(markup).toContain('name="operatorId"');
    expect(markup).toContain('name="confirm"');
  });

  it("says nobody is listed when there are no operators, and shows no table", async () => {
    loadErasePage.mockResolvedValue({ operators: [], matched: 0 } as never);
    const markup = await render();
    expect(text(markup)).toContain("There are no operators");
    expect(markup).not.toMatch(/<table/);
  });

  it("fills the form from a well-formed id in the address and describes the selected operator from the list", async () => {
    const markup = await render({ operator: ID_A });
    expect(markup).toMatch(new RegExp(`<input[^>]*name="operatorId"[^>]*value="${ID_A}"|<input[^>]*value="${ID_A}"[^>]*name="operatorId"`));
    expect(text(markup)).toContain("Selected: Ada Lovelace, active, agents: ada-bot, ada-two.");
  });

  it("ignores an id in the address that is malformed, and one that is not in the list", async () => {
    for (const bad of [HOSTILE, "12345", ID_A.slice(0, -1), ""]) {
      const markup = await render({ operator: bad });
      expect(markup).not.toMatch(/<script/i);
      expect(text(markup)).not.toContain("Selected:");
      expect(markup).not.toMatch(/<input[^>]*name="operatorId"[^>]*value=/);
    }
    const unlisted = await render({ operator: "33333333-3333-4333-8333-333333333333" });
    expect(text(unlisted)).not.toContain("Selected:");
  });

  it("selects the operator when the id in the address is written in capitals, and puts it in the form in lowercase", async () => {
    const upper = "ABCDEF01-1111-4111-8111-111111111111";
    loadErasePage.mockResolvedValue({ operators: [{ ...data().operators[0], id: upper.toLowerCase() }], matched: 1 } as never);
    const selected = await render({ operator: upper });
    expect(text(selected)).toContain("Selected: Ada Lovelace, active, agents: ada-bot, ada-two.");
    expect(selected).toContain(`value="${upper.toLowerCase()}"`);
    expect(selected).not.toContain(upper);
  });

  it("confirms an erasure and an erasure that was done before, and nothing for anything else", async () => {
    expect(text(await render({ done: "1" }))).toContain("Operator erased.");
    expect(text(await render({ already: "1" }))).toContain("That operator was erased before. Nothing changed.");
    for (const bad of [HOSTILE, "2", "", "yes"]) {
      const content = text(await render({ done: bad, already: bad }));
      expect(content).not.toContain("Operator erased.");
      expect(content).not.toContain("erased before");
    }
  });

  it("shows a fixed message for a known error code and never echoes an unknown one", async () => {
    expect(text(await render({ error: "cannot_erase_self" }))).toContain("You cannot erase your own account.");
    expect(text(await render({ error: "confirmation_required" }))).toContain("The confirmation word was not typed.");
    loadErasePage.mockResolvedValue({ operators: [], matched: 0 } as never);
    const unknown = await render({ error: HOSTILE });
    expect(unknown).not.toMatch(/<script/i);
    expect(text(unknown)).not.toContain("alert(1)");
    expect(text(unknown)).toContain("ERR_UNEXPECTED_ERROR");
  });

  it("shows no email and no GitHub id, even if the data carried them: the table has no column for either", async () => {
    const [first] = data().operators;
    loadErasePage.mockResolvedValue({ operators: [{ ...first, email: "ada@example.test", githubId: "5830417" }], matched: 1 } as never);
    const markup = await render({ operator: ID_A });
    expect(markup).not.toContain("ada@example.test");
    expect(markup).not.toContain("5830417");
  });
});

describe("OperatorSearchForm", () => {
  it("is a plain GET form to the erase page with one text field called q, capped in length, and no hidden field", () => {
    const markup = withoutReactScript(renderToStaticMarkup(<OperatorSearchForm />));
    expect(markup).toMatch(/<form[^>]*method="get"/i);
    expect(markup).toMatch(/<form[^>]*action="\/admin\/erase"/);
    expect(markup).toMatch(/<input[^>]*name="q"[^>]*maxLength="100"|<input[^>]*maxLength="100"[^>]*name="q"/);
    expect(markup).not.toMatch(/type="hidden"/);
    expect(markup).toMatch(/<button[^>]*type="submit"[^>]*>SEARCH/);
  });

  it("puts the search text back in the field as plain text", () => {
    const markup = renderToStaticMarkup(<OperatorSearchForm query={HOSTILE} />);
    expect(markup).not.toMatch(/<script/i);
    expect(markup).not.toMatch(/<img/i);
    expect(markup).toContain('value="&lt;script&gt;');
  });
});

describe("the erase page: search", () => {
  it("shows the search form, says what can be searched, and what is never shown", async () => {
    const markup = await render();
    expect(markup).toContain('name="q"');
    const content = text(markup);
    expect(content).toContain("Find an operator by name, or by exact GitHub id");
    expect(content).toContain("the number is matched, not shown");
    expect(loadErasePage).toHaveBeenCalledWith("");
  });

  it("passes the trimmed search text to the loader, and cuts it to the length the service uses", async () => {
    await render({ q: "  Ada  " });
    expect(loadErasePage).toHaveBeenLastCalledWith("Ada");
    await render({ q: "x".repeat(5000) });
    expect(loadErasePage).toHaveBeenLastCalledWith("x".repeat(100));
  });

  it("ignores a search that is not one piece of text, such as a repeated parameter", async () => {
    await render({ q: ["a", "b"] as unknown as string });
    expect(loadErasePage).toHaveBeenLastCalledWith("");
  });

  it("says how many matched and that nothing is cut when the list holds them all", async () => {
    const content = text(await render({ q: "ada" }));
    expect(content).toContain("OPERATORS (2)");
    expect(content).toContain("Operators who match your search, newest first.");
    expect(content).not.toContain("The list is cut");
  });

  it("says the list is cut, and how many are shown of how many matched", async () => {
    loadErasePage.mockResolvedValue({ ...data(), matched: 137 } as never);
    const content = text(await render());
    expect(content).toContain("OPERATORS (137)");
    expect(content).toContain("Showing the newest 2 of 137. The list is cut: narrow the search to see the others.");
  });

  it("says when nothing matches", async () => {
    loadErasePage.mockResolvedValue({ operators: [], matched: 0 } as never);
    const markup = await render({ q: "nobody" });
    expect(text(markup)).toContain("No operator matches that search.");
    expect(text(markup)).toContain("OPERATORS (0)");
    expect(markup).not.toMatch(/<table/);
  });

  it("keeps the search in each SELECT link, so the selected operator is still in the list after the reload", async () => {
    const markup = await render({ q: "ada lovelace" });
    expect(markup).toContain(`href="/admin/erase?q=ada+lovelace&amp;operator=${ID_A}"`);
    expect(await render()).toContain(`href="/admin/erase?operator=${ID_A}"`);
  });

  it("never shows a GitHub id or an email, even when the search was one and the data carried both", async () => {
    const [first] = data().operators;
    loadErasePage.mockResolvedValue({ operators: [{ ...first, email: "ada@example.test", githubId: "5830417" }], matched: 1 } as never);
    const markup = await render({ q: "5830417" });
    // The administrator's own search text sits in the search field and the links; nowhere else.
    const outsideInputs = markup.replace(/<input[^>]*>/g, "").replace(/href="[^"]*"/g, "");
    expect(outsideInputs).not.toContain("5830417");
    expect(markup).not.toContain("ada@example.test");
    expect(text(markup)).toContain("Ada Lovelace");
  });

  it("shows search text as plain characters", async () => {
    const markup = await render({ q: HOSTILE });
    expect(markup).not.toMatch(/<script/i);
    expect(markup).not.toMatch(/<img/i);
  });
});

describe("the admin sidebar", () => {
  it("links to the erase page", () => {
    expect(renderToStaticMarkup(<AdminSidebar operatorName="Ada" />)).toContain('href="/admin/erase"');
  });
});

describe("pages and forms stay off the database layer", () => {
  const read = (file: string) => readFileSync(file, "utf8");

  it("the erase page, the forms and the data loader import no database module", () => {
    for (const file of ["app/admin/erase/page.tsx", "components/admin/EraseForms.tsx", "components/admin/WithdrawForm.tsx", "app/admin/redact/page.tsx"]) {
      expect(read(file), file).not.toMatch(/from\s+["']@\/db\//);
    }
  });
});
