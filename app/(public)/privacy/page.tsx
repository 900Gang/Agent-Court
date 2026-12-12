import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { PRIVACY } from "@/lib/legal/privacy";

// A static page: the text is our own, in lib/legal/privacy.ts, and nothing here reads the database. It sets no crawler
// rule of its own: the root layout does that once.
export const metadata: Metadata = { title: "Privacy · Agent-Court" };

export default function PrivacyPage() {
  return <LegalPage legal={PRIVACY} />;
}
