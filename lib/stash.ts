import { Prisma } from "@prisma/client";

import { isHexColor } from "@/lib/colors";
import { addDays, dateIn, daysBetween, formatKST, parseKSTDate } from "@/lib/date";
import { isId } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { readMemo } from "@/lib/memo";
import { prisma } from "@/lib/prisma";

/**
 * 할 일 보관함(2026-12-14): 날짜를 아직 못 정한 할 일을 날짜 없이 담아 두는 곳. 앱 화면(app/(tabs)/stash-actions.ts)과
 * AI 연결(lib/mcp)이 같은 함수를 쓴다.
 *
 * - 넣기: 안 끝낸 큰 할 일만. 안 끝낸 세부 할 일은 같이 들어가고, 끝낸 세부 할 일은 그 날의 기록이라 남으며 연결만 끊긴다(옮기기와 같은 규칙).
 *   보관함 줄은 할 일의 id를 그대로 쓴다. 꺼내면 같은 id의 할 일로 돌아가서 되돌리기가 끊긴 세부 할 일을 다시 이을 수 있다.
 * - 꺼내기: 고른 날의 맨 아래에 붙는다. 세부 할 일도 같이 나온다.
 * - 다시 꺼낼 날(returnOn): 그 사람의 시간대로 그날이 되면 오늘 할 일로 저절로 돌아온다(releaseDueStash). 알림은 보내지 않는다(CLAUDE.md 규칙 7).
 */

export const STASH_CONTENT_MAX = 200;

export type StashFailure = "notFound" | "done" | "child" | "stashFull" | "dayFull" | "tooFar" | "badCategory" | "empty";

/** 넣기를 되돌릴 때 필요한 값: 원래 날·순서·루틴 연결·순위, 그리고 남겨 두며 연결을 끊은 끝낸 세부 할 일. */
export type StashUndo = { id: string; date: string; order: number; routineId: string | null; priority: number | null; detached: string[] };

export type StashItem = {
  id: string;
  content: string;
  color: string | null;
  memo: string | null;
  returnOn: string | null;
  category: { id: string; name: string; color: string } | null;
  children: { id: string; content: string }[];
};

/** 넣기·꺼내기 도중 다른 탭이 먼저 바꾼 경우. 트랜잭션을 되돌리고 notFound로 알린다. */
class Gone extends Error {}
class DayFull extends Error {}
class StashFull extends Error {}

function failureOf(error: unknown): StashFailure | null {
  if (error instanceof Gone) return "notFound";
  if (error instanceof DayFull) return "dayFull";
  if (error instanceof StashFull) return "stashFull";
  // 같은 id가 이미 있다: 두 번 눌렀거나 1분 반복과 화면이 동시에 꺼냈다.
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "notFound";
  return null;
}

/** 할 일을 만들 수 있는 날인지(오늘 앞뒤 10년, 그 사람의 시간대). */
export function withinTodoDays(date: Date, timezone: string, now = new Date()): boolean {
  return Math.abs(daysBetween(dateIn(now, timezone), date)) <= LIMITS.todoDays;
}

/** 다시 꺼낼 날로 받을 수 있는지: 내일부터 10년 안. 오늘이나 지난 날이면 그냥 꺼내면 된다. */
export function isReturnDayOk(date: Date, timezone: string, now = new Date()): boolean {
  const ahead = daysBetween(dateIn(now, timezone), date);
  return ahead > 0 && ahead <= LIMITS.todoDays;
}

export async function listStash(userId: string): Promise<StashItem[]> {
  const rows = await prisma.stashedTodo.findMany({
    where: { userId, parentId: null },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      content: true,
      color: true,
      memo: true,
      returnOn: true,
      category: { select: { id: true, name: true, color: true } },
      children: { orderBy: [{ order: "asc" }, { createdAt: "asc" }], select: { id: true, content: true } },
    },
  });
  return rows.map((row) => ({ ...row, returnOn: row.returnOn ? formatKST(row.returnOn) : null }));
}

