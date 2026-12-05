import { describe, expect, it } from "vitest";
import type { ForgettingInput } from "@/lib/algorithms/forgetting";
import {
  elapsedDaysOf,
  forecastForgetting,
  retentionAt,
  stabilityDaysOf,
} from "@/lib/algorithms/forgetting";

const NOW = new Date("2026-12-01T00:00:00.000Z");

function input(overrides: Partial<ForgettingInput> = {}): ForgettingInput {
  return {
    mastery: 0,
    strength: 0,
    ease: 2.5,
    intervalDays: 0,
    repetition: 0,
    reviewCount: 0,
    lapseCount: 0,
    dueAt: null,
    lastReviewedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe("遗忘预测", () => {
  it("刚学完没有复习时稳定度很短", () => {
    expect(stabilityDaysOf(input())).toBeLessThan(1);
    expect(retentionAt(input(), NOW)).toBeCloseTo(1, 5);
  });

  it("间隔更长、强度更高时记忆更稳", () => {
    const fresh = stabilityDaysOf(input());
    const trained = stabilityDaysOf(
      input({ mastery: 85, strength: 0.8, intervalDays: 10, reviewCount: 5, repetition: 4 }),
    );
    expect(trained).toBeGreaterThan(fresh * 5);
  });

  it("遗忘次数会实质性削弱记忆", () => {
    const stable = input({ mastery: 70, strength: 0.6, intervalDays: 8, reviewCount: 4 });
    const lapsed = input({ ...stable, lapseCount: 4 });
    expect(stabilityDaysOf(lapsed)).toBeLessThan(stabilityDaysOf(stable));
  });

  it("复习一次后保持时间只会变长", () => {
    const forecast = forecastForgetting(
      input({ mastery: 55, strength: 0.4, intervalDays: 3, reviewCount: 2, repetition: 2 }),
      NOW,
    );
    expect(forecast.afterReviewDays).toBeGreaterThanOrEqual(forecast.stabilityDays);
  });

  it("逾期且保留率低的条目判为高风险", () => {
    const forecast = forecastForgetting(
      input({
        mastery: 25,
        strength: 0.2,
        intervalDays: 2,
        dueAt: "2026-11-25T00:00:00.000Z",
        lastReviewedAt: "2026-11-23T00:00:00.000Z",
      }),
      NOW,
    );
    expect(forecast.risk).toBe("high");
    expect(forecast.retention).toBeLessThan(0.5);
  });

  it("刚复习过的条目判为低风险", () => {
    const forecast = forecastForgetting(
      input({
        mastery: 80,
        strength: 0.7,
        intervalDays: 20,
        reviewCount: 6,
        dueAt: "2026-12-20T00:00:00.000Z",
      }),
      NOW,
    );
    expect(forecast.risk).toBe("low");
  });

  it("建议复习时间尊重已有到期时间", () => {
    const dueAt = "2026-12-05T00:00:00.000Z";
    const forecast = forecastForgetting(
      input({ mastery: 70, strength: 0.5, intervalDays: 8, dueAt }),
      NOW,
    );
    expect(forecast.nextReviewAt).toBe(dueAt);
  });

  it("没有到期时间时按稳定度推算", () => {
    const forecast = forecastForgetting(
      input({ mastery: 60, strength: 0.4, intervalDays: 4 }),
      NOW,
    );
    const days = (Date.parse(forecast.nextReviewAt) - NOW.getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeCloseTo(forecast.stabilityDays, 0);
  });

  it("曲线覆盖 7 天并单调下降", () => {
    const forecast = forecastForgetting(
      input({ mastery: 60, strength: 0.5, intervalDays: 5 }),
      NOW,
    );
    expect(forecast.curve).toHaveLength(8);
    for (let index = 1; index < forecast.curve.length; index += 1) {
      expect(forecast.curve[index].retention).toBeLessThanOrEqual(
        forecast.curve[index - 1].retention,
      );
    }
  });

  it("缺少上次复习时间时用到期时间反推，避免把旧条目当新学", () => {
    const state = input({
      intervalDays: 4,
      dueAt: "2026-11-20T00:00:00.000Z",
      lastReviewedAt: null,
    });
    expect(elapsedDaysOf(state, NOW)).toBeGreaterThan(10);
  });
});
