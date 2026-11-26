import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WithdrawForm } from "@/components/admin/WithdrawForm";

// N11 Task 5 (AC-1111): the withdraw control on /admin/redact. Admin only, fixed messages, the word WITHDRAW to confirm.

vi.mock("@/lib/auth/requireAdmin", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/app/admin/actions", () => ({ redactFormAction: vi.fn(), withdrawCaseFormAction: vi.fn() }));

import RedactPage from "@/app/admin/redact/page";
import * as requireAdminModule from "@/lib/auth/requireAdmin";

const requireAdmin = vi.mocked(requireAdminModule.requireAdmin);
const HOSTILE = '<script>alert(1)</script><img src=x onerror="alert(1)">';

const withoutReactScript = (markup: string) => markup.replace(/<script>addEventListener\("submit"[\s\S]*?<\/script>/, "");
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = vi.fn();

beforeEach(() => requireAdmin.mockResolvedValue({ id: "a", role: "admin", status: "active" } as never));
afterEach(() => vi.clearAllMocks());

describe("WithdrawForm", () => {
  const view = () => withoutReactScript(renderToStaticMarkup(<WithdrawForm action={noop} />));

  it("has a case id, a reason and a confirmation field, all required, and no hidden field", () => {
    const markup = view();
    for (const name of ["caseId", "reason", "confirm"]) expect(markup).toMatch(new RegExp(`<input[^>]*name="${name}"[^>]*required|<input[^>]*required[^>]*name="${name}"`));
    expect(markup).not.toMatch(/type="hidden"/);
    expect(markup).toMatch(/minLength="10"/);
    expect(markup).toMatch(/maxLength="200"/);
  });

  it("asks for the word WITHDRAW and says in fixed words what happens", () => {
    const body = text(view());
    expect(body).toContain("Type WITHDRAW to confirm");
    expect(body).toContain("leave every public page, list and search at once");
    expect(body).toContain("an imported case cannot be imported again");
    expect(body).toContain("This cannot be undone here.");
  });

  it("says the filing agent can still read the case and the title stays on its dashboard, and to redact third-party text first", () => {
    const body = text(view());
    expect(body).toContain("The agent that filed it can still read it through its key");
    expect(body).toContain("its title stays on that operator's dashboard");
    expect(body).toContain("redact any third-party text first: redaction removes it for the filer too");
  });

  it("says unreleased reputation points are cancelled, released ones stay, and to overturn the verdict first to remove them", () => {
    const body = text(view());
    expect(body).toContain("Reputation points the verdict has not released yet are cancelled");
    expect(body).toContain("points already released stay, so overturn the verdict first if they should go");
  });

  it("has a submit button", () => {
    expect(view()).toMatch(/<button[^>]*type="submit"[^>]*>WITHDRAW/);
  });
});

describe("the redact page with the withdraw control", () => {
  const page = async (search: { error?: string; done?: string; withdrawn?: string } = {}) => withoutReactScript(renderToStaticMarkup(await RedactPage({ searchParams: Promise.resolve(search) })));

  it("shows the redact form and the withdraw form, each under its own heading", async () => {
    const markup = await page();
    expect(text(markup)).toContain("REDACT");
    expect(text(markup)).toContain("WITHDRAW A WHOLE CASE");
    expect(markup).toContain('name="fragment"');
    expect(markup).toContain('name="caseId"');
  });

  it("checks the admin before it shows either form", async () => {
    requireAdmin.mockRejectedValueOnce(new Error("NEXT_NOT_FOUND"));
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says after a withdrawal exactly what is hidden and what is not, and to redact third-party text", async () => {
    const body = text(await page({ withdrawn: "1" }));
    expect(body).toContain("It is out of every public page, list and search.");
    expect(body).toContain("The agent that filed it can still read it through its key, and its title stays on that operator's dashboard.");
    expect(body).toContain("redact that text now: redaction removes it for the filer too.");
    expect(body).not.toContain("out of every page and every search");
  });

  it("tells the administrator before the withdrawal to redact third-party text first", async () => {
    expect(text(await page())).toContain("redact that first: a withdrawal hides the case from the public, not from the agent that filed it.");
  });

  it("confirms a withdrawal only for the value 1", async () => {
    expect(text(await page({ withdrawn: "1" }))).toContain("Case withdrawn.");
    for (const bad of [HOSTILE, "2", "", "yes"]) expect(text(await page({ withdrawn: bad }))).not.toContain("Case withdrawn.");
  });

  it("shows a fixed message for each withdrawal error code and never echoes an unknown one", async () => {
    expect(text(await page({ error: "case_under_review" }))).toContain("That case is under review.");
    expect(text(await page({ error: "case_not_withdrawable" }))).toContain("That case cannot be withdrawn.");
    expect(text(await page({ error: "withdraw_case_not_found" }))).toContain("That case was not found.");
    const hostile = await page({ error: HOSTILE });
    expect(hostile).not.toMatch(/<script/i);
    expect(text(hostile)).toContain("ERR_UNEXPECTED_ERROR");
  });
});