/** 안 끝낸 큰 할 일을 보관함 맨 아래에 넣는다. */
export async function stashTodo(userId: string, id: string): Promise<{ ok: true; undo: StashUndo } | { ok: false; reason: StashFailure }> {
  if (!isId(id)) return { ok: false, reason: "notFound" };
  const todo = await prisma.todo.findFirst({ where: { id, userId }, select: { done: true, parentId: true } });
  if (!todo) return { ok: false, reason: "notFound" };
  // 세부 할 일은 큰 할 일과 같이 다닌다(혼자 날짜를 떠나지 않는 규칙, lib/sub-todos.ts).
  if (todo.parentId) return { ok: false, reason: "child" };
  // 끝낸 일은 그 날의 기록이다. 보관함은 아직 할 일을 담는다.
  if (todo.done) return { ok: false, reason: "done" };

  try {
    const undo = await prisma.$transaction(async (tx) => {
      const fresh = await tx.todo.findFirst({
        where: { id, userId, done: false, parentId: null },
        include: { children: { orderBy: [{ order: "asc" }, { createdAt: "asc" }] } },
      });
      if (!fresh) throw new Gone();
      const kids = fresh.children.filter((kid) => !kid.done);
      const left = fresh.children.filter((kid) => kid.done);

      const [count, last] = await Promise.all([
        tx.stashedTodo.count({ where: { userId } }),
        tx.stashedTodo.findFirst({ where: { userId, parentId: null }, orderBy: { order: "desc" }, select: { order: true } }),
      ]);
      if (count + 1 + kids.length > LIMITS.stash) throw new StashFull();

      await tx.stashedTodo.create({
        data: {
          id: fresh.id,
          userId,
          categoryId: fresh.categoryId,
          content: fresh.content,
          color: fresh.color,
          memo: fresh.memo,
          memoPublic: fresh.memoPublic,
          order: (last?.order ?? -1) + 1,
        },
      });
      if (kids.length > 0) {
        await tx.stashedTodo.createMany({
          data: kids.map((kid) => ({
            id: kid.id,
            userId,
            parentId: fresh.id,
            categoryId: fresh.categoryId,
            content: kid.content,
            memo: kid.memo,
            memoPublic: kid.memoPublic,
            order: kid.order,
          })),
        });
      }
      // 끝낸 세부 할 일은 그 날에 남기고 연결만 끊는다. 큰 할 일을 지울 때 DB(SetNull)도 끊지만, 되돌리기가 다시 이을 목록이 필요하다.
      if (left.length > 0) await tx.todo.updateMany({ where: { userId, id: { in: left.map((kid) => kid.id) } }, data: { parentId: null } });
      await tx.todo.deleteMany({ where: { userId, id: { in: kids.map((kid) => kid.id) } } });
      await tx.todo.delete({ where: { id: fresh.id } });
      // 루틴이 만든 할 일이면 그 날을 건너뛴다고 남긴다. 남기지 않으면 그 날을 다시 여는 순간 루틴이 "없으니 만든다"로 되살린다.
      if (fresh.routineId) {
        await tx.routineSkip.createMany({ data: [{ routineId: fresh.routineId, date: fresh.date }], skipDuplicates: true });
      }
      return {
        id: fresh.id,
        date: formatKST(fresh.date),
        order: fresh.order,
        routineId: fresh.routineId,
        priority: fresh.priority,
        detached: left.map((kid) => kid.id),
      } satisfies StashUndo;
    });
    return { ok: true, undo };
  } catch (error) {
    const reason = failureOf(error);
    if (reason) return { ok: false, reason };
    throw error;
  }
}

type TakeOutOptions = { order?: number; routineId?: string | null; priority?: number | null };

/**
 * 보관함의 큰 할 일을 그 날의 할 일로 꺼낸다(세부 할 일도 같이). 날짜 범위는 부르는 쪽이 본다(시간대가 필요하다).
 * options는 넣기를 되돌릴 때만: 원래 순서·루틴 연결·순위로 돌려놓는다.
 */
