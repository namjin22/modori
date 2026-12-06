import type { Metadata } from "next";

import { BackLink } from "@/components/back-link";
import { PriorityBoard } from "@/components/priority-board";
import { todayIn } from "@/lib/date";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";
import { getT } from "@/lib/i18n/server";
import { rankableTodos, rankedIds } from "@/lib/priority";
import { prisma } from "@/lib/prisma";
import { ensureRoutineTodos } from "@/lib/routine-todos";
import { requireUser } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT(todoMessages))("priority") };
}

/**
 * 우선순위(2026-12-07 운영자 요청, docs/decisions.md "우선순위"): 오늘의 할 일에 순위를 매기고,
 * "우선순위로 보기"를 켜면 피드의 오늘 할 일에 지금 할 차례인 일 하나만 보인다.
 */
export default async function PriorityPage() {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const today = todayIn(user.timezone);
  // 피드를 거치지 않고 바로 와도 오늘의 루틴 할 일이 순위 목록에 있게 한다.
  await ensureRoutineTodos(user, today);

  const [rows, categories] = await Promise.all([
    prisma.todo.findMany({
      where: { userId: user.id, date: today },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, content: true, done: true, color: true, parentId: true, priority: true, categoryId: true, category: { select: { color: true } } },
    }),
    prisma.category.findMany({ where: { userId: user.id, archivedAt: null }, orderBy: { order: "asc" }, select: { id: true } }),
  ]);

  // "아직 정하지 않은 할 일"은 피드와 같은 차례(카테고리 순서, 그 안의 순서)로 놓는다. 보관한 카테고리와 카테고리 없음은 뒤로.
  const categoryRank = new Map(categories.map((category, index) => [category.id, index]));
  const rankOf = (categoryId: string | null) => (categoryId === null ? categories.length + 1 : (categoryRank.get(categoryId) ?? categories.length));
  const todos = rankableTodos(rows).sort((a, b) => rankOf(a.categoryId) - rankOf(b.categoryId));

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-center gap-1">
        <BackLink href="/" label={t("priorityBack")} />
        <h1 className="text-2xl font-bold">{t("priority")}</h1>
      </header>
      <PriorityBoard
        items={todos.map((todo) => ({ id: todo.id, content: todo.content, done: todo.done, color: todo.color ?? todo.category?.color ?? null }))}
        ranked={rankedIds(todos)}
        on={user.priorityMode}
      />
    </div>
  );
}
