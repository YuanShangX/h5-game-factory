import { describe, expect, it } from "vitest";
import { canArchiveBatch, isDevelopmentComplete, nextReviewTask, recoverExpiredTask, recoverInterruptedReview } from "../src/batch-supervisor-state.js";

const developedAt = new Date("2026-11-07T00:00:00.000Z");

describe("batch supervisor state", () => {
  it("does not start unified review until the exact target is fully developed", () => {
    const complete = Array.from({ length: 20 }, (_, index) => ({ gameNumber: index + 1, status: "READY_FOR_REVIEW", developedAt }));
    expect(isDevelopmentComplete(20, complete.slice(0, 19))).toBe(false);
    expect(isDevelopmentComplete(20, complete)).toBe(true);
    expect(isDevelopmentComplete(20, [...complete, { gameNumber: 21, status: "READY_FOR_REVIEW", developedAt }])).toBe(false);
    expect(isDevelopmentComplete(20, [{ ...complete[0]!, status: "DEVELOPING" }, ...complete.slice(1)])).toBe(false);
    expect(isDevelopmentComplete(20, [{ ...complete[0]!, developedAt: null }, ...complete.slice(1)])).toBe(false);
  });

  it("reviews tasks in stable game order and resumes interrupted audit or repair without re-development", () => {
    const tasks = [
      { gameNumber: 3, status: "PASSED", developedAt },
      { gameNumber: 2, status: "REPAIRING", developedAt },
      { gameNumber: 1, status: "READY_FOR_REVIEW", developedAt },
    ];
    expect(nextReviewTask(tasks)?.gameNumber).toBe(1);
    expect(recoverInterruptedReview("AUDITING")).toBe("READY_FOR_REVIEW");
    expect(recoverInterruptedReview("REPAIRING")).toBe("READY_FOR_REVIEW");
    expect(recoverInterruptedReview("PASSED")).toBe("PASSED");
  });

  it("recovers expired execution to its last durable workflow phase", () => {
    expect(recoverExpiredTask("DEVELOPING", false)).toBe("QUEUED");
    expect(recoverExpiredTask("ASSET_GENERATION", false)).toBe("QUEUED");
    expect(recoverExpiredTask("BUILDING", false)).toBe("QUEUED");
    expect(recoverExpiredTask("AUDITING", true)).toBe("READY_FOR_REVIEW");
    expect(recoverExpiredTask("REPAIRING", true)).toBe("READY_FOR_REVIEW");
    expect(recoverExpiredTask("PASSED", true)).toBe("PASSED");
    expect(recoverExpiredTask("DEVELOPING", true)).toBe("DEVELOPING");
  });

  it("only permits batch archive when the exact target count has passed", () => {
    const passed = Array.from({ length: 20 }, () => ({ status: "PASSED" }));
    expect(canArchiveBatch(20, passed.slice(0, 19))).toBe(false);
    expect(canArchiveBatch(20, [...passed.slice(0, 19), { status: "NEEDS_ATTENTION" }])).toBe(false);
    expect(canArchiveBatch(20, passed)).toBe(true);
  });
});
