"use server";

import { Prisma } from "@prisma/client";

import { isHexColor } from "@/lib/colors";
import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { addDays, daysBetween, formatKST, isSameKSTDate, parseKSTDate, todayIn } from "@/lib/date";
import { formatMonthDay } from "@/lib/i18n/format";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";
import { getLocale, getT } from "@/lib/i18n/server";
import { isId, readIdList } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { readMemo } from "@/lib/memo";
import { prisma } from "@/lib/prisma";
import { notifyFollowersOfDone } from "@/lib/friend-done";
import { matchesRule } from "@/lib/routine";
import { requireUser } from "@/lib/session";
import { canHaveSubTodos, type Detached, settleSubTodos } from "@/lib/sub-todos";

const MAX_CONTENT_LENGTH = 200;

function readContent(formData: FormData): string {
  const raw = formData.get("content");
  return typeof raw === "string" ? raw.trim().slice(0, MAX_CONTENT_LENGTH) : "";
}

/**
 * 브라우저에서 온 시각 문자열. 읽을 수 없으면 대신 쓸 값을 돌려준다.
 * 지금보다 뒤의 시각은 지금으로 자른다. 완료 시각이 미래면 친구 소셜 목록 맨 위에 계속 떠 있다.
 */
function readInstant(value: string | null, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return fallback;
  return parsed.getTime() > Date.now() ? new Date() : parsed;
}

/** 루틴의 예정 할 일을 미리 체크할 수 있는 가장 먼 날. 그 너머는 조작된 요청이다. */
const MAX_SCHEDULED_DAYS = 366;

function readId(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw : "";
}

/**
 * 폼에서 온 날짜. 읽을 수 없으면 null이다. parseKSTDate는 잘못된 값에 예외를 던져서,
 * 그대로 쓰면 오래 열어 둔 폼 하나가 오류 화면을 띄운다.
 */
function readDay(value: string): Date | null {
  try {
    return parseKSTDate(value);
  } catch (error) {
    console.warn("[todo] 날짜를 읽지 못했다.", value, error);
    return null;
  }
}

export type TodoAdd = { ok: true } | { ok: false; message: string };

