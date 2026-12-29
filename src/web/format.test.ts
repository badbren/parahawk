import { describe, expect, it } from "vitest";
import { fmtPhd, fmtWork } from "./format.js";

describe("fmtPhd", () => {
  it("keeps small amounts visible and big ones short", () => {
    expect([0, 0.004, 0.05, 0.3, 1.26, 5, 9.5, 58.4, 6_283].map(fmtPhd)).toEqual(
      ["0 PHd", "<0.01 PHd", "0.05 PHd", "0.3 PHd", "1.3 PHd", "5 PHd", "9.5 PHd", "58 PHd", "6.3k PHd"]);
  });
});

describe("fmtWork", () => {
  it("goes down to a home miner's first shares", () => {
    expect([12_345, 12_345_678, 6.07e11, 5.7e12].map(fmtWork)).toEqual(["12,345", "12.35M", "607.00G", "5.70T"]);
  });
});
