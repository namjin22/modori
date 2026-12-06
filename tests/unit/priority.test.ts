import { describe, expect, it } from "vitest";

import { priorityQueue, rankableTodos, rankedIds } from "@/lib/priority";

const todo = (id: string, priority: number | null, done = false) => ({ id, priority, done });

describe("priorityQueue(할 차례)", () => {
  it("순위를 정한 일이 순위 순으로 먼저, 안 정한 일은 받은 순서대로 뒤에 온다", () => {
    const queue = priorityQueue([todo("a", null), todo("b", 2), todo("c", null), todo("d", 1)]);
    expect(queue.map((item) => item.id)).toEqual(["d", "b", "a", "c"]);
  });

  it("끝낸 일은 순위가 있어도 빠진다", () => {
    const queue = priorityQueue([todo("a", 1, true), todo("b", 2), todo("c", null, true), todo("d", null)]);
    expect(queue.map((item) => item.id)).toEqual(["b", "d"]);
  });

  it("순위가 같으면 받은 순서를 지킨다", () => {
    const queue = priorityQueue([todo("a", 1), todo("b", 1), todo("c", 1)]);
    expect(queue.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("모두 끝냈으면 비어 있다", () => {
    expect(priorityQueue([todo("a", 1, true), todo("b", null, true)])).toEqual([]);
  });
});

describe("rankedIds(순서 목록)", () => {
  it("순위를 정한 일만 순위 순으로, 끝낸 일도 자리를 지킨다", () => {
    expect(rankedIds([todo("a", 3), todo("b", null), todo("c", 1, true), todo("d", 2)])).toEqual(["c", "d", "a"]);
  });
});

describe("rankableTodos(순위를 매길 수 있는 일)", () => {
  it("같은 날 큰 할 일 밑의 세부 할 일은 빼고, 큰 할 일이 이 날에 없는 세부 할 일은 남긴다", () => {
    const rows = [
      { id: "parent", parentId: null },
      { id: "child", parentId: "parent" },
      { id: "orphan", parentId: "elsewhere" },
      { id: "plain" },
    ];
    expect(rankableTodos(rows).map((row) => row.id)).toEqual(["parent", "orphan", "plain"]);
  });
});
