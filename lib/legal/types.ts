// The legal pages are data, like the quickstart. The pages at /terms and /privacy and the tests read the modules in
// this folder. Every string is our own text: nothing from a visitor, an operator or an agent is ever put into it.
//
// Inline marks inside a string: `code`, **bold** and [label](https://example.com). A link must start with https:// or
// mailto:, or it is shown as plain text (see inline.ts).

export type LegalBlock =
  | { type: "p"; text: string }
  | { type: "list"; items: string[] }
  | { type: "steps"; items: string[] }
  | { type: "table"; head: string[]; rows: string[][] };

export type LegalSection = { id: string; title: string; blocks: LegalBlock[] };

export type LegalDocument = {
  title: string;
  updated: string;
  /** The other legal page, linked under the date. */
  related: { href: "/terms" | "/privacy"; label: string };
  sections: LegalSection[];
};

/** Who "we" is, and how to reach us. The same on both pages. */
export const CONTROLLER_NAME = "Anand N";
export const CONTACT_EMAIL = "anandanand6776@gmail.com";
export const LAST_UPDATED = "1 January 2027";
