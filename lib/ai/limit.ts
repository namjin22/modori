import { dateIn, formatKST } from "@/lib/date";
import { AI_LIMITS } from "@/lib/ai/plan";
import { take, type RateRule } from "@/lib/rate-limit";

/**
 * AI 도우미의 사용 한도. 두 겹이다: 짧은 시간에 몰리지 않게(토큰 버킷)와 하루 총량(그 사람 시간대의 하루).
 * 무료 한도는 계정 전체의 일일 한도를 모두가 나눠 쓰므로, 한 사람이 다 쓰지 못하게 막는다.
 * 서버가 한 대·프로세스 하나라 메모리에 센다(lib/rate-limit.ts와 같다). 재시작하면 비워진다.
 */
const BURST_RULE: RateRule = { capacity: 5, refillPerSecond: 1 / 12 };

const perDay = new Map<string, { day: string; count: number }>();

// 하루 총량은 그 사람 시간대의 날짜로 세므로, 시간대를 바꾸면 날짜 글자가 달라져 0으로 돌아간다. 시간대를 번갈아 바꾸며
// 하루 한도를 피하지 못하게, 시간대와 상관없이 지난 24시간의 총량도 센다. 날이 바뀌는 순간 몰아 쓰는 사람이 막히지 않게 하루 한도의 두 배다.
const ROLLING_MS = 24 * 60 * 60 * 1000;
const ROLLING_MAX = AI_LIMITS.perDay * 2;
const recent = new Map<string, number[]>();

export type AiLimit = { ok: true } | { ok: false; reason: "burst" | "day"; retryAfter?: number };

export function takeAiChat(userId: string, timezone: string, now = new Date()): AiLimit {
  const today = formatKST(dateIn(now, timezone));
  const used = perDay.get(userId);
  const count = used && used.day === today ? used.count : 0;
  if (count >= AI_LIMITS.perDay) return { ok: false, reason: "day" };

  const times = (recent.get(userId) ?? []).filter((at) => now.getTime() - at < ROLLING_MS);
  if (times.length >= ROLLING_MAX) {
    recent.set(userId, times);
    return { ok: false, reason: "day" };
  }

  const burst = take(`ai-chat:${userId}`, BURST_RULE, now.getTime());
  if (!burst.ok) return { ok: false, reason: "burst", retryAfter: burst.retryAfter };

  perDay.set(userId, { day: today, count: count + 1 });
  recent.set(userId, [...times, now.getTime()]);
  // 어제 것이 쌓이지 않게 가끔 비운다.
  if (perDay.size > 5000) for (const [id, entry] of perDay) if (entry.day !== today) perDay.delete(id);
  if (recent.size > 5000) for (const [id, list] of recent) if (list.every((at) => now.getTime() - at >= ROLLING_MS)) recent.delete(id);
  return { ok: true };
}

/** 시험용. */
export function resetAiLimits() {
  perDay.clear();
  recent.clear();
}
