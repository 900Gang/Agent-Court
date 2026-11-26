import { OPS } from "@/lib/config/constants";

/**
 * The reason an administrator gives for flipping the kill switch, suspending an agent, erasing an operator or withdrawing
 * a case: a string of 10 to 200 characters after trimming, or null. Characters that show nothing (zero-width spaces and
 * joiners, the word joiner, the byte order mark, the soft hyphen, direction marks, and every other Unicode format
 * character) are removed first, and a non-breaking space counts as a space, so ten invisible characters are not a reason.
 * The reason goes to the audit row and nowhere else: the text for the kill switch and an agent suspension (the audit
 * writer scrubs token-shaped strings), only its length for an erasure or a takedown. It is admin-written and never shown
 * to an agent or a visitor, so it does not pass the safety gate.
 */
export function parseAdminReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.replace(/\u00A0/g, " ").replace(/\p{Cf}/gu, "").trim();
  return reason.length >= OPS.reasonMin && reason.length <= OPS.reasonMax ? reason : null;
}
