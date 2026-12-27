// @vitest-environment node
import { expect, it } from "vitest";
import { checkActivityIdentity } from "../activityIdentity";

const start = "2026-12-01T01:00:00";
function check(local: string, timeZone?: string, gmt = start, listed = gmt) {
  return checkActivityIdentity({ startTimeGMT: gmt + ".000", startTimeLocal: local + ".000", timeZone },
    Date.parse(listed + "Z"));
}
it.each([
  [start, "2026-12-01T10:00:00", "Asia/Tokyo"],
  [start, "2026-11-30T17:00:00", "America/Los_Angeles"],
  [start, "2026-12-01T06:45:00", "Asia/Kathmandu"],
  ["2026-11-01T05:30:00", "2026-11-01T01:30:00", "America/New_York"],
  ["2026-11-01T06:30:00", "2026-11-01T01:30:00", "America/New_York"],
])("checks %s against %s in %s independently of the host", (gmt, local, zone) => {
  expect(check(local, zone, gmt)).toEqual({ state: "match", local: {
    sourceDate: local.slice(0, 10), sourceTime: local.slice(11), sourceTimeZone: zone,
  } });
});
it.each([undefined, "Unknown/City", "America/New_York"])("omits inconsistent zone %s", zone => {
  expect(check("2026-12-01T10:00:00", zone)).toEqual({ state: "match", local: {
    sourceDate: "2026-12-01", sourceTime: "10:00:00",
  } });
});
it.each(["2026-12-01T01:07:00", "2026-12-01T16:00:00"])("refuses offset %s", local => {
  expect(check(local)).toEqual({ state: "mismatch", field: "offset" });
});
it("requires the exact UTC start", () => {
  expect(check(start, "UTC", start, "2026-12-01T01:00:01")).toEqual({ state: "mismatch", field: "start" });
});
