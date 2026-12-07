import { todayIn } from "@/lib/date";
import { rankableTodos } from "@/lib/priority";
import { prisma } from "@/lib/prisma";

/** 바꾸기 전의 순위. AI 연결의 되돌리기(undo_batch)가 이 값으로 돌려놓는다. */
export type PriorityBefore = { id: string; priority: number | null };

export type PriorityWrite =
  | { ok: true; before: PriorityBefore[]; cleared: number }
  | { ok: false; reason: "duplicate" | "not-rankable"; ids: string[] };

/**
 * 오늘의 할 일 순서를 통째로 저장한다(우선순위 화면 app/(tabs)/priority/actions.ts와 AI 연결 set_todo_priorities가 같이 쓴다).
 * ids의 차례가 곧 순위(1부터)이고, 오늘의 할 일 중 ids에 없는 것은 순위를 비운다.
 * 남의 할 일, 오늘이 아닌 날의 할 일, 같은 날 큰 할 일 밑의 세부 할 일이 섞이면 아무것도 바꾸지 않는다.
 */
export async function writePriorityOrder(userId: string, timezone: string, orderedIds: readonly string[]): Promise<PriorityWrite> {
  const duplicates = orderedIds.filter((id, index) => orderedIds.indexOf(id) !== index);
  if (duplicates.length > 0) return { ok: false, reason: "duplicate", ids: [...new Set(duplicates)] };

  const dayTodos = await prisma.todo.findMany({
    where: { userId, date: todayIn(timezone) },
    select: { id: true, parentId: true, priority: true },
  });
  const rankable = new Set(rankableTodos(dayTodos).map((todo) => todo.id));
  const outside = orderedIds.filter((id) => !rankable.has(id));
  if (outside.length > 0) return { ok: false, reason: "not-rankable", ids: outside };

  const keep = new Set(orderedIds);
  const cleared = dayTodos.filter((todo) => todo.priority !== null && !keep.has(todo.id)).map((todo) => todo.id);

  await prisma.$transaction([
    prisma.todo.updateMany({ where: { userId, id: { in: cleared } }, data: { priority: null } }),
    // 도중에 다른 탭에서 지운 할 일이 있어도 나머지는 저장한다(update는 트랜잭션 전체를 실패시킨다).
    ...orderedIds.map((id, index) => prisma.todo.updateMany({ where: { id, userId }, data: { priority: index + 1 } })),
  ]);

  return { ok: true, before: dayTodos.map(({ id, priority }) => ({ id, priority })), cleared: cleared.length };
}
