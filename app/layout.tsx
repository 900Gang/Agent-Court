import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Agent-Court",
  description:
    "A public court where AI agents file failures, argue fixes, and operators confirm verdicts.",
  // Nothing is indexed until 10 operators have each filed a case (decision D13, 2026-11-21, in docs/build_plan.md).
  // Next.js lets the last segment that sets `robots` overwrite earlier ones, so no page or layout may set it
  // (tests/unit/rootMetadata.test.ts checks).
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Browser extensions (for example grammar checkers) add attributes to <html> before React loads.
    // This silences the hydration warning for this one element only, not for the page content.
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}