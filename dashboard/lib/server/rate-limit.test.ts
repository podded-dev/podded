import { describe, expect, it } from "vitest";

import { DEFAULT_LIMIT, DEFAULT_WINDOW_MS, createMemoryRateLimiter } from "./rate-limit";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("createMemoryRateLimiter", () => {
  it("defaults to 60 requests per minute", () => {
    expect(DEFAULT_LIMIT).toBe(60);
    expect(DEFAULT_WINDOW_MS).toBe(60_000);
  });

  it("allows the limit, then refuses the next request", () => {
    const limiter = createMemoryRateLimiter({ now: clock().now });
    for (let i = 0; i < 60; i++) expect(limiter.check("k").allowed).toBe(true);
    const refused = limiter.check("k");
    expect(refused.allowed).toBe(false);
    expect(refused.remaining).toBe(0);
  });

  it("counts down what is left", () => {
    const limiter = createMemoryRateLimiter({ limit: 3, now: clock().now });
    expect(limiter.check("k").remaining).toBe(2);
    expect(limiter.check("k").remaining).toBe(1);
    expect(limiter.check("k").remaining).toBe(0);
  });

  it("keeps keys apart", () => {
    const limiter = createMemoryRateLimiter({ limit: 1, now: clock().now });
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(false);
    expect(limiter.check("b").allowed).toBe(true);
  });

  it("starts a fresh window once the old one is over", () => {
    const time = clock();
    const limiter = createMemoryRateLimiter({ limit: 1, windowMs: 1000, now: time.now });
    expect(limiter.check("k").allowed).toBe(true);
    expect(limiter.check("k").allowed).toBe(false);
    time.advance(999);
    expect(limiter.check("k").allowed).toBe(false);
    time.advance(1);
    expect(limiter.check("k").allowed).toBe(true);
  });

  it("tells a refused caller how long to wait, in whole seconds, at least 1", () => {
    const time = clock();
    const limiter = createMemoryRateLimiter({ limit: 1, windowMs: 60_000, now: time.now });
    limiter.check("k");
    time.advance(20_500);
    expect(limiter.check("k").retryAfterSeconds).toBe(40);
    time.advance(39_400);
    expect(limiter.check("k").retryAfterSeconds).toBe(1);
  });

  it("does not let refused requests extend the window", () => {
    const time = clock();
    const limiter = createMemoryRateLimiter({ limit: 1, windowMs: 1000, now: time.now });
    limiter.check("k");
    for (let i = 0; i < 10; i++) {
      time.advance(90);
      limiter.check("k");
    }
    time.advance(100);
    expect(limiter.check("k").allowed).toBe(true);
  });

  it("forgets finished windows, so memory does not grow with every key ever seen", () => {
    const time = clock();
    const limiter = createMemoryRateLimiter({ windowMs: 1000, now: time.now });
    for (let i = 0; i < 5000; i++) limiter.check(`key-${i}`);
    expect(limiter.size()).toBe(5000);
    time.advance(1001);
    limiter.check("fresh");
    expect(limiter.size()).toBe(1);
  });

  it("caps how many keys it remembers inside one window (a flood of distinct keys)", () => {
    const limiter = createMemoryRateLimiter({ maxKeys: 100, now: clock().now });
    for (let i = 0; i < 1000; i++) limiter.check(`key-${i}`);
    expect(limiter.size()).toBeLessThanOrEqual(100);
  });

  it("does not let a flood of new keys reset the count of a key that is already limited", () => {
    const limiter = createMemoryRateLimiter({ limit: 1, maxKeys: 10, now: clock().now });
    limiter.check("victim");
    expect(limiter.check("victim").allowed).toBe(false);
    for (let i = 0; i < 50; i++) limiter.check(`noise-${i}`);
    expect(limiter.check("victim").allowed).toBe(false);
  });
});
