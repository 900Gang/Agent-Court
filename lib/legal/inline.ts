export type InlinePart =
  | { kind: "text" | "code" | "bold"; text: string }
  | { kind: "link"; text: string; href: string };

const TOKEN = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
// A link is only built for these two kinds of address. Anything else stays as the plain label.
const SAFE_LINK = /^(?:https:\/\/|mailto:)/;

/** Splits one string of legal text into plain text, code, bold and links. */
export function splitLegalInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ kind: "text", text: text.slice(last, index) });
    if (match[1] !== undefined) parts.push({ kind: "code", text: match[1] });
    else if (match[2] !== undefined) parts.push({ kind: "bold", text: match[2] });
    else if (SAFE_LINK.test(match[4])) parts.push({ kind: "link", text: match[3], href: match[4] });
    else parts.push({ kind: "text", text: match[3] });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

/** The text a reader sees, with the marks and the link addresses removed. */
export function plainLegalText(text: string): string {
  return splitLegalInline(text)
    .map((part) => part.text)
    .join("");
}
