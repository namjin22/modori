import { revalidatePath } from "next/cache";

import { LIMITS } from "@/lib/limits";
import { dayText, fail, ok, parseDay, publishingBlocked, writeLimited, type McpContext, type ToolResult } from "@/lib/mcp/shared";
import { prisma } from "@/lib/prisma";
import {
  addStashed,
  isReturnDayOk,
  listStash,
  type StashFailure,
  stashTodo,
  takeOutStashed,
  updateStashed,
  withinTodoDays,
} from "@/lib/stash";

/**
 * AI 연결의 할 일 보관함 도구(2026-12-14). 규칙은 앱과 같은 lib/stash.ts가 갖는다. 보관함은 날짜가 없는 할 일이라 친구 읽기 도구에는 나가지 않는다.
 * 넣기·꺼내기는 하나씩 처리하고 결과를 나눠 돌려준다(어떤 것은 끝낸 일이라 못 넣는 식으로 섞여 올 수 있다). 되돌리기(undo_batch)는 없다: 넣은 것은 꺼내면 된다.
 */

const RETURN_RANGE = `'returnOn' must be a day after today (in the user's timezone) and within ${LIMITS.todoDays} days.`;

const REASON_TEXT: Record<StashFailure, string> = {
  notFound: "not found",
  done: "finished todos stay on their day and cannot be stashed",
  child: "sub-todos are stashed together with their parent todo; stash the parent instead",
  stashFull: `the stash is full (${LIMITS.stash} items including sub-todos)`,
  dayFull: `that day already has ${LIMITS.todosPerDay} todos`,
  tooFar: `the day must be within ${LIMITS.todoDays} days of today`,
  badCategory: "unknown or archived category",
  empty: "empty text",
};

/** 다시 꺼낼 날 입력을 읽는다. undefined는 그대로, null은 지우기. 틀리면 오류 결과. */
function readReturnOn(ctx: McpContext, value: string | null | undefined): Date | null | undefined | ToolResult {
  if (value === undefined || value === null) return value;
  const date = parseDay(value);
  if (!date || !isReturnDayOk(date, ctx.timezone)) return fail(RETURN_RANGE);
  return date;
}

function isResult(value: unknown): value is ToolResult {
  return typeof value === "object" && value !== null && "content" in value;
}

/** 카테고리 id나 정확한 이름(대소문자 무시)을 내 보관하지 않은 카테고리로 바꾼다. */
async function categoryResolver(ctx: McpContext) {
  const categories = await prisma.category.findMany({ where: { userId: ctx.userId, archivedAt: null }, select: { id: true, name: true, isPublic: true } });
  const byId = new Map(categories.map((category) => [category.id, category]));
  const byName = new Map(categories.map((category) => [category.name.trim().toLowerCase(), category]));
  return (value: string) => byId.get(value) ?? byName.get(value.trim().toLowerCase()) ?? null;
}

export async function listStashTool(ctx: McpContext, input: { includeMemo?: boolean }): Promise<ToolResult> {
  const items = await listStash(ctx.userId);
  return ok({
    count: items.reduce((sum, item) => sum + 1 + item.children.length, 0),
    limit: LIMITS.stash,
    items: items.map((item) => ({
      id: item.id,
      content: item.content,
      category: item.category ? { id: item.category.id, name: item.category.name } : null,
      returnOn: item.returnOn,
      subTodos: item.children,
      ...(input.includeMemo && { memo: item.memo }),
    })),
    note: "The stash holds todos with no date yet. Only the user sees it. An item with returnOn moves back to the user's todos by itself on that day.",
  });
}

export async function stashTodosTool(ctx: McpContext, input: { ids: string[]; returnOn?: string }): Promise<ToolResult> {
  const limited = writeLimited(ctx);
  if (limited) return limited;
  const returnOn = readReturnOn(ctx, input.returnOn);
  if (isResult(returnOn)) return returnOn;

  const stashed: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of [...new Set(input.ids)]) {
    const result = await stashTodo(ctx.userId, id);
    if (!result.ok) {
      skipped.push({ id, reason: REASON_TEXT[result.reason] });
      continue;
    }
    stashed.push(id);
    if (returnOn) await updateStashed(ctx.userId, id, { returnOn });
  }
  if (stashed.length > 0) revalidatePath("/");
  return ok({
    stashed,
    ...(returnOn && { returnOn: dayText(returnOn) }),
    skipped,
    note: "Unfinished sub-todos went into the stash with their parent; finished ones stayed on their day. Use take_out_stash to put an item back on a day.",
  });
}

