import { describe, expect, it } from "vitest";
import { pollUntil } from "../src/lib/poll.js";

describe("pollUntil", () => {
  it("returns immediately when already done", async () => {
    let calls = 0;
    const result = await pollUntil(
      { done: true },
      async () => {
        calls++;
        return { done: true };
      },
      (v) => v.done,
      { intervalMs: 1, timeoutMs: 1000 },
    );
    expect(result.done).toBe(true);
    expect(calls).toBe(0);
  });

  it("polls until the predicate is satisfied", async () => {
    let n = 0;
    const result = await pollUntil(
      { n: 0 },
      async () => ({ n: ++n }),
      (v) => v.n >= 3,
      { intervalMs: 1, timeoutMs: 1000 },
    );
    expect(result.n).toBe(3);
  });

  it("throws on timeout", async () => {
    await expect(
      pollUntil(
        { done: false },
        async () => ({ done: false }),
        (v) => v.done,
        {
          intervalMs: 1,
          timeoutMs: 5,
          label: "test op",
        },
      ),
    ).rejects.toThrow(/test op timed out/);
  });
});
