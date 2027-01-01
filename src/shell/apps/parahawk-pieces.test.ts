import { describe, expect, it } from "vitest";
import { workWords, type PoolHeadline } from "./parahawk-pieces";

const T = 1e12;
const say = (totalDiff: number | null, thisBlock: number | null, status: PoolHeadline["stake"]["status"] = "ok", whose: "your" | "their" = "your") =>
  workWords({ work: { totalDiff, thisBlock }, stake: { sats: 0, usd: 0, pct: 0, status } }, whose);

describe("the Total work tile", () => {
  it("says the total, and how much of it was done on this block", () => {
    expect(say(6.076 * T, 1)).toEqual({ value: "6.08T", note: "all of it on this block" });
    expect(say(46.76 * T, 29.8 / 44.1)).toEqual({ value: "46.76T", note: "68% of it on this block" });
    expect(say(25 * T, 0)).toEqual({ value: "25.00T", note: "none of it on this block" });
  });

  it("never rounds a part up to all of it, or down to nothing", () => {
    expect(say(40 * T, 0.9996)!.note).toBe("over 99% of it on this block");
    expect(say(40 * T, 0.0002)!.note).toBe("under 1% of it on this block");
  });

  it("shows a home miner's first shares", () => {
    expect(say(12_345_678, 1)!.value).toBe("12.35M");
    expect(say(0, null)).toEqual({ value: "0", note: "no work yet" });
  });

  it("claims no split it doesn't have", () => {
    expect(say(6 * T, null)).toEqual({ value: "6.00T", note: "this block's part isn't in yet" });
    expect(say(null, null, "unknown")!.value).toBe("–");
  });

  it("keeps a private wallet's work off someone else's screen, but not its own", () => {
    expect(say(6 * T, null, "private", "their")).toEqual({ value: "hidden", note: "private on Parasite" });
    expect(say(6 * T, null, "private", "your")).toEqual({ value: "6.00T", note: "private on Parasite" });
  });

  it("is left out of an answer that doesn't have it", () => {
    expect(workWords({ stake: { sats: 0, usd: 0, pct: 0, status: "ok" } }, "your")).toBeNull();
  });
});