export async function addToStashTool(
  ctx: McpContext,
  input: { items: { content: string; category?: string; memo?: string; returnOn?: string }[] },
): Promise<ToolResult> {
  const limited = writeLimited(ctx);
  if (limited) return limited;
  const resolve = await categoryResolver(ctx);

  // 하나라도 틀리면 아무것도 만들지 않는다(create_todos와 같다).
  const ready: { content: string; categoryId: string | null; memo: string | null; returnOn: Date | null }[] = [];
  for (const [index, item] of input.items.entries()) {
    const category = item.category === undefined ? null : resolve(item.category);
    if (item.category !== undefined && !category) return fail(`items[${index}].category: unknown category. Use an id or exact name from get_overview.`);
    const returnOn = readReturnOn(ctx, item.returnOn);
    if (isResult(returnOn)) return fail(`items[${index}]: ${RETURN_RANGE}`);
    ready.push({ content: item.content, categoryId: category?.id ?? null, memo: item.memo ?? null, returnOn: returnOn ?? null });
  }
  const count = await prisma.stashedTodo.count({ where: { userId: ctx.userId } });
  if (count + ready.length > LIMITS.stash) return fail(`The stash has ${count} items; adding ${ready.length} would exceed the limit of ${LIMITS.stash}.`);

  const created: string[] = [];
  for (const item of ready) {
    const result = await addStashed(ctx.userId, item);
    if (!result.ok) return fail(`Stopped after ${created.length} items: ${REASON_TEXT[result.reason]}.`, { created });
    created.push(result.id);
  }
  revalidatePath("/");
  return ok({ created, note: "Only the user sees the stash. Use take_out_stash to put an item on a day." });
}

export async function takeOutStashTool(ctx: McpContext, input: { ids: string[]; date: string }): Promise<ToolResult> {
  const limited = writeLimited(ctx);
  if (limited) return limited;
  const date = parseDay(input.date);
  if (!date) return fail("'date' must be a real date (YYYY-MM-DD).");
  if (!withinTodoDays(date, ctx.timezone)) return fail(`'date' must be within ${LIMITS.todoDays} days of today.`);

  const takenOut: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of [...new Set(input.ids)]) {
    const result = await takeOutStashed(ctx.userId, id, date);
    if (result.ok) takenOut.push(id);
    else skipped.push({ id, reason: REASON_TEXT[result.reason] });
  }
  if (takenOut.length > 0) revalidatePath("/");
  // 꺼낸 할 일은 보관함에서의 id를 그대로 쓴다.
  return ok({ takenOut, to: dayText(date), skipped, note: "Taken-out items are now todos with the same ids, with their sub-todos." });
}

export async function updateStashTool(
  ctx: McpContext,
  input: { updates: { id: string; content?: string; category?: string | null; memo?: string | null; returnOn?: string | null }[] },
): Promise<ToolResult> {
  const limited = writeLimited(ctx);
  if (limited) return limited;
  const resolve = await categoryResolver(ctx);
  const ids = input.updates.map((update) => update.id);
  const current = new Map(
    (await prisma.stashedTodo.findMany({ where: { userId: ctx.userId, id: { in: ids }, parentId: null }, select: { id: true, category: { select: { isPublic: true } } } })).map((row) => [row.id, row]),
  );

  const ready: { id: string; content?: string; categoryId?: string | null; memo?: string | null; returnOn?: Date | null }[] = [];
  let widening = false;
  for (const [index, update] of input.updates.entries()) {
    const row = current.get(update.id);
    if (!row) return fail(`updates[${index}].id: not found in the stash (sub-todos cannot be edited here).`);
    let categoryId: string | null | undefined;
    if (update.category === null) categoryId = null;
    else if (update.category !== undefined) {
      const category = resolve(update.category);
      if (!category) return fail(`updates[${index}].category: unknown category. Use an id or exact name from get_overview.`);
      categoryId = category.id;
      // 꺼냈을 때 팔로워에게 보이는 카테고리로 바꾸는 것은 공개 범위를 넓히는 일이다.
      if (category.isPublic && !row.category?.isPublic) widening = true;
    }
    const returnOn = readReturnOn(ctx, update.returnOn);
    if (isResult(returnOn)) return fail(`updates[${index}]: ${RETURN_RANGE}`);
    ready.push({ id: update.id, content: update.content, categoryId, memo: update.memo === "" ? null : update.memo, returnOn });
  }
  const blocked = publishingBlocked(ctx, widening);
  if (blocked) return blocked;

  for (const { id, ...patch } of ready) {
    const result = await updateStashed(ctx.userId, id, patch);
    if (!result.ok) return fail(`Could not update ${id}: ${REASON_TEXT[result.reason]}.`);
  }
  revalidatePath("/");
  return ok({ updated: ready.map((item) => item.id) });
}
