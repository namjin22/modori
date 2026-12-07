"use server";

import { revalidatePath } from "next/cache";

import { todayIn } from "@/lib/date";
import { readIdList } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { rankableTodos } from "@/lib/priority";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";

/**
 * 우선순위 화면의 "순서"를 통째로 저장한다(누르기·빼기·끌기 모두 같은 길). ids의 차례가 곧 순위(1부터)이고,
 * 오늘의 할 일 중 ids에 없는 것은 순위를 비운다.
 * 남의 할 일, 오늘이 아닌 날의 할 일, 같은 날 큰 할 일 밑의 세부 할 일이 섞이면 저장하지 않고 던진다.
 * 자정을 넘겨 화면의 "오늘"이 어제가 된 경우가 대부분이라, 화면이 오래됐다는 안내(새로고침)가 뜨는 것이 맞다.
 */
export async function savePriorityOrder(ids: string[]) {
  const user = await requireUser();
  const orderedIds = readIdList(ids, LIMITS.todosPerDay);
  if (!orderedIds || new Set(orderedIds).size !== orderedIds.length) throw new Error("우선순위 목록이 잘못됐다.");

  const dayTodos = await prisma.todo.findMany({
    where: { userId: user.id, date: todayIn(user.timezone) },
    select: { id: true, parentId: true, priority: true },
  });
  const rankable = new Set(rankableTodos(dayTodos).map((todo) => todo.id));
  if (!orderedIds.every((id) => rankable.has(id))) throw new Error("오늘의 할 일이 아닌 것이 섞였다.");

  const keep = new Set(orderedIds);
  const cleared = dayTodos.filter((todo) => todo.priority !== null && !keep.has(todo.id)).map((todo) => todo.id);

  await prisma.$transaction([
    prisma.todo.updateMany({ where: { userId: user.id, id: { in: cleared } }, data: { priority: null } }),
    // 도중에 다른 탭에서 지운 할 일이 있어도 나머지는 저장한다(update는 트랜잭션 전체를 실패시킨다).
    ...orderedIds.map((id, index) => prisma.todo.updateMany({ where: { id, userId: user.id }, data: { priority: index + 1 } })),
  ]);

  revalidatePath("/priority");
  revalidatePath("/");
}

/** "우선순위로 보기" 스위치. 켜 두면 다음 날에도 켜져 있다. */
export async function setPriorityMode(on: boolean) {
  const user = await requireUser();
  await prisma.user.update({ where: { id: user.id }, data: { priorityMode: on === true } });
  revalidatePath("/priority");
  revalidatePath("/");
}
