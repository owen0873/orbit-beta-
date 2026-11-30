import { dateShort, money, percent, signedPercent, timeAgo, toMinor } from "../src/lib/format";
import { daysIn, defaultInterval, resolveRange } from "../src/lib/dates";

describe("format", () => {
  it("formats minor units per currency", () => {
    expect(money(12345, "usd")).toBe("$123.45");
    expect(money(1500, "jpy")).toBe("¥1,500"); // zero-decimal currency
    expect(money(null, "usd")).toBe("—");
    expect(money(1234567, "usd", { compact: true })).toBe("$12.3K");
  });
  it("parses typed amounts to minor units without float error", () => {
    expect(toMinor("12.50", "usd")).toBe(1250);
    expect(toMinor("0.1", "usd")).toBe(10);
    expect(toMinor("1,200", "usd")).toBe(120000);
    expect(toMinor("12.345", "usd")).toBeNull();
    expect(toMinor("abc", "usd")).toBeNull();
    expect(toMinor("500", "jpy")).toBe(500);
  });
  it("shows an em dash, never a fake zero, when there is no baseline", () => {
    expect(percent(null)).toBe("—");
    expect(signedPercent(null)).toBe("—");
    expect(signedPercent(12.34)).toBe("+12.3%");
  });
  it("formats dates in UTC", () => {
    expect(dateShort("2026-11-30")).toBe("Nov 30");
    expect(timeAgo(null)).toBe("never");
    expect(timeAgo("2026-11-30T10:00:00Z", Date.parse("2026-11-30T12:30:00Z"))).toBe("2h ago");
  });
});

describe("dates", () => {
  const now = new Date("2026-11-30T15:00:00Z");
  it("resolves presets in UTC, inclusive", () => {
    expect(resolveRange("7d", now)).toEqual({ from: "2026-11-24", to: "2026-11-30" });
    expect(resolveRange("30d", now)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(resolveRange("lastmonth", now)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(resolveRange("ytd", now)).toEqual({ from: "2026-01-01", to: "2026-11-30" });
    expect(resolveRange("12m", now)).toEqual({ from: "2025-12-01", to: "2026-11-30" });
  });
  it("picks a readable bucket size", () => {
    expect(daysIn("2026-11-01", "2026-11-30")).toBe(30);
    expect(defaultInterval("2026-11-01", "2026-11-30")).toBe("day");
    expect(defaultInterval("2026-08-01", "2026-11-30")).toBe("week");
    expect(defaultInterval("2025-12-01", "2026-11-30")).toBe("month");
  });
});
