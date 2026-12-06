import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Telefonla kayitli (e-postasiz) misafir de tek seferlik olaylarda push alir.
 * Push e-postanin yaninda gidiyordu ve cagiranlar e-posta yoksa yontemi hic
 * cagirmiyordu (2026-11-18).
 */
describe("e-postasiz misafire push", () => {
  it.each([
    // Check-in/check-out push'u artik serviste (`notifyGuestOfHandover`); davranis
    // `handover-notify-audit.test.ts` icinde gercek cagriyla olculuyor.
    ["src/services/booking/partner-review.ts", "approved"],
    ["src/services/booking/partner-review.ts", "cancelled"],
    ["src/services/booking/bag-revision.ts", "bagRevision"],
  ])("%s -> %s", (file, event) => {
    const src = readFileSync(file, "utf-8");
    expect(src).toMatch(new RegExp(`pushGuestOnly\\([^)]*["']${event}["']`));
  });
});
