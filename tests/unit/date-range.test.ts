import { describe, expect, it } from "vitest";

import { isWithinDays, parseKSTDate } from "@/lib/date";
import { LIMITS } from "@/lib/limits";

describe("isWithinDays(주소로 받은 날짜의 범위)", () => {
  const today = parseKSTDate("2026-11-28");

  it("기준일 앞뒤 경계(10년)까지는 받는다", () => {
    expect(isWithinDays(today, today, LIMITS.todoDays)).toBe(true);
    expect(isWithinDays(parseKSTDate("2036-11-25"), today, LIMITS.todoDays)).toBe(true);
    expect(isWithinDays(parseKSTDate("2016-12-01"), today, LIMITS.todoDays)).toBe(true);
  });

  it("경계 바로 밖과 연도 끝값은 거른다", () => {
    expect(isWithinDays(parseKSTDate("2036-11-26"), today, LIMITS.todoDays)).toBe(false);
    expect(isWithinDays(parseKSTDate("0100-01-01"), today, LIMITS.todoDays)).toBe(false);
    expect(isWithinDays(parseKSTDate("9999-12-31"), today, LIMITS.todoDays)).toBe(false);
  });
});
