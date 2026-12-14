"use server";

import { revalidatePath } from "next/cache";

import { parseKSTDate, todayIn } from "@/lib/date";
import type { Translate } from "@/lib/i18n";
import { formatMonthDay } from "@/lib/i18n/format";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";
import { getLocale, getT } from "@/lib/i18n/server";
import { isId } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { requireUser } from "@/lib/session";
import {
  addStashed,
  type DeletedStash,
  deleteStashed,
  isReturnDayOk,
  restoreStashed,
  type StashFailure,
  stashTodo,
  type StashUndo,
  takeOutStashed,
  unstashTodo,
  updateStashed,
  withinTodoDays,
} from "@/lib/stash";

/** 할 일 보관함(2026-12-14)의 서버 액션. 규칙은 lib/stash.ts가 갖고, 여기는 폼을 읽고 알릴 말을 고른다. */

export type StashActionResult = { ok: true; message: string } | { ok: false; message: string };

type T = Translate<keyof typeof todoMessages.ko>;

function failureMessage(t: T, reason: StashFailure): string {
  switch (reason) {
    case "notFound":
      return t("todoNotFound");
    case "done":
      return t("stashDoneTodo");
    case "child":
      return t("stashChildTodo");
    case "stashFull":
      return t("stashFull", { max: LIMITS.stash });
    case "dayFull":
      return t("dayFull", { max: LIMITS.todosPerDay });
    case "tooFar":
      return t("moveTooFar");
    case "badCategory":
      return t("noCategory");
    case "empty":
      return t("writeTodo");
  }
}

/** 폼에서 온 날짜. 읽을 수 없으면 null(오래 열어 둔 창이 오류 화면을 띄우지 않게). */
function readDay(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    return parseKSTDate(value);
  } catch (error) {
    console.warn("[stash] 날짜를 읽지 못했다.", value, error);
    return null;
  }
}

/** 할 일을 보관함에 넣는다. 잘못 눌렀을 때 알림에서 되돌릴 수 있게 되돌리기 값을 같이 돌려준다. */
export async function stashTodoAction(id: string): Promise<{ ok: true; message: string; undo: StashUndo } | { ok: false; message: string }> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const result = await stashTodo(user.id, id);
  if (!result.ok) return { ok: false, message: failureMessage(t, result.reason) };
  revalidatePath("/");
  return { ok: true, message: t("stashedTodo"), undo: result.undo };
}

export async function undoStashAction(undo: StashUndo): Promise<string | void> {
  const user = await requireUser();
  const result = await unstashTodo(user.id, undo);
  revalidatePath("/");
  if (!result.ok) return failureMessage(await getT(todoMessages), result.reason);
}

/** 보관함에 날짜 없이 바로 적는다. */
export async function addStashAction(formData: FormData): Promise<StashActionResult> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const content = formData.get("content");
  const categoryId = formData.get("categoryId");
  const result = await addStashed(user.id, {
    content: typeof content === "string" ? content : "",
    categoryId: typeof categoryId === "string" ? categoryId : null,
  });
  if (!result.ok) return { ok: false, message: failureMessage(t, result.reason) };
  revalidatePath("/");
  return { ok: true, message: t("stashAdded") };
}

/** 보관함 할 일의 글자·카테고리·다시 꺼낼 날을 고친다. 다시 꺼낼 날이 비어 있으면 지운다. */
export async function updateStashAction(formData: FormData): Promise<StashActionResult> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const id = formData.get("id");
  const content = formData.get("content");
  const categoryId = formData.get("categoryId");
  const rawReturn = formData.get("returnOn");
  let returnOn: Date | null = null;
  if (typeof rawReturn === "string" && rawReturn !== "") {
    returnOn = readDay(rawReturn);
    if (!returnOn || !isReturnDayOk(returnOn, user.timezone)) return { ok: false, message: t("stashReturnRange") };
  }
  const result = await updateStashed(user.id, typeof id === "string" ? id : "", {
    content: typeof content === "string" ? content : undefined,
    categoryId: typeof categoryId === "string" ? categoryId || null : undefined,
    returnOn,
  });
  if (!result.ok) return { ok: false, message: failureMessage(t, result.reason) };
  revalidatePath("/");
  return { ok: true, message: t("stashSaved") };
}

/** 보관함 할 일을 고른 날의 할 일로 꺼낸다. */
export async function takeOutStashAction(id: string, day: string): Promise<StashActionResult> {
  const user = await requireUser();
  const t = await getT(todoMessages);
  const date = readDay(day);
  if (!date) return { ok: false, message: t("pickMoveDate") };
  if (!withinTodoDays(date, user.timezone)) return { ok: false, message: t("moveTooFar") };
  const result = await takeOutStashed(user.id, id, date);
  if (!result.ok) return { ok: false, message: failureMessage(t, result.reason) };
  revalidatePath("/");
  const isToday = date.getTime() === todayIn(user.timezone).getTime();
  return { ok: true, message: isToday ? t("stashTakenToday") : t("stashTakenTo", { date: formatMonthDay(await getLocale(), date) }) };
}

export async function deleteStashAction(id: string): Promise<DeletedStash | null> {
  const user = await requireUser();
  if (!isId(id)) return null;
  const snapshot = await deleteStashed(user.id, id);
  revalidatePath("/");
  return snapshot;
}

export async function restoreStashAction(snapshot: DeletedStash): Promise<string | void> {
  const user = await requireUser();
  const reason = await restoreStashed(user.id, user.timezone, snapshot);
  revalidatePath("/");
  if (reason) return failureMessage(await getT(todoMessages), reason);
}
