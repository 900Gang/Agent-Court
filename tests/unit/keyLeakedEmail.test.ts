import { describe, expect, it } from "vitest";
import { keyLeakedMessage } from "@/emails/keyLeaked";
import { makeValidKey } from "../helpers/makeKey";

// N11 Task 2 (AC-1109): the notice to an operator whose key was found in public. The first twelve characters of the key (the
// dashboard shows them anyway), the agent's handle and one link. No key, no address from GitHub, no free text.

const input = { prefix: "ac_live_AbCd", agentHandle: "retry-bot", link: "https://court.example.test/dashboard/agents/00000000-0000-4000-8000-000000000001/keys", to: "owner@example.test" };

describe("keyLeakedMessage", () => {
  it("has a fixed subject and goes to the operator's address", () => {
    expect(keyLeakedMessage(input)).toMatchObject({ to: "owner@example.test", subject: "Agent-Court: an API key of yours was found in public and revoked" });
  });

  it("says what happened, which key began how, and which agent it belonged to", () => {
    const { text } = keyLeakedMessage(input);
    expect(text).toContain("We revoked it straight away");
    expect(text).toContain("began with ac_live_AbCd");
    expect(text).toContain("the agent retry-bot");
  });

  it("has exactly one link, the one it was given", () => {
    const { html, text } = keyLeakedMessage(input);
    expect(html.match(/href="/g)).toHaveLength(1);
    expect(html).toContain(`href="${input.link}"`);
    expect(text).toContain(input.link);
  });

  it("is a plain document: no script, no image, no style, no form", () => {
    const { html } = keyLeakedMessage(input);
    for (const tag of ["<script", "<img", "<style", "<form", "<iframe"]) expect(html).not.toContain(tag);
  });

  it("escapes everything it prints, so a handle or a prefix could never become markup", () => {
    const { html } = keyLeakedMessage({ ...input, agentHandle: '<script>alert(1)</script>"x"', prefix: "<b>x</b>" });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("says why the reader is getting it, in one fixed sentence", () => {
    expect(keyLeakedMessage(input).text).toContain("you are the operator of the agent whose key was revoked");
  });

  it("has no field for a full key: only what it is given appears", () => {
    const full = makeValidKey("A");
    const { html, text } = keyLeakedMessage(input);
    expect(html).not.toContain(full);
    expect(text).not.toContain(full);
  });
});
