/** 우선순위(2026-12-07, docs/decisions.md "우선순위"). 오늘의 할 일에 매긴 순위로 지금 할 차례를 정한다. */

export type Rankable = { id: string; done: boolean; priority?: number | null };

const byPriority = (a: Rankable, b: Rankable) => (a.priority ?? 0) - (b.priority ?? 0);

/**
 * 할 차례대로 늘어놓은 안 끝낸 일. 순위를 정한 일이 먼저(순위 순), 안 정한 일은 그 뒤에 받은 순서대로 온다.
 * 안 정한 일을 빼 버리면 순위를 매긴 뒤에 적은 할 일이 우선순위로 볼 때 영영 나오지 않는다.
 * 순위가 같으면(다른 날에서 옮겨 온 일과 겹침) 받은 순서를 지킨다(sort는 안정 정렬).
 */
export function priorityQueue<T extends Rankable>(todos: readonly T[]): T[] {
  const ranked = todos.filter((todo) => !todo.done && todo.priority != null).sort(byPriority);
  const rest = todos.filter((todo) => !todo.done && todo.priority == null);
  return [...ranked, ...rest];
}

/** 우선순위 화면의 "순서" 목록. 끝낸 일도 자리를 지킨다(몇 번째까지 했는지 보인다). */
export function rankedIds(todos: readonly Rankable[]): string[] {
  return todos
    .filter((todo) => todo.priority != null)
    .sort(byPriority)
    .map((todo) => todo.id);
}

/** 순위를 매길 수 있는 할 일: 큰 할 일과 보통 할 일. 같은 날의 큰 할 일 밑에 달린 세부 할 일은 큰 할 일을 따라간다. */
export function rankableTodos<T extends { id: string; parentId?: string | null }>(todos: readonly T[]): T[] {
  const ids = new Set(todos.map((todo) => todo.id));
  return todos.filter((todo) => !todo.parentId || !ids.has(todo.parentId));
}
