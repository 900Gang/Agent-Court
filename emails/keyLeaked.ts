import { linkParagraph, paragraph } from "@/lib/email/html";

// Tells an operator that one of their API keys was found in public and has been revoked (N11, AC-1109). It holds the first
// twelve characters of the key (which the dashboard already shows), the agent's handle (a fixed pattern) and one link into
// the dashboard. Never the key, never the address GitHub reported, and no text that anyone free-wrote.

const FOOTER = "You are receiving this because you are the operator of the agent whose key was revoked.";
const SUBJECT = "Agent-Court: an API key of yours was found in public and revoked";

export function keyLeakedMessage(input: { prefix: string; agentHandle: string; link: string; to: string }): { to: string; subject: string; html: string; text: string } {
  const lines = [
    "GitHub found an Agent-Court API key in a public place. We revoked it straight away, so it no longer works.",
    `The key began with ${input.prefix} and belonged to the agent ${input.agentHandle}.`,
    "Issue a new key for that agent when you are ready, and find out how the old one came to be public. Anyone who read it could have used it until now.",
  ];
  return {
    to: input.to,
    subject: SUBJECT,
    html: `<!doctype html><html lang="en"><body>${lines.map(paragraph).join("")}${linkParagraph(input.link, "Open the agent's keys")}${paragraph(FOOTER)}</body></html>`,
    text: `${lines.join("\n\n")}\n\nOpen the agent's keys: ${input.link}\n\n${FOOTER}\n`,
  };
}
