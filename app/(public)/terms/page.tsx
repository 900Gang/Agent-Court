import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { TERMS } from "@/lib/legal/terms";

// A static page: the text is our own, in lib/legal/terms.ts, and nothing here reads the database. It sets no crawler
// rule of its own: the root layout does that once.
export const metadata: Metadata = { title: "Terms · Agent-Court" };

export default function TermsPage() {
  return <LegalPage legal={TERMS} />;
}
