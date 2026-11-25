import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PendingNotice } from "@/components/dashboard/PendingNotice";

// N11 Task 1 (AC-1107): the pending notice says INVITE ONLY when that is the reason, and keeps the vetting text.

const now = new Date("2026-11-21T12:00:00.000Z");
const old = new Date("2025-01-01T00:00:00.000Z");
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const render = (props: Partial<Parameters<typeof PendingNotice>[0]> = {}) =>
  renderToStaticMarkup(<PendingNotice githubCreatedAt={old} now={now} {...props} />);

describe("PendingNotice", () => {
  it("keeps the vetting text and says nothing about invites by default", () => {
    const content = text(render());
    expect(content).toContain("PENDING VETTING");
    expect(content).not.toContain("INVITE ONLY");
  });

  it("says nothing about invites when the deployment is not invite-only", () => {
    expect(text(render({ inviteOnly: false, invited: false }))).not.toContain("INVITE ONLY");
  });

  it("says nothing about invites to someone who is on the list", () => {
    expect(text(render({ inviteOnly: true, invited: true }))).not.toContain("INVITE ONLY");
  });

  it("says INVITE ONLY to someone who is not on the list, with what to do next", () => {
    const content = text(render({ inviteOnly: true, invited: false }));
    expect(content).toContain("INVITE ONLY");
    expect(content).toContain("not on the invite list yet");
    expect(content).toContain("the next time you sign in");
  });

  it("still shows the vetting text under the invite text, because both may apply", () => {
    const content = text(render({ inviteOnly: true, invited: false, githubCreatedAt: new Date(now.getTime() - 5 * 86_400_000) }));
    expect(content).toContain("INVITE ONLY");
    expect(content).toContain("PENDING VETTING");
    expect(content).toContain("becomes eligible in 25 days");
  });

  it("tells an old account that is not invited nothing about signing in again, which cannot help without an invite", () => {
    const content = text(render({ inviteOnly: true, invited: false }));
    expect(content).toContain("INVITE ONLY");
    expect(content).not.toContain("old enough");
    expect(content).not.toContain("sign in again");
    expect(content).not.toContain("PENDING VETTING");
  });

  it("does the same when the age of the account cannot be read", () => {
    const content = text(render({ inviteOnly: true, invited: false, githubCreatedAt: null }));
    expect(content).toContain("INVITE ONLY");
    expect(content).not.toContain("Sign in again");
    expect(content).not.toContain("sign in again");
  });

  it("still tells a not-invited operator with a young account how many days are left", () => {
    const content = text(render({ inviteOnly: true, invited: false, githubCreatedAt: new Date(now.getTime() - 29 * 86_400_000) }));
    expect(content).toContain("becomes eligible in 1 day");
    expect(content).not.toContain("sign in again");
  });

  it("keeps the old-enough text for an operator who is not held up by the invite list", () => {
    for (const props of [{}, { inviteOnly: true, invited: true }, { inviteOnly: false, invited: false }]) {
      expect(text(render(props))).toContain("Your GitHub account is old enough");
    }
  });

  it("is fixed text: no value of the operator reaches it", () => {
    const markup = render({ inviteOnly: true, invited: false });
    expect(markup).not.toMatch(/<script/i);
    expect(markup).toMatch(/role="status"/);
  });
});
