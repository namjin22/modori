import { expect } from "@playwright/test";

import { formatKST } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { call, day, makeToken, seedTodo, test, TODAY } from "./mcp-helpers";

// AI 연결의 할 일 보관함 도구(2026-12-14 요청, docs/mcp.md): list_stash(읽기), stash_todos·add_to_stash·take_out_stash(쓰기 토큰부터), update_stash(모든 권한).

test.afterAll(async () => {
  await prisma.$disconnect();
});

test("쓰기 토큰: 할 일을 보관함에 넣고(끝낸 일은 건너뜀), 목록에 보이며, 다른 날로 꺼낸다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "WRITE");
  const open = await seedTodo(account.id, TODAY, "책 반납하기", { order: 0 });
  const finished = await seedTodo(account.id, TODAY, "끝낸 일", { order: 1, done: true });

  const stashed = await call(request, token, "stash_todos", { ids: [open.id, finished.id, "missing-id"], returnOn: day(3) });
  expect(stashed.failed).toBe(false);
  expect(stashed.data.stashed).toEqual([open.id]);
  expect((stashed.data.skipped as { id: string }[]).map((item) => item.id)).toEqual([finished.id, "missing-id"]);
  expect(await prisma.todo.findUnique({ where: { id: open.id } })).toBeNull();
  expect(await prisma.todo.findUnique({ where: { id: finished.id } })).not.toBeNull();

  const listed = await call(request, token, "list_stash", {});
  expect(listed.data.items).toEqual([{ id: open.id, content: "책 반납하기", category: null, returnOn: day(3), subTodos: [] }]);

  const taken = await call(request, token, "take_out_stash", { ids: [open.id], date: day(1) });
  expect(taken.failed).toBe(false);
  expect(taken.data.takenOut).toEqual([open.id]);
  expect(formatKST((await prisma.todo.findUniqueOrThrow({ where: { id: open.id } })).date)).toBe(day(1));
  expect(await prisma.stashedTodo.count({ where: { userId: account.id } })).toBe(0);
});

test("쓰기 토큰: 보관함에 바로 적는다. 다시 꺼낼 날이 오늘이거나 하나라도 틀리면 아무것도 만들지 않는다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "WRITE");
  const bad = await call(request, token, "add_to_stash", { items: [{ content: "괜찮은 줄" }, { content: "오늘로 정한 줄", returnOn: TODAY }] });
  expect(bad.failed).toBe(true);
  expect(await prisma.stashedTodo.count({ where: { userId: account.id } })).toBe(0);

  const added = await call(request, token, "add_to_stash", { items: [{ content: "여행 계획", memo: "제주" }, { content: "치과", returnOn: day(2) }] });
  expect(added.failed).toBe(false);
  const rows = await prisma.stashedTodo.findMany({ where: { userId: account.id }, orderBy: { order: "asc" } });
  expect(rows.map((row) => [row.content, row.memo, row.returnOn ? formatKST(row.returnOn) : null])).toEqual([
    ["여행 계획", "제주", null],
    ["치과", null, day(2)],
  ]);
});

test("읽기 토큰은 보관함을 읽기만 하고, 고치기는 모든 권한 토큰에만 있다", async ({ request, account }) => {
  const reader = await makeToken(account.id, "READ");
  const writer = await makeToken(account.id, "WRITE");
  const full = await makeToken(account.id, "FULL");
  const item = await prisma.stashedTodo.create({ data: { userId: account.id, content: "보관한 일", order: 0 } });

  expect((await call(request, reader.token, "list_stash", {})).failed).toBe(false);
  expect((await call(request, reader.token, "stash_todos", { ids: [item.id] })).failed).toBe(true);
  expect((await call(request, writer.token, "update_stash", { updates: [{ id: item.id, content: "바꿈" }] })).failed).toBe(true);

  const updated = await call(request, full.token, "update_stash", { updates: [{ id: item.id, content: "고친 일", returnOn: day(5) }] });
  expect(updated.failed).toBe(false);
  const row = await prisma.stashedTodo.findUniqueOrThrow({ where: { id: item.id } });
  expect(row.content).toBe("고친 일");
  expect(formatKST(row.returnOn!)).toBe(day(5));
});

test("친구 읽기를 켠 모든 권한 토큰은 보관함 줄을 공개 카테고리로 옮기지 못한다", async ({ request, account }) => {
  const { token } = await makeToken(account.id, "FULL", { allowFriends: true });
  const open = await prisma.category.create({ data: { userId: account.id, name: "공개", color: "#3366ff", isPublic: true, order: 0 } });
  const hidden = await prisma.category.create({ data: { userId: account.id, name: "비공개", color: "#999999", isPublic: false, order: 1 } });
  const item = await prisma.stashedTodo.create({ data: { userId: account.id, content: "비밀 계획", categoryId: hidden.id, order: 0 } });

  expect((await call(request, token, "update_stash", { updates: [{ id: item.id, category: open.id }] })).failed).toBe(true);
  expect((await prisma.stashedTodo.findUniqueOrThrow({ where: { id: item.id } })).categoryId).toBe(hidden.id);
});