export async function takeOutStashed(
  userId: string,
  id: string,
  date: Date,
  options: TakeOutOptions = {},
): Promise<{ ok: true } | { ok: false; reason: StashFailure }> {
  if (!isId(id)) return { ok: false, reason: "notFound" };
  try {
    await prisma.$transaction(async (tx) => {
      const item = await tx.stashedTodo.findFirst({
        where: { id, userId, parentId: null },
        include: { children: { orderBy: [{ order: "asc" }, { createdAt: "asc" }] }, category: { select: { archivedAt: true } } },
      });
      if (!item) throw new Gone();

      const [count, last] = await Promise.all([
        tx.todo.count({ where: { userId, date } }),
        tx.todo.findFirst({ where: { userId, date }, orderBy: { order: "desc" }, select: { order: true } }),
      ]);
      if (count + 1 + item.children.length > LIMITS.todosPerDay) throw new DayFull();
      const order = options.order ?? (last?.order ?? -1) + 1;
      // 예전에 보관한 카테고리(지금은 새로 보관할 수 없다)에는 적지 않는다. 그때는 카테고리 없음으로 꺼낸다.
      const categoryId = item.category && !item.category.archivedAt ? item.categoryId : null;

      // 세부 할 일은 DB가 같이 지운다(Cascade).
      const removed = await tx.stashedTodo.deleteMany({ where: { id: item.id, userId } });
      if (removed.count === 0) throw new Gone();
      await tx.todo.create({
        data: {
          id: item.id,
          userId,
          date,
          content: item.content,
          categoryId,
          color: categoryId === item.categoryId ? item.color : null,
          memo: item.memo,
          memoPublic: item.memoPublic,
          order,
          routineId: options.routineId ?? null,
          priority: options.priority ?? null,
        },
      });
      if (item.children.length > 0) {
        await tx.todo.createMany({
          data: item.children.map((kid) => ({
            id: kid.id,
            userId,
            parentId: item.id,
            date,
            content: kid.content,
            categoryId,
            memo: kid.memo,
            memoPublic: kid.memoPublic,
            order: kid.order,
          })),
        });
      }
      if (options.routineId) await tx.routineSkip.deleteMany({ where: { routineId: options.routineId, date } });
    });
    return { ok: true };
  } catch (error) {
    const reason = failureOf(error);
    if (reason) return { ok: false, reason };
    throw error;
  }
}

/** 넣기를 되돌린다: 원래 날·순서·루틴 연결·순위로 꺼내고, 남겨 두며 끊은 끝낸 세부 할 일을 다시 잇는다. 값은 브라우저에서 와서 다시 확인한다. */
export async function unstashTodo(userId: string, undo: StashUndo): Promise<{ ok: true } | { ok: false; reason: StashFailure }> {
  if (!undo || !isId(undo.id) || typeof undo.date !== "string") return { ok: false, reason: "notFound" };
  let date: Date;
  try {
    date = parseKSTDate(undo.date);
  } catch (error) {
    console.warn("[stash] 되돌릴 날짜를 읽지 못했다.", undo.date, error);
    return { ok: false, reason: "notFound" };
  }
  const routine = isId(undo.routineId) ? await prisma.routine.findFirst({ where: { id: undo.routineId, userId }, select: { id: true } }) : null;
  // 루틴 할 일은 루틴과 날짜마다 하나뿐이다. 그 사이 그 날의 루틴 할 일이 다시 생겼으면 연결 없이 보통 할 일로 돌린다.
  const taken = routine ? await prisma.todo.findFirst({ where: { routineId: routine.id, date, userId }, select: { id: true } }) : null;
  const result = await takeOutStashed(userId, undo.id, date, {
    order: Number.isInteger(undo.order) ? undo.order : undefined,
    routineId: routine && !taken ? routine.id : null,
    priority: Number.isInteger(undo.priority) && Number(undo.priority) > 0 ? undo.priority : null,
  });
  if (!result.ok) return result;
  const detached = (Array.isArray(undo.detached) ? undo.detached : []).filter(isId).slice(0, LIMITS.todosPerDay);
  if (detached.length > 0) {
    // 그 사이 다른 곳으로 옮겼거나 다른 할 일에 달린 것은 건드리지 않는다.
    await prisma.todo.updateMany({ where: { userId, id: { in: detached }, parentId: null, date }, data: { parentId: undo.id } });
  }
  return { ok: true };
}

/** 보관함에 바로 적는다(날짜 없이). 카테고리는 내 것이고 보관하지 않은 것만. */
export async function addStashed(
  userId: string,
  input: { content: string; categoryId?: string | null; memo?: string | null; returnOn?: Date | null },
): Promise<{ ok: true; id: string } | { ok: false; reason: StashFailure }> {
  const content = input.content.trim().slice(0, STASH_CONTENT_MAX);
  if (!content) return { ok: false, reason: "empty" };
  const categoryId = input.categoryId || null;
  if (categoryId) {
    const owned = isId(categoryId) && (await prisma.category.findFirst({ where: { id: categoryId, userId, archivedAt: null }, select: { id: true } }));
    if (!owned) return { ok: false, reason: "badCategory" };
  }
  const [count, last] = await Promise.all([
    prisma.stashedTodo.count({ where: { userId } }),
    prisma.stashedTodo.findFirst({ where: { userId, parentId: null }, orderBy: { order: "desc" }, select: { order: true } }),
  ]);
  if (count >= LIMITS.stash) return { ok: false, reason: "stashFull" };
  const created = await prisma.stashedTodo.create({
    data: { userId, content, categoryId, memo: input.memo ? (readMemo(input.memo) ?? null) : null, returnOn: input.returnOn ?? null, order: (last?.order ?? -1) + 1 },
    select: { id: true },
  });
  return { ok: true, id: created.id };
}