export async function addTodo(formData: FormData): Promise<TodoAdd> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const content = readContent(formData);
  if (!content) return { ok: false, message: t("writeTodo") };

  // 세부 할 일(2026-11-20)은 큰 할 일과 같은 날·같은 카테고리에 붙는다. 폼의 날짜·카테고리는 무시한다.
  const parentId = readId(formData, "parentId");
  const parent = parentId
    ? await prisma.todo.findFirst({ where: { id: parentId, userId: user.id }, select: { id: true, date: true, categoryId: true, parentId: true } })
    : null;
  if (parentId && !parent) return { ok: false, message: t("noParent") };
  if (parent && !canHaveSubTodos(parent)) return { ok: false, message: t("subNotAllowed") };

  const date = parent ? parent.date : readDay(readId(formData, "date"));
  if (!date) return { ok: false, message: t("dateUnreadable") };
  // 옮기기(moveTodo)와 같은 범위만 받는다. 날짜를 마음대로 바꿔 가며 하루 상한을 피해 무한히 쌓지 못하게 한다.
  if (Math.abs(daysBetween(todayIn(user.timezone), date)) > LIMITS.todoDays) {
    return { ok: false, message: t("tooFar") };
  }
  const categoryId = parent ? parent.categoryId : readId(formData, "categoryId") || null;

  // 남의 카테고리 id를 끼워 넣어도 붙지 않게 한다. 보관한 카테고리에도 새로 적지 않는다.
  // 다른 탭에서 보관하기 전에 열어 둔 입력칸이 남아 있을 수 있다.
  if (!parent && categoryId) {
    const owned = await prisma.category.findFirst({
      where: { id: categoryId, userId: user.id, archivedAt: null },
      select: { id: true },
    });
    if (!owned) return { ok: false, message: t("noCategory") };
  }

  const count = await prisma.todo.count({ where: { userId: user.id, date } });
  if (count >= LIMITS.todosPerDay) {
    return { ok: false, message: t("perDay", { max: LIMITS.todosPerDay }) };
  }

  const last = await prisma.todo.findFirst({
    where: { userId: user.id, date },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await prisma.todo.create({
    data: {
      userId: user.id,
      content,
      date,
      categoryId,
      ...(parent && { parentId: parent.id }),
      order: (last?.order ?? -1) + 1,
    },
  });

  revalidatePath("/");
  return { ok: true };
}

export async function toggleTodo(formData: FormData) {
  const user = await requireUser();
  const id = readId(formData, "id");

  // 화면은 누른 뒤 되고 싶은 상태를 보낸다. "지금 상태를 뒤집기"로 처리하면 다른 탭에서 먼저
  // 완료해 둔 할 일을 이 탭에서 "완료"로 눌렀을 때 오히려 완료가 풀린다.
  const wanted = readId(formData, "done");
  let next: boolean;
  if (wanted === "true" || wanted === "false") {
    next = wanted === "true";
  } else {
    // 이 값을 보내기 전의 화면(배포 직후 열려 있던 탭)은 뒤집기로 처리한다.
    const todo = await prisma.todo.findFirst({
      where: { id, userId: user.id },
      select: { done: true },
    });
    if (!todo) return;
    next = !todo.done;
  }

  // 이미 그 상태면 0건으로 넘긴다. 완료 시각을 다시 찍으면 친구 소셜 목록에서 순서가 바뀐다.
  const { count } = await prisma.todo.updateMany({
    where: { id, userId: user.id, done: !next },
    // 완료 시각은 캘린더와 피드가 쓰므로 같이 기록한다.
    data: { done: next, doneAt: next ? new Date() : null },
  });

  // 친구들에게 "끝냈어요" 알림(공개 카테고리일 때만, 받기를 켠 팔로워에게). 응답을 늦추지 않게 응답 뒤에 보낸다.
  if (next && count > 0) {
    after(() =>
      notifyFollowersOfDone({ id: user.id, nickname: user.nickname }, id).catch((error) =>
        console.error("[push] 끝냄 알림을 보내지 못했다.", error),
      ),
    );
  }

  revalidatePath("/");
}

export async function updateTodo(formData: FormData) {
  const user = await requireUser();
  const id = readId(formData, "id");
  const content = readContent(formData);
  if (!content) return;

  const memo = readMemo(formData.get("memo"));
  // 메모 공개 스위치는 그 칸이 있는 화면에서만 바꾼다(스위치가 꺼져 있으면 값이 오지 않아 표시 칸으로 가린다).
  // 화면은 "메모 비공개" 스위치다(켜면 나만 본다, 기본은 공개, 2026-10-18).
  const memoPublic = formData.get("memoPublicField") === "1" ? formData.get("memoPrivate") !== "on" : undefined;
  // 카테고리는 폼에 있을 때만 바꾼다(폰에서 끌지 않고 옮기는 길). 끌어서 옮길 때(moveTodoToCategory)처럼 따로 고른 색은 버린다.
  // 보관했거나 남의 카테고리면 카테고리는 그대로 두고 글자·메모만 저장한다.
  const rawCategory = formData.get("categoryId");
  const [todo, category] = await Promise.all([
    prisma.todo.findFirst({ where: { id, userId: user.id }, select: { categoryId: true, parentId: true } }),
    typeof rawCategory === "string" && rawCategory
      ? prisma.category.findFirst({ where: { id: rawCategory, userId: user.id, archivedAt: null }, select: { id: true } })
      : null,
  ]);
  if (!todo) return;
  // 세부 할 일의 카테고리는 큰 할 일을 따른다(화면에도 고르는 칸이 없다). 큰 할 일의 카테고리가 바뀌면 세부 할 일도 따라간다.
  const moved = category !== null && category.id !== todo.categoryId && todo.parentId === null;
  await prisma.todo.updateMany({
    where: { id, userId: user.id },
    data: {
      content,
      ...(memo !== undefined && { memo }),
      ...(memoPublic !== undefined && { memoPublic }),
      ...(moved && { categoryId: category.id, color: null }),
    },
  });
  if (moved) await settleSubTodos(user.id, [id]);

  revalidatePath("/");
}

/** 지운 할 일 한 줄을 되돌릴 때 필요한 값. 날짜는 전부 문자열로 주고받는다. */
type DeletedRow = {
  id: string;
  content: string;
  date: string;
  done: boolean;
  doneAt: string | null;
  order: number;
  categoryId: string | null;
  color: string | null;
  routineId: string | null;
  memo: string | null;
  memoPublic?: boolean;
  // 세부 할 일이었으면 큰 할 일의 id(2026-11-20). 되살릴 때 그 할 일이 아직 있으면 다시 단다.
  parentId?: string | null;
  // 우선순위 화면에서 매긴 순위(2026-12-07). 지우기를 되돌리면 순위도 돌아온다.
  priority?: number | null;
  createdAt: string;
};

/** 큰 할 일을 지우면 세부 할 일도 같이 지우므로, 되돌릴 때도 같이 돌려놓는다. */
export type DeletedTodo = DeletedRow & { children?: DeletedRow[] };

function snapshotOf(todo: {
  id: string;
  content: string;
  date: Date;
  done: boolean;
  doneAt: Date | null;
  order: number;
  categoryId: string | null;
  color: string | null;
  routineId: string | null;
  memo: string | null;
  memoPublic: boolean;
  parentId: string | null;
  priority: number | null;
  createdAt: Date;
}): DeletedRow {
  return {
    id: todo.id,
    content: todo.content,
    date: formatKST(todo.date),
    done: todo.done,
    doneAt: todo.doneAt?.toISOString() ?? null,
    order: todo.order,
    categoryId: todo.categoryId,
    color: todo.color,
    routineId: todo.routineId,
    memo: todo.memo,
    memoPublic: todo.memoPublic,
    parentId: todo.parentId,
    priority: todo.priority,
    createdAt: todo.createdAt.toISOString(),
  };
}

/**
 * 확인창 없이 바로 지운다. 대신 지운 내용을 돌려줘서 화면이 "되돌리기"를 띄운다.
 * 루틴이 만든 할 일이면 그 날을 건너뛴다고 남긴다. 남기지 않으면 화면을 다시
 * 그리는 순간 "없으니 만든다"가 돌아서 지운 할 일이 바로 되살아난다.
 */
export async function deleteTodo(id: string): Promise<DeletedTodo | null> {
  const user = await requireUser();
  // 서버 액션의 인자는 무엇이든 올 수 있다. 문자열이 아닌 값(Prisma 조건 객체)이 where에 그대로 들어가지 않게 모양을 먼저 본다.
  if (!isId(id)) return null;

  const todo = await prisma.todo.findFirst({ where: { id, userId: user.id }, include: { children: { orderBy: { order: "asc" } } } });
  if (!todo) return null;

  await prisma.$transaction([
    // 세부 할 일은 큰 할 일과 같이 지운다(되돌리기가 함께 되살린다).
    prisma.todo.deleteMany({ where: { parentId: todo.id, userId: user.id } }),
    prisma.todo.delete({ where: { id: todo.id } }),
    ...(todo.routineId
      ? [
          prisma.routineSkip.createMany({
            data: [{ routineId: todo.routineId, date: todo.date }],
            skipDuplicates: true,
          }),
        ]
      : []),
  ]);

  revalidatePath("/");

  return { ...snapshotOf(todo), ...(todo.children.length > 0 && { children: todo.children.map(snapshotOf) }) };
}

/**
 * 방금 지운 할 일을 되살린다. 값은 브라우저에서 오므로 그대로 믿지 않는다.
 * 카테고리와 루틴은 본인 것일 때만 다시 붙이고, 같은 id가 이미 있으면 만들지 않는다.
 * 할 일에 달려 있던 반응은 지울 때 함께 사라져서 돌아오지 않는다.
 */
export async function restoreTodo(snapshot: DeletedTodo): Promise<string | void> {
  const user = await requireUser();

  if (!isId(snapshot.id) || typeof snapshot.content !== "string") return;
  const content = snapshot.content.trim().slice(0, MAX_CONTENT_LENGTH);
  if (!content) return;

  // 세부 할 일을 되살릴 때 큰 할 일이 아직 있으면 다시 단다(날짜·카테고리는 큰 할 일을 따른다). 없으면 보통 할 일로 되살린다.
  const parent =
    isId(snapshot.parentId)
      ? await prisma.todo.findFirst({ where: { id: snapshot.parentId, userId: user.id, parentId: null }, select: { id: true, date: true, categoryId: true } })
      : null;
  const date = parent ? parent.date : readDay(snapshot.date);
  if (!date) return;
  // 되돌리기도 새로 만드는 것(addTodo)과 같은 날짜 범위만 받는다. 서버 액션을 직접 불러 아무 날짜에나 하루 상한만큼씩 쌓지 못하게 한다.
  if (Math.abs(daysBetween(todayIn(user.timezone), date)) > LIMITS.todoDays) {
    return (await getT(todoMessages))("tooFar");
  }

  // 세부 할 일은 큰 할 일을 되살릴 때만 같이 돌아온다(브라우저가 준 값이라 모양을 다시 확인한다).
  const kids = parent || !Array.isArray(snapshot.children) ? [] : snapshot.children.slice(0, LIMITS.todosPerDay).filter((kid) => isId(kid.id) && typeof kid.content === "string" && kid.content.trim() !== "");

  // 되돌리기도 새로 만드는 것과 같은 상한을 지킨다. 지우고 그 사이 다른 걸 적어 꽉 찼을 수 있다.
  const count = await prisma.todo.count({ where: { userId: user.id, date } });
  if (count + 1 + kids.length > LIMITS.todosPerDay) {
    return (await getT(todoMessages))("perDay", { max: LIMITS.todosPerDay });
  }

  const [ownedCategory, routine] = await Promise.all([
    snapshot.categoryId
      ? prisma.category.findFirst({
          where: { id: snapshot.categoryId, userId: user.id },
          select: { id: true },
        })
      : null,
    snapshot.routineId
      ? prisma.routine.findFirst({
          where: { id: snapshot.routineId, userId: user.id },
          select: { id: true },
        })
      : null,
  ]);

  const category = parent ? { id: parent.categoryId } : ownedCategory;

  try {
    await prisma.$transaction([
      ...(routine
        ? [
            prisma.routineSkip.deleteMany({
              where: { routineId: routine.id, date },
            }),
          ]
        : []),
      prisma.todo.create({
        data: {
          id: snapshot.id,
          userId: user.id,
          content,
          date,
          done: snapshot.done === true,
          doneAt: snapshot.done === true ? readInstant(snapshot.doneAt, new Date()) : null,
          order: Number.isInteger(snapshot.order) ? snapshot.order : 0,
          categoryId: category?.id ?? null,
          color:
            snapshot.color && isHexColor(snapshot.color)
              ? snapshot.color
              : null,
          routineId: routine?.id ?? null,
          memo: readMemo(snapshot.memo) ?? null,
          memoPublic: snapshot.memoPublic === true,
          ...(parent && { parentId: parent.id }),
          // 세부 할 일로 다시 달리면 순위는 큰 할 일을 따르므로 버린다.
          priority: !parent && Number.isInteger(snapshot.priority) && Number(snapshot.priority) > 0 ? snapshot.priority : null,
          createdAt: readInstant(snapshot.createdAt, new Date()),
        },
      }),
      ...(kids.length > 0
        ? [
            prisma.todo.createMany({
              data: kids.map((kid) => ({
                id: kid.id,
                userId: user.id,
                parentId: snapshot.id,
                content: kid.content.trim().slice(0, MAX_CONTENT_LENGTH),
                date,
                done: kid.done === true,
                doneAt: kid.done === true ? readInstant(kid.doneAt, new Date()) : null,
                order: Number.isInteger(kid.order) ? kid.order : 0,
                categoryId: category?.id ?? null,
                memo: readMemo(kid.memo) ?? null,
                memoPublic: kid.memoPublic === true,
                createdAt: readInstant(kid.createdAt, new Date()),
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  } catch (error) {
    // 두 번 눌렀거나 이미 되살아난 경우. 같은 할 일을 둘로 만들지 않는다.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      console.warn("[todo] 이미 되살린 할 일이다.", snapshot.id);
      return;
    }
    throw error;
  }

  revalidatePath("/");
}

export type TodoMove = { ok: true; message: string } | { ok: false; message: string };

/**
 * 할 일을 다른 날로 옮긴다. 옮긴 날의 맨 아래에 붙고, 완료 여부·색·메모·받은 반응은 그대로다.
 *
 * 루틴이 만든 할 일은 루틴에서 떼어 보통 할 일로 옮기고, 원래 날은 건너뛴다고 남긴다. 떼지 않으면 원래 날을
 * 다시 여는 순간 루틴이 "없으니 만든다"로 되살리고, 옮긴 날에 같은 루틴 할 일이 있으면 unique 제약에 걸린다.
 */
export async function moveTodo(id: string, day: string): Promise<TodoMove> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  if (!isId(id)) return { ok: false, message: t("todoNotFound") };
  const date = readDay(day);
  if (!date) return { ok: false, message: t("pickMoveDate") };
  if (Math.abs(daysBetween(todayIn(user.timezone), date)) > LIMITS.todoDays) {
    return { ok: false, message: t("moveTooFar") };
  }

  const todo = await prisma.todo.findFirst({
    where: { id, userId: user.id },
    select: { date: true, routineId: true, parentId: true },
  });
  if (!todo) return { ok: false, message: t("todoNotFound") };
  // 세부 할 일은 큰 할 일과 같은 날에 있어야 해서 따로 옮기지 못한다(화면에도 옮기는 칸이 없다, 2026-11-20).
  if (todo.parentId) return { ok: false, message: t("childNoMove") };
  if (isSameKSTDate(todo.date, date)) return { ok: false, message: t("sameDayMove") };

  // 안 끝낸 세부 할 일은 큰 할 일을 따라가므로 그 자리도 있어야 한다. 끝낸 세부 할 일은 그 날의 기록이라 남는다.
  const following = await prisma.todo.count({ where: { parentId: id, userId: user.id, done: false } });
  const count = await prisma.todo.count({ where: { userId: user.id, date } });
  if (count + 1 + following > LIMITS.todosPerDay) {
    return { ok: false, message: t("dayFull", { max: LIMITS.todosPerDay }) };
  }
  const last = await prisma.todo.findFirst({
    where: { userId: user.id, date },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await prisma.$transaction([
    prisma.todo.updateMany({
      where: { id, userId: user.id },
      data: { date, order: (last?.order ?? -1) + 1, routineId: null },
    }),
    ...(todo.routineId
      ? [
          prisma.routineSkip.createMany({
            data: [{ routineId: todo.routineId, date: todo.date }],
            skipDuplicates: true,
          }),
        ]
      : []),
  ]);
  await settleSubTodos(user.id, [id]);

  revalidatePath("/");
  return { ok: true, message: t("movedTo", { date: formatMonthDay(await getLocale(), date) }) };
}

/**
 * 이미 끝낸 할 일을 다른 날에 "또 하기". 옮기는 것이 아니라 베끼는 것이다: 끝낸 기록은 그 날에 그대로 두고, 같은 내용·카테고리·
 * 색·메모의 새 할 일(안 끝낸 상태)을 그 날에 더한다. 루틴 표시는 가져가지 않는다(루틴 할 일이 아니라 보통 할 일이 된다).
 * 끝낸 일만 베낀다. 안 끝낸 일은 옮기기(moveTodo)를 쓴다.
 */
export async function repeatTodo(id: string, day: string): Promise<TodoMove> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  if (!isId(id)) return { ok: false, message: t("todoNotFound") };
  const date = readDay(day);
  if (!date) return { ok: false, message: t("pickDate") };
  if (Math.abs(daysBetween(todayIn(user.timezone), date)) > LIMITS.todoDays) {
    return { ok: false, message: t("againTooFar") };
  }

  const todo = await prisma.todo.findFirst({
    where: { id, userId: user.id },
    select: { date: true, done: true, content: true, memo: true, memoPublic: true, color: true, parentId: true, category: { select: { id: true, archivedAt: true } } },
  });
  if (!todo) return { ok: false, message: t("todoNotFound") };
  // 끝낸 세부 할 일만 따로 다른 날에 또 하는 것은 꼬리를 잃은 할 일이 된다. 큰 할 일을 또 한다(2026-11-20).
  if (todo.parentId) return { ok: false, message: t("childNoMove") };
  if (!todo.done) return { ok: false, message: t("onlyDone") };
  if (isSameKSTDate(todo.date, date)) return { ok: false, message: t("sameDayAgain") };

  const count = await prisma.todo.count({ where: { userId: user.id, date } });
  if (count >= LIMITS.todosPerDay) {
    return { ok: false, message: t("dayFull", { max: LIMITS.todosPerDay }) };
  }
  const last = await prisma.todo.findFirst({
    where: { userId: user.id, date },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await prisma.todo.create({
    data: {
      userId: user.id,
      date,
      content: todo.content,
      memo: todo.memo,
      memoPublic: todo.memoPublic,
      color: todo.color,
      // 보관한 카테고리에는 새로 적지 않는다. 그때는 카테고리 없음으로 둔다.
      categoryId: todo.category && !todo.category.archivedAt ? todo.category.id : null,
      order: (last?.order ?? -1) + 1,
    },
  });

  revalidatePath("/");
  return { ok: true, message: t("addedAgain", { date: formatMonthDay(await getLocale(), date) }) };
}

/** 한꺼번에 옮긴 할 일을 되돌릴 때 필요한 값. 옮기기 전의 날·순서·루틴 연결. */
// parentId는 옮기기 전의 큰 할 일(세부 할 일이 혼자 옮겨 가며 연결이 끊긴 경우 되돌릴 때 다시 잇는다), detached는 큰 할 일이 떠나며 남은 끝낸 세부 할 일의 끊긴 연결이다(2026-11-20).
export type UndoneSnapshot = {
  from: string;
  to: string;
  todos: { id: string; order: number; routineId: string | null; parentId?: string | null }[];
  detached?: Detached[];
};
export type UndoneMove = { ok: boolean; message: string; undo?: UndoneSnapshot };

/**
 * 지난 날의 안 끝낸 할 일을 모두 오늘로 옮긴다("모두 오늘 하기"). 오늘이 하루 상한(150개)에 차 있으면 들어가는 만큼만 옮기고 남은 수를 알린다.
 * 화면에 보이는 순서(order)대로 오늘 맨 아래에 붙는다. 루틴 할 일은 moveTodo와 같이 루틴에서 떼고 원래 날을 건너뛴다고 남긴다.
 * 오늘은 옮기지 않는다(오늘 할 일을 오늘로 옮기는 일이 된다). 앞날에 미리 적어 둔 안 끝낸 일은 오늘로 당겨 온다.
 */
async function moveUndone(fromDay: string, to: "today" | "tomorrow"): Promise<UndoneMove> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const from = readDay(fromDay);
  if (!from) return { ok: false, message: t("dateUnreadable") };
  const now = todayIn(user.timezone);
  let today: Date; // 옮겨 갈 날(이름은 아래 코드가 그대로 쓴다)
  if (to === "today") {
    // 지난 날의 못 한 일도, 미리 계획해 둔 앞날의 일도 오늘로 당겨 올 수 있다(앞날은 2026-10-14 요청). 오늘 자신은 옮길 것이 없다.
    if (daysBetween(from, now) === 0) return { ok: false, message: t("alreadyToday") };
    today = now;
  } else {
    // 오늘 못 끝낸 일을 모두 내일로 넘긴다(2026-10-14 요청). 오늘 화면에서만 쓴다.
    if (daysBetween(from, now) !== 0) return { ok: false, message: t("onlyTodayToTomorrow") };
    today = addDays(now, 1);
  }

  const [undone, todayCount, last] = await Promise.all([
    prisma.todo.findMany({
      where: { userId: user.id, date: from, done: false },
      orderBy: { order: "asc" },
      select: { id: true, routineId: true, order: true, parentId: true },
    }),
    prisma.todo.count({ where: { userId: user.id, date: today } }),
    prisma.todo.findFirst({ where: { userId: user.id, date: today }, orderBy: { order: "desc" }, select: { order: true } }),
  ]);
  if (undone.length === 0) return { ok: false, message: t("nothingToMove") };

  const room = Math.max(0, LIMITS.todosPerDay - todayCount);
  // 큰 할 일과 그 밑의 안 끝낸 세부 할 일은 한 덩어리로 옮긴다. 큰 할 일이 이미 끝나서 남는 세부 할 일은 혼자 옮겨 가며 연결이 끊긴다(2026-11-20).
  const undoneIds = new Set(undone.map((todo) => todo.id));
  const kidsOf = new Map<string, typeof undone>();
  for (const todo of undone) {
    if (todo.parentId && undoneIds.has(todo.parentId)) kidsOf.set(todo.parentId, [...(kidsOf.get(todo.parentId) ?? []), todo]);
  }
  const moving: typeof undone = [];
  for (const head of undone.filter((todo) => !todo.parentId || !undoneIds.has(todo.parentId))) {
    const group = [head, ...(kidsOf.get(head.id) ?? [])];
    if (moving.length + group.length <= room) moving.push(...group);
  }
  if (moving.length === 0) return { ok: false, message: t(to === "today" ? "todayFull" : "tomorrowFull", { max: LIMITS.todosPerDay }) };
  const movingIds = new Set(moving.map((todo) => todo.id));
  const start = (last?.order ?? -1) + 1;

  await prisma.$transaction([
    ...moving.map((todo, index) =>
      prisma.todo.updateMany({
        // 그 사이 다른 탭에서 끝냈거나 옮긴 할 일은 건드리지 않는다.
        where: { id: todo.id, userId: user.id, date: from, done: false },
        data: { date: today, order: start + index, routineId: null, ...(todo.parentId && !movingIds.has(todo.parentId) && { parentId: null }) },
      }),
    ),
    prisma.routineSkip.createMany({
      data: moving.flatMap((todo) => (todo.routineId ? [{ routineId: todo.routineId, date: from }] : [])),
      skipDuplicates: true,
    }),
  ]);
  // 큰 할 일이 떠나면 그 날에 남는 끝낸 세부 할 일은 기록이라 연결만 끊는다.
  const detached = await settleSubTodos(user.id, [...movingIds]);

  revalidatePath("/");
  const left = undone.length - moving.length;
  return {
    ok: true,
    // 버튼 한 번에 바로 옮기므로 잘못 눌렀을 때 알림에서 되돌린다(restoreUndone).
    undo: { from: formatKST(from), to: formatKST(today), todos: moving, detached },
    message:
      left > 0
        ? t(to === "today" ? "movedSomeToday" : "movedSomeTomorrow", { moved: moving.length, left })
        : t(to === "today" ? "movedAllToday" : "movedAllTomorrow", { count: moving.length }),
  };
}

/**
 * 한꺼번에 옮긴 것을 되돌린다. 원래 날·순서·루틴 연결로 돌리고, 옮기며 남긴 "루틴 건너뜀"도 지운다.
 * 값은 브라우저에서 오므로 본인 것이고 아직 옮겨 간 날에 그대로 있는(끝내지도 다시 옮기지도 않은) 할 일만 돌린다.
 */
export async function restoreUndone(snapshot: UndoneSnapshot): Promise<string | void> {
  const user = await requireUser();
  const from = readDay(snapshot.from);
  const to = readDay(snapshot.to);
  if (!from || !to || !Array.isArray(snapshot.todos)) return;
  const todos = snapshot.todos
    .slice(0, LIMITS.todosPerDay)
    .filter((todo) => isId(todo.id) && Number.isInteger(todo.order) && (todo.routineId === null || isId(todo.routineId)) && (todo.parentId == null || isId(todo.parentId)));
  const detached = (Array.isArray(snapshot.detached) ? snapshot.detached : []).slice(0, LIMITS.todosPerDay).filter((item) => isId(item.id) && isId(item.parentId));
  const routineIds = todos.flatMap((todo) => (todo.routineId ? [todo.routineId] : []));
  const parentIds = [...new Set([...todos.flatMap((todo) => (todo.parentId ? [todo.parentId] : [])), ...detached.map((item) => item.parentId)])];
  const [routines, parents] = await Promise.all([
    prisma.routine.findMany({ where: { id: { in: routineIds }, userId: user.id }, select: { id: true } }),
    // 다시 이을 큰 할 일은 내 것이고 그 자신이 세부 할 일이 아닐 때만 받는다(브라우저가 준 id를 믿지 않는다).
    prisma.todo.findMany({ where: { id: { in: parentIds }, userId: user.id, parentId: null }, select: { id: true } }),
  ]);
  const owned = new Set(routines.map((routine) => routine.id));
  const ownedParents = new Set(parents.map((parent) => parent.id));
  await prisma.$transaction([
    prisma.routineSkip.deleteMany({ where: { routineId: { in: [...owned] }, date: from } }),
    ...todos.map((todo) =>
      prisma.todo.updateMany({
        where: { id: todo.id, userId: user.id, date: to, done: false },
        data: {
          date: from,
          order: todo.order,
          routineId: todo.routineId && owned.has(todo.routineId) ? todo.routineId : null,
          parentId: todo.parentId && ownedParents.has(todo.parentId) ? todo.parentId : null,
        },
      }),
    ),
    // 큰 할 일이 떠나며 끊겼던 끝낸 세부 할 일을 다시 잇는다(그 사이 연결이 바뀐 것은 건드리지 않는다).
    ...detached
      .filter((item) => ownedParents.has(item.parentId))
      .map((item) => prisma.todo.updateMany({ where: { id: item.id, userId: user.id, parentId: null, date: from }, data: { parentId: item.parentId } })),
  ]);
  await settleSubTodos(user.id, [...todos.map((todo) => todo.id), ...detached.map((item) => item.parentId)]);
  revalidatePath("/");
}

/** 오늘이 아닌 날(지난 날·앞날)의 안 끝낸 일을 모두 오늘로. */
export async function moveUndoneToToday(fromDay: string): Promise<UndoneMove> {
  return moveUndone(fromDay, "today");
}

/** 오늘의 안 끝낸 일을 모두 내일로. */
export async function moveUndoneToTomorrow(fromDay: string): Promise<UndoneMove> {
  return moveUndone(fromDay, "tomorrow");
}

/**
 * 미래 날짜의 "예정" 루틴을 체크한 경우. 이때 처음으로 행을 만든다.
 * 미리 만들어두지 않는 이유는 docs/decisions.md 참고.
 */
export async function completeScheduledRoutine(formData: FormData) {
  const user = await requireUser();
  const routineId = readId(formData, "routineId");
  const date = readDay(readId(formData, "date"));
  if (!date) return;

  const routine = await prisma.routine.findFirst({
    where: { id: routineId, userId: user.id },
    select: {
      content: true,
      categoryId: true,
      freq: true,
      byWeekday: true,
      byMonthday: true,
      startDate: true,
      endDate: true,
      pausedAt: true,
    },
  });
  if (!routine) return;

  const ahead = daysBetween(todayIn(user.timezone), date);
  if (ahead <= 0 || ahead > MAX_SCHEDULED_DAYS || !matchesRule(routine, date)) return;

  const count = await prisma.todo.count({ where: { userId: user.id, date } });
  if (count >= LIMITS.todosPerDay) return;

  const skipped = await prisma.routineSkip.findUnique({
    where: { routineId_date: { routineId, date } },
    select: { routineId: true },
  });
  if (skipped) return;

  const last = await prisma.todo.findFirst({
    where: { userId: user.id, date },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await prisma.todo.createMany({
    data: [
      {
        userId: user.id,
        date,
        content: routine.content,
        categoryId: routine.categoryId,
        routineId,
        order: (last?.order ?? -1) + 1,
        done: true,
        doneAt: new Date(),
      },
    ],
    // 같은 순간에 두 번 눌러도 unique 제약이 막는다.
    skipDuplicates: true,
  });

  revalidatePath("/");
}

/**
 * 드래그로 순서를 바꾼 뒤, 화면에 보이는 순서를 그대로 저장한다.
 * 화면이 카테고리별로 나뉘어 있으므로 하루치 전부가 아니라 한 묶음만 온다.
 * 그 묶음이 원래 차지하고 있던 자리(order 값)를 그대로 두고 안에서만 다시 배정한다.
 * 그래야 다른 카테고리 할 일들의 위치가 흔들리지 않는다.
 */
// 하루에 한 카테고리에 이보다 많이 적는 사람은 없다. 넘으면 조작된 요청이다.
const MAX_REORDER = 500;

export async function reorderTodos(date: string, ids: string[]) {
  const user = await requireUser();
  const day = readDay(date);
  const orderedIds = readIdList(ids, MAX_REORDER);
  if (!day || !orderedIds || orderedIds.length === 0) return;

  // 남의 할 일이나 다른 날짜의 id가 섞여 들어오면 전부 무시한다.
  const owned = await prisma.todo.findMany({
    where: { userId: user.id, date: day, id: { in: orderedIds } },
    select: { id: true, order: true },
  });

  if (owned.length !== orderedIds.length) return;
  if (new Set(orderedIds).size !== orderedIds.length) return;

  const slots = owned.map((todo) => todo.order).sort((a, b) => a - b);

  await prisma.$transaction(
    orderedIds.map((id, index) =>
      // 도중에 다른 탭에서 지운 할 일이 있어도 나머지는 저장한다(update는 트랜잭션 전체를 실패시킨다).
      prisma.todo.updateMany({ where: { id, userId: user.id }, data: { order: slots[index] } }),
    ),
  );

  revalidatePath("/");
}

/**
 * 할 일을 끌어 다른 카테고리 묶음으로 옮긴다. 옮긴 뒤 그 묶음의 화면 순서(orderedIds, 옮긴 할 일 포함)도 같이 저장한다.
 * 카테고리가 바뀌면 할 일에 따로 골라 둔 색은 버린다(새 카테고리의 색을 따르게). categoryId가 null이면 "카테고리 없음" 묶음이다.
 * 보관한 카테고리나 남의 카테고리로는 옮기지 않는다. 같은 날 한 묶음에서만 쓴다(날짜가 다르면 무시).
 */
export async function moveTodoToCategory(
  date: string,
  id: string,
  categoryId: string | null,
  ids: string[],
): Promise<void> {
  const user = await requireUser();
  const day = readDay(date);
  const orderedIds = readIdList(ids, MAX_REORDER);
  if (!day || !orderedIds || !orderedIds.includes(id) || new Set(orderedIds).size !== orderedIds.length) return;

  if (categoryId !== null) {
    const category = await prisma.category.findFirst({
      where: { id: categoryId, userId: user.id, archivedAt: null },
      select: { id: true },
    });
    if (!category) return;
  }

  const owned = await prisma.todo.findMany({
    where: { userId: user.id, date: day, id: { in: orderedIds } },
    select: { id: true, order: true, parentId: true },
  });
  if (owned.length !== orderedIds.length) return;
  // 세부 할 일은 판의 줄이 아니라 큰 할 일 밑에 달려 있어 끌어 옮기지 않는다(2026-11-20).
  if (owned.some((todo) => todo.parentId)) return;

  // 옮긴 할 일이 원래 차지하던 자리도 이 묶음의 자리에 섞어 다시 배정한다. 원래 묶음의 나머지 자리는 그대로다.
  const slots = owned.map((todo) => todo.order).sort((a, b) => a - b);

  await prisma.$transaction([
    prisma.todo.updateMany({
      where: { id, userId: user.id },
      data: { categoryId, color: null },
    }),
    ...orderedIds.map((todoId, index) =>
      prisma.todo.updateMany({ where: { id: todoId, userId: user.id }, data: { order: slots[index] } }),
    ),
  ]);
  // 큰 할 일의 카테고리가 바뀌었으니 세부 할 일도 따라간다.
  await settleSubTodos(user.id, [id]);

  revalidatePath("/");
}
