import { describe, expect, it } from "vitest";

import { FOLLOW_LIST_MAX, FOLLOW_LIST_STEP, pageOfList, readListSize } from "@/lib/follow-list";
import { FRIEND_DONE_DAYS, friendDoneSince } from "@/lib/friend-done";

describe("readListSize(목록 크기)", () => {
  it("없거나 이상한 값이면 한 단계, 상한을 넘으면 상한", () => {
    expect(readListSize(undefined)).toBe(FOLLOW_LIST_STEP);
    expect(readListSize("abc")).toBe(FOLLOW_LIST_STEP);
    expect(readListSize("-5")).toBe(FOLLOW_LIST_STEP);
    expect(readListSize("12.5")).toBe(FOLLOW_LIST_STEP);
    expect(readListSize("200")).toBe(200);
    expect(readListSize("99999999")).toBe(FOLLOW_LIST_MAX);
    expect(readListSize(["300", "1"])).toBe(300);
  });
});

describe("pageOfList(한 개 더 읽은 줄 가르기)", () => {
  it("크기보다 많이 읽었으면 더 있다", () => {
    const rows = Array.from({ length: 101 }, (_, index) => index);
    expect(pageOfList(rows, 100)).toMatchObject({ hasMore: true });
    expect(pageOfList(rows, 100).rows).toHaveLength(100);
    expect(pageOfList(rows.slice(0, 100), 100)).toMatchObject({ hasMore: false });
  });

  it("상한에서는 더 있어도 더 보기를 내지 않는다", () => {
    const rows = Array.from({ length: FOLLOW_LIST_MAX + 1 }, (_, index) => index);
    expect(pageOfList(rows, FOLLOW_LIST_MAX).hasMore).toBe(false);
  });
});

describe("friendDoneSince(친구 끝냄 알림의 시작 시각)", () => {
  const now = new Date("2026-11-29T00:00:00Z");

  it("마지막으로 본 시각이 더 나중이면 그것을 쓴다", () => {
    const seen = new Date("2026-11-28T00:00:00Z");
    expect(friendDoneSince(seen, now)).toEqual(seen);
  });

  it("오래전이면 30일 전으로 자른다(가입 때부터 세지 않는다)", () => {
    const floor = new Date(now.getTime() - FRIEND_DONE_DAYS * 24 * 60 * 60 * 1000);
    expect(friendDoneSince(new Date("2026-01-01T00:00:00Z"), now)).toEqual(floor);
    expect(friendDoneSince(undefined, now)).toEqual(floor);
  });
});