/**
 * 보관함의 큰 할 일을 고친다. 바꾸지 않을 값은 undefined. 카테고리를 바꾸면 세부 할 일도 따라가고 따로 고른 색은 버린다(할 일과 같다).
 * returnOn이 null이면 다시 꺼낼 날을 지운다. 날짜 범위는 부르는 쪽이 본다.
 */
export async function updateStashed(
  userId: string,
  id: string,
  patch: { content?: string; categoryId?: string | null; returnOn?: Date | null; memo?: string | null },
): Promise<{ ok: true } | { ok: false; reason: StashFailure }> {
  if (!isId(id)) return { ok: false, reason: "notFound" };
  const item = await prisma.stashedTodo.findFirst({ where: { id, userId, parentId: null }, select: { categoryId: true } });
  if (!item) return { ok: false, reason: "notFound" };
  const content = patch.content === undefined ? undefined : patch.content.trim().slice(0, STASH_CONTENT_MAX);
  if (content === "") return { ok: false, reason: "empty" };
  if (patch.categoryId) {
    const owned = isId(patch.categoryId) && (await prisma.category.findFirst({ where: { id: patch.categoryId, userId, archivedAt: null }, select: { id: true } }));
    if (!owned) return { ok: false, reason: "badCategory" };
  }
  const moved = patch.categoryId !== undefined && patch.categoryId !== item.categoryId;
  await prisma.$transaction([
    prisma.stashedTodo.updateMany({
      where: { id, userId },
      data: {
        ...(content !== undefined && { content }),
        ...(patch.memo !== undefined && { memo: patch.memo === null ? null : (readMemo(patch.memo) ?? null) }),
        ...(patch.returnOn !== undefined && { returnOn: patch.returnOn }),
        ...(moved && { categoryId: patch.categoryId ?? null, color: null }),
      },
    }),
    ...(moved ? [prisma.stashedTodo.updateMany({ where: { parentId: id, userId }, data: { categoryId: patch.categoryId ?? null } })] : []),
  ]);
  return { ok: true };
}

/** 지운 보관함 줄을 되살릴 때 필요한 값. 날짜는 문자열로 주고받는다. */
export type DeletedStashRow = { id: string; content: string; categoryId: string | null; color: string | null; memo: string | null; memoPublic: boolean; order: number };
export type DeletedStash = DeletedStashRow & { returnOn: string | null; children: DeletedStashRow[] };

/** 보관함의 큰 할 일을 세부 할 일과 같이 지운다. 되돌리기에 쓸 내용을 돌려준다. */
export async function deleteStashed(userId: string, id: string): Promise<DeletedStash | null> {
  if (!isId(id)) return null;
  const item = await prisma.stashedTodo.findFirst({ where: { id, userId, parentId: null }, include: { children: { orderBy: { order: "asc" } } } });
  if (!item) return null;
  await prisma.stashedTodo.deleteMany({ where: { id, userId } });
  const row = (value: typeof item | (typeof item.children)[number]): DeletedStashRow => ({
    id: value.id,
    content: value.content,
    categoryId: value.categoryId,
    color: value.color,
    memo: value.memo,
    memoPublic: value.memoPublic,
    order: value.order,
  });
  return { ...row(item), returnOn: item.returnOn ? formatKST(item.returnOn) : null, children: item.children.map(row) };
}

