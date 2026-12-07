import { expect } from "@playwright/test";

import { prisma } from "@/lib/prisma";

import { call, day, makeToken, seedTodo, test, TODAY } from "./mcp-helpers";

// AI 연결로 우선순위 읽기·바꾸기(2026-12-07 운영자 요청, docs/mcp.md): list_todos의 priority, set_todo_priorities(쓰기 토큰부터), 되돌리기,
// get_profile·update_settings의 priorityMode(설정 바꾸기는 모든 권한).

test.afterAll(async () => {
  await prisma.$disconnect();
});

const ranksOf = async (userId: string) =>
  (await prisma.todo.findMany({ where: { userId, priority: { not: null } }, orderBy: { priority: "asc" }, select: { content: true, priority: true } })).map(
    (row) => `${row.priority}:${row.content}`,
  );

test("쓰기 토큰: 오늘 할 일의 순서를 통째로 정하고, 목록에 순위가 보이며, 되돌린다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "WRITE");
  const study = await seedTodo(account.id, TODAY, "공부", { order: 0 });
  const run = await seedTodo(account.id, TODAY, "운동", { order: 1 });
  const laundry = await seedTodo(account.id, TODAY, "빨래", { order: 2 });
  await prisma.todo.update({ where: { id: laundry.id }, data: { priority: 1 } });

  const set = await call(request, token, "set_todo_priorities", { ids: [run.id, study.id] });
  expect(set.failed).toBe(false);
  expect(set.data).toMatchObject({ date: TODAY, ranked: 2, clearedRanks: 1 });
  expect(await ranksOf(account.id)).toEqual(["1:운동", "2:공부"]);

  const listed = await call(request, token, "list_todos", { from: TODAY });
  const byContent = Object.fromEntries((listed.data.todos as { content: string; priority?: number }[]).map((todo) => [todo.content, todo.priority]));
  expect(byContent).toEqual({ 공부: 2, 운동: 1, 빨래: undefined });

  const undone = await call(request, token, "undo_batch", { batchId: set.data.batchId });
  expect(undone.failed).toBe(false);
  expect(await ranksOf(account.id)).toEqual(["1:빨래"]);

  // 빈 목록은 모두 비운다.
  expect((await call(request, token, "set_todo_priorities", { ids: [] })).failed).toBe(false);
  expect(await ranksOf(account.id)).toEqual([]);
});

test("오늘이 아닌 날, 같은 날 큰 할 일 밑의 세부 할 일, 남의 할 일, 겹친 id는 거절하고 아무것도 바꾸지 않는다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "WRITE");
  const parent = await seedTodo(account.id, TODAY, "발표 준비", { order: 0 });
  const child = await prisma.todo.create({ data: { userId: account.id, parentId: parent.id, content: "슬라이드", date: parent.date, order: 1 } });
  const tomorrow = await seedTodo(account.id, day(1), "내일 일");
  await prisma.todo.update({ where: { id: parent.id }, data: { priority: 1 } });

  for (const ids of [[tomorrow.id], [child.id], ["no-such-id"], [parent.id, parent.id]]) {
    const result = await call(request, token, "set_todo_priorities", { ids });
    expect(result.failed, ids.join(",")).toBe(true);
  }
  expect(await ranksOf(account.id)).toEqual(["1:발표 준비"]);

  // 읽기 토큰은 바꿀 수 없다.
  const reader = await makeToken(account.id, "READ");
  expect((await call(request, reader.token, "set_todo_priorities", { ids: [] })).failed).toBe(true);
  expect(await ranksOf(account.id)).toEqual(["1:발표 준비"]);
});

test("모든 권한: '우선순위로 보기'를 get_profile로 읽고 update_settings로 켜고 끈다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "FULL");
  expect((await call(request, token, "get_profile", {})).data.priorityMode).toBe(false);

  const on = await call(request, token, "update_settings", { priorityMode: true });
  expect(on.failed).toBe(false);
  expect(on.data).toMatchObject({ previous: { priorityMode: false }, now: { priorityMode: true } });
  expect((await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).priorityMode).toBe(true);
  expect((await call(request, token, "get_profile", {})).data.priorityMode).toBe(true);

  // 쓰기 토큰은 설정을 못 바꾼다(update_settings는 모든 권한 도구).
  const writer = await makeToken(account.id, "WRITE");
  expect((await call(request, writer.token, "update_settings", { priorityMode: false })).failed).toBe(true);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).priorityMode).toBe(true);
});

test("지운 할 일을 되돌리면 순위도 돌아온다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "FULL");
  const todo = await seedTodo(account.id, TODAY, "청소");
  await prisma.todo.update({ where: { id: todo.id }, data: { priority: 3 } });

  const deleted = await call(request, token, "delete_todos", { ids: [todo.id] });
  expect(deleted.failed).toBe(false);
  expect((await call(request, token, "undo_batch", { batchId: deleted.data.batchId })).failed).toBe(false);
  expect(await ranksOf(account.id)).toEqual(["3:청소"]);
});
