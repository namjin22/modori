// 할 일 보관함(lib/stash.ts): 다시 꺼낼 날의 범위와, 그날이 된 줄을 그 사람의 시간대로 꺼내는 1분 반복.
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const stashUpdateMany = vi.fn();
const tx = {
  stashedTodo: { findFirst: vi.fn(), deleteMany: vi.fn() },
  todo: { count: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn() },
  routineSkip: { deleteMany: vi.fn() },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stashedTodo: { findMany: (...a: unknown[]) => findMany(...a), updateMany: (...a: unknown[]) => stashUpdateMany(...a) },
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  },
}));

import { isReturnDayOk, releaseDueStash } from "@/lib/stash";

const day = (value: string) => new Date(`${value}T00:00:00Z`);
// 서울은 2026-12-15(화) 01:00, 로스앤젤레스는 아직 2026-12-14(월) 08:00.
const now = new Date("2026-12-14T16:00:00Z");

const item = (overrides: Record<string, unknown> = {}) => ({
  id: "s1",
  userId: "u1",
  returnOn: day("2026-12-15"),
  user: { timezone: "Asia/Seoul" },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  tx.stashedTodo.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    content: "책 반납하기",
    categoryId: null,
    color: null,
    memo: null,
    memoPublic: true,
    children: [],
    category: null,
  }));
  tx.stashedTodo.deleteMany.mockResolvedValue({ count: 1 });
  tx.todo.count.mockResolvedValue(0);
  tx.todo.findFirst.mockResolvedValue({ order: 4 });
});

describe("isReturnDayOk", () => {
  it("다시 꺼낼 날은 그 사람의 내일부터다. 오늘이나 지난 날은 받지 않는다", () => {
    expect(isReturnDayOk(day("2026-12-15"), "Asia/Seoul", now)).toBe(false);
    expect(isReturnDayOk(day("2026-12-16"), "Asia/Seoul", now)).toBe(true);
    // 같은 순간에도 로스앤젤레스는 아직 12/14라 12/15가 내일이다.
    expect(isReturnDayOk(day("2026-12-15"), "America/Los_Angeles", now)).toBe(true);
    expect(isReturnDayOk(day("2026-12-13"), "America/Los_Angeles", now)).toBe(false);
  });

  it("10년(3650일)보다 먼 날은 받지 않는다", () => {
    expect(isReturnDayOk(day("2036-12-12"), "Asia/Seoul", now)).toBe(true);
    expect(isReturnDayOk(day("2036-12-13"), "Asia/Seoul", now)).toBe(false);
  });
});

describe("releaseDueStash", () => {
  it("그 사람의 시간대로 다시 꺼낼 날이 된 줄만, 그 사람의 오늘 맨 아래로 꺼낸다", async () => {
    findMany.mockResolvedValue([
      item({ id: "seoul" }),
      item({ id: "la", userId: "u2", user: { timezone: "America/Los_Angeles" } }),
    ]);
    expect(await releaseDueStash({ now })).toBe(1);
    expect(tx.todo.create).toHaveBeenCalledTimes(1);
    expect(tx.todo.create.mock.calls[0][0].data).toMatchObject({ id: "seoul", userId: "u1", date: day("2026-12-15"), order: 5, content: "책 반납하기" });
  });

  it("다시 꺼낼 날이 지났으면(서버가 꺼져 있던 날) 그날이 아니라 오늘로 꺼낸다", async () => {
    findMany.mockResolvedValue([item({ returnOn: day("2026-12-10") })]);
    await releaseDueStash({ now });
    expect(tx.todo.create.mock.calls[0][0].data.date).toEqual(day("2026-12-15"));
  });

  it("가장 빠른 시간대까지 넣으려고 서울의 내일까지 받아 온다", async () => {
    findMany.mockResolvedValue([]);
    await releaseDueStash({ now, userId: "u1" });
    expect(findMany.mock.calls[0][0].where).toMatchObject({ parentId: null, userId: "u1", returnOn: { lte: day("2026-12-16") } });
  });

  it("오늘이 하루 상한에 차 있으면 꺼내지 않고 다시 꺼낼 날을 내일로 미룬다", async () => {
    findMany.mockResolvedValue([item()]);
    tx.todo.count.mockResolvedValue(150);
    expect(await releaseDueStash({ now })).toBe(0);
    expect(tx.todo.create).not.toHaveBeenCalled();
    expect(stashUpdateMany).toHaveBeenCalledWith({ where: { id: "s1", userId: "u1" }, data: { returnOn: day("2026-12-16") } });
  });

  it("그 사이 다른 쪽이 먼저 꺼냈으면(지울 줄이 없음) 할 일을 만들지 않는다", async () => {
    findMany.mockResolvedValue([item()]);
    tx.stashedTodo.deleteMany.mockResolvedValue({ count: 0 });
    expect(await releaseDueStash({ now })).toBe(0);
    expect(tx.todo.create).not.toHaveBeenCalled();
    expect(stashUpdateMany).not.toHaveBeenCalled();
  });
});