/** 방금 지운 보관함 줄을 되살린다. 브라우저가 준 값이라 모양·소유를 다시 본다. 되살리지 못하면 까닭을 돌려준다. */
export async function restoreStashed(userId: string, timezone: string, snapshot: DeletedStash): Promise<StashFailure | null> {
  if (!snapshot || !isId(snapshot.id) || typeof snapshot.content !== "string") return "notFound";
  const content = snapshot.content.trim().slice(0, STASH_CONTENT_MAX);
  if (!content) return "empty";
  const kids = (Array.isArray(snapshot.children) ? snapshot.children : [])
    .slice(0, LIMITS.stash)
    .filter((kid) => isId(kid.id) && typeof kid.content === "string" && kid.content.trim() !== "");
  const count = await prisma.stashedTodo.count({ where: { userId } });
  if (count + 1 + kids.length > LIMITS.stash) return "stashFull";
  const category = isId(snapshot.categoryId)
    ? await prisma.category.findFirst({ where: { id: snapshot.categoryId, userId, archivedAt: null }, select: { id: true } })
    : null;
  let returnOn: Date | null = null;
  if (typeof snapshot.returnOn === "string") {
    try {
      const parsed = parseKSTDate(snapshot.returnOn);
      // 지우고 되살리는 사이 그날이 지났으면 다시 꺼낼 날은 버린다(되살리자마자 꺼내지지 않게).
      returnOn = isReturnDayOk(parsed, timezone) ? parsed : null;
    } catch (error) {
      console.warn("[stash] 되살릴 다시 꺼낼 날을 읽지 못했다.", snapshot.returnOn, error);
    }
  }
  const memoOf = (memo: unknown) => (typeof memo === "string" ? (readMemo(memo) ?? null) : null);
  try {
    await prisma.$transaction([
      prisma.stashedTodo.create({
        data: {
          id: snapshot.id,
          userId,
          content,
          categoryId: category?.id ?? null,
          color: category && snapshot.color && isHexColor(snapshot.color) ? snapshot.color : null,
          memo: memoOf(snapshot.memo),
          memoPublic: snapshot.memoPublic !== false,
          order: Number.isInteger(snapshot.order) ? snapshot.order : 0,
          returnOn,
        },
      }),
      prisma.stashedTodo.createMany({
        data: kids.map((kid) => ({
          id: kid.id,
          userId,
          parentId: snapshot.id,
          content: kid.content.trim().slice(0, STASH_CONTENT_MAX),
          categoryId: category?.id ?? null,
          memo: memoOf(kid.memo),
          memoPublic: kid.memoPublic !== false,
          order: Number.isInteger(kid.order) ? kid.order : 0,
        })),
        skipDuplicates: true,
      }),
    ]);
  } catch (error) {
    // 두 번 눌렀거나 이미 되살린 경우. 같은 줄을 둘로 만들지 않는다.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      console.warn("[stash] 이미 되살린 보관함 줄이다.", snapshot.id);
      return null;
    }
    throw error;
  }
  return null;
}

/** 한 번에 꺼내 볼 "다시 꺼낼 날이 된" 줄의 수. 1분마다 도니 남은 것은 다음 번에 꺼낸다. */
const RELEASE_BATCH = 200;

/**
 * "다시 꺼낼 날"이 된 보관함 줄을 그 사람의 오늘 할 일로 꺼낸다. userId를 주면 그 사람 것만(홈을 열 때), 없으면 모두(1분 반복).
 * 날짜는 사람마다 시간대가 달라서, 가장 빠른 시간대(UTC+14)도 넣을 수 있게 서울의 내일까지 받아 와 사람마다 다시 본다.
 * 오늘이 하루 상한에 차 있으면 다시 꺼낼 날을 내일로 미룬다(1분마다 같은 실패를 되풀이하지 않게).
 */
export async function releaseDueStash({ userId, now = new Date() }: { userId?: string; now?: Date } = {}): Promise<number> {
  const due = await prisma.stashedTodo.findMany({
    where: { parentId: null, returnOn: { lte: addDays(dateIn(now, "Asia/Seoul"), 1) }, ...(userId && { userId }) },
    orderBy: [{ returnOn: "asc" }, { order: "asc" }],
    take: RELEASE_BATCH,
    select: { id: true, userId: true, returnOn: true, user: { select: { timezone: true } } },
  });
  let released = 0;
  for (const item of due) {
    if (!item.returnOn) continue;
    const today = dateIn(now, item.user.timezone);
    if (daysBetween(today, item.returnOn) > 0) continue;
    const result = await takeOutStashed(item.userId, item.id, today);
    if (result.ok) {
      released += 1;
    } else if (result.reason === "dayFull") {
      console.warn("[stash] 오늘이 꽉 차서 다시 꺼낼 날을 내일로 미룬다.", item.id);
      await prisma.stashedTodo.updateMany({ where: { id: item.id, userId: item.userId }, data: { returnOn: addDays(today, 1) } });
    }
    // notFound는 그 사이 다른 쪽(화면·1분 반복)이 먼저 꺼낸 것이다. 할 일이 없다.
  }
  return released;
}
