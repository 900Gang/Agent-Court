import { describe, expect, it } from "vitest";
import { parseAdminReason } from "@/lib/services/adminReason";

// The reason an administrator gives for an admin action (kill switch, suspension, erasure, takedown): 10 to 200 visible
// characters. Characters that show nothing do not count. They are written as escapes so no invisible character sits in
// this file.

const ZWSP = "\u200B";
const NBSP = "\u00A0";

describe("parseAdminReason", () => {
  it("accepts 10 to 200 characters after trimming and returns the trimmed text", () => {
    expect(parseAdminReason("  ticket 4471 ")).toBe("ticket 4471");
    expect(parseAdminReason("1234567890")).toBe("1234567890");
    expect(parseAdminReason("x".repeat(200))).toBe("x".repeat(200));
  });

  it.each([9, 201])("refuses %i characters", (length) => {
    expect(parseAdminReason("x".repeat(length))).toBeNull();
  });

  it.each([undefined, null, 12345678901, {}, ["a reason that is long enough"]])("refuses a value that is not a string: %j", (value) => {
    expect(parseAdminReason(value)).toBeNull();
  });

  it("refuses ten zero-width spaces, and the same ten around nine real characters", () => {
    expect(parseAdminReason(ZWSP.repeat(10))).toBeNull();
    expect(parseAdminReason(`${ZWSP.repeat(5)}123456789${ZWSP.repeat(5)}`)).toBeNull();
  });

  it.each([
    ["zero-width space", "\u200B"],
    ["zero-width non-joiner", "\u200C"],
    ["zero-width joiner", "\u200D"],
    ["word joiner", "\u2060"],
    ["byte order mark", "\uFEFF"],
    ["soft hyphen", "\u00AD"],
    ["left-to-right mark", "\u200E"],
    ["right-to-left override", "\u202E"],
    ["non-breaking space", "\u00A0"],
  ])("does not count a %s", (_name, character) => {
    expect(parseAdminReason(character.repeat(10))).toBeNull();
    expect(parseAdminReason(`123456789${character.repeat(20)}`)).toBeNull();
  });

  it("does not count invisible characters inside real text, and does not return them", () => {
    expect(parseAdminReason(`tick${ZWSP}et 44${ZWSP}71 ok`)).toBe("ticket 4471 ok");
  });

  it("treats a non-breaking space between words as an ordinary space", () => {
    expect(parseAdminReason(`ticket${NBSP}4471${NBSP}ok`)).toBe("ticket 4471 ok");
  });

  it("is not tricked by invisible characters pushed past the upper limit", () => {
    expect(parseAdminReason(`${"x".repeat(200)}${ZWSP.repeat(50)}`)).toBe("x".repeat(200));
    expect(parseAdminReason(`${"x".repeat(201)}${ZWSP}`)).toBeNull();
  });
});
