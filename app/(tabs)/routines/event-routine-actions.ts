"use server";

import { Prisma, type RoutineFreq } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { DEFAULT_EVENT_COLOR, isHexColor } from "@/lib/colors";
import { formatKST, parseKSTDate, todayIn } from "@/lib/date";
import { resolveEventCategory } from "@/lib/event-category";
import { parseTime } from "@/lib/event-time";
import type { Translate } from "@/lib/i18n";
import { events as eventMessages } from "@/lib/i18n/messages/events";
import { getT } from "@/lib/i18n/server";
import { isId } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { prisma } from "@/lib/prisma";
import { hasRuleForm, readRuleForm } from "@/lib/routine-rule-form";
import { requireUser } from "@/lib/session";

/**
 * 반복 일정(일정 루틴). 할 일 루틴과 같은 루틴 화면에서 만들고, 상한(LIMITS.routines)도 둘을 합쳐 센다.
 * 규칙만 저장하고 화면이 날짜로 펼친다(lib/event-routine.ts).
 */
type EventT = Translate<keyof (typeof eventMessages)["ko"] & string>;

const MAX_TITLE_LENGTH = 100;
const FREQS: RoutineFreq[] = ["DAILY", "WEEKLY", "MONTHLY"];

export type EventRoutineFormState = { message: string; ok?: boolean } | null;

function readText(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}

function readDate(value: string): Date | null {
  if (!value) return null;
  try {
    return parseKSTDate(value);
  } catch (error) {
    console.error("[event-routine] 날짜 형식이 잘못됐다.", error);
    return null;
  }
}

/** 이름·색·시각. 만들 때와 고칠 때 같이 쓴다. 문제가 있으면 보여 줄 문장을 돌려준다. */
function readLook(
  formData: FormData,
  t: EventT,
): { title: string; color: string; startTime: number | null; endTime: number | null; isPublic: boolean } | string {
  const title = readText(formData, "title").slice(0, MAX_TITLE_LENGTH);
  if (!title) return t("titleRequired");
  const rawColor = readText(formData, "color");
  // "#rrggbb" 꼴만 받는다(2026-10-19). 색이 아닌 글이 style로 들어가지 않게 모양을 엄격히 본다.
  const color = rawColor ? (isHexColor(rawColor) ? rawColor.toLowerCase() : null) : DEFAULT_EVENT_COLOR;
  if (!color) return t("pickColor");
  const startTime = parseTime(readText(formData, "startTime"));
  const endTime = parseTime(readText(formData, "endTime"));
  if (startTime === undefined || endTime === undefined) return t("timeAgain");
  if (startTime === null && endTime !== null) return t("startTimeFirst");
  if (startTime !== null && endTime !== null && endTime < startTime) return t("endBeforeStartTime");
  // 화면은 "비공개" 스위치다(켜면 나만 본다, 기본은 공개, 2026-10-18). 꺼져 있으면 값이 오지 않는다.
  return { title, color, startTime, endTime, isPublic: formData.get("isPrivate") !== "on" };
}

async function routineCount(userId: string): Promise<number> {
  const [todos, events] = await Promise.all([
    prisma.routine.count({ where: { userId } }),
    prisma.eventRoutine.count({ where: { userId } }),
  ]);
  return todos + events;
}

function refresh() {
  revalidatePath("/routines");
  revalidatePath("/");
}

export async function createEventRoutine(
  _previous: EventRoutineFormState,
  formData: FormData,
): Promise<EventRoutineFormState> {
  const user = await requireUser();
  const t = await getT(eventMessages);
  const look = readLook(formData, t);
  if (typeof look === "string") return { message: look };

  // 요일이나 날짜를 하나도 고르지 않으면 한 번도 뜨지 않는다. 만들지 않는다.
  const rule = readRuleForm(formData, todayIn(user.timezone));
  if (typeof rule === "string") return { message: t(rule) };

  if ((await routineCount(user.id)) >= LIMITS.routines) {
    return { message: t("routinesTooMany", { max: LIMITS.routines }) };
  }

  // 내 색(이름 붙은 색)을 골랐으면 그 색이 반복 일정의 색이 된다(2026-11-26).
  const picked = await resolveEventCategory(user.id, formData, look.color);
  await prisma.eventRoutine.create({
    data: { userId: user.id, ...look, color: picked.color ?? look.color, categoryId: picked.categoryId ?? null, ...rule },
  });
  refresh();
  return { message: t("repeatCreated"), ok: true };
}

export type EventRoutineEdit = { ok: true } | { ok: false; message: string };

/**
 * 이름·색·시각과 반복 규칙(주기·요일·날짜·기간)을 고친다. 만들 때와 같은 칸이다(2026-11-05 요청, 할 일 루틴 고치기와 같다).
 * 반복 일정은 규칙만 저장하고 화면이 날짜로 펼치므로 지난 날과 앞날 모두 바뀐 이름·규칙으로 보인다. 규칙 칸이 안 오면(옛 화면) 규칙은 그대로 둔다.
 */
export async function updateEventRoutine(formData: FormData): Promise<EventRoutineEdit> {
  const user = await requireUser();
  const t = await getT(eventMessages);
  const look = readLook(formData, t);
  if (typeof look === "string") return { ok: false, message: look };

  const id = readText(formData, "id");
  const existing = await prisma.eventRoutine.findFirst({ where: { id, userId: user.id }, select: { startDate: true } });
  if (!existing) return { ok: false, message: t("repeatNotFound") };
  const rule = hasRuleForm(formData) ? readRuleForm(formData, existing.startDate) : null;
  if (typeof rule === "string") return { ok: false, message: t(rule) };

  const picked = await resolveEventCategory(user.id, formData, look.color);
  const { count } = await prisma.eventRoutine.updateMany({
    where: { id, userId: user.id },
    data: { ...look, color: picked.color ?? look.color, categoryId: picked.categoryId, ...rule },
  });
  if (count === 0) return { ok: false, message: t("repeatNotFound") };
  refresh();
  return { ok: true };
}

export async function toggleEventRoutinePause(formData: FormData) {
  const user = await requireUser();
  // 화면이 누른 뒤의 상태를 보낸다. 뒤집기로 처리하면 다른 탭에서 먼저 바꾼 것을 되돌린다.
  const pause = readText(formData, "paused") === "true";
  await prisma.eventRoutine.updateMany({
    where: { id: readText(formData, "id"), userId: user.id, pausedAt: pause ? null : { not: null } },
    data: { pausedAt: pause ? new Date() : null },
  });
  refresh();
}

export async function endEventRoutineToday(formData: FormData) {
  const user = await requireUser();
  await prisma.eventRoutine.updateMany({
    where: { id: readText(formData, "id"), userId: user.id },
    data: { endDate: todayIn(user.timezone) },
  });
  refresh();
}

/** 홈에서 반복 일정의 그 날 하나만 뺀다. 되돌리기는 includeEventOccurrence. */
export async function skipEventOccurrence(target: { routineId: string; date: string }): Promise<{ routineId: string; date: string } | null> {
  const user = await requireUser();
  const date = readDate(target.date);
  if (!isId(target.routineId) || !date) return null;
  const owned = await prisma.eventRoutine.findFirst({ where: { id: target.routineId, userId: user.id }, select: { id: true } });
  if (!owned) return null;
  await prisma.eventRoutineSkip.createMany({ data: [{ eventRoutineId: owned.id, date }], skipDuplicates: true });
  refresh();
  return { routineId: owned.id, date: formatKST(date) };
}

export async function includeEventOccurrence(target: { routineId: string; date: string }): Promise<void> {
  const user = await requireUser();
  const date = readDate(target.date);
  if (!isId(target.routineId) || !date) return;
  await prisma.eventRoutineSkip.deleteMany({ where: { eventRoutineId: target.routineId, date, eventRoutine: { userId: user.id } } });
  refresh();
}

/** 지운 반복 일정을 되돌릴 때 필요한 값. 날짜는 문자열로 주고받는다. */
export type DeletedEventRoutine = {
  id: string;
  title: string;
  color: string;
  startTime: number | null;
  endTime: number | null;
  freq: RoutineFreq;
  byWeekday: number[];
  byMonthday: number[];
  startDate: string;
  endDate: string | null;
  paused: boolean;
  isPublic?: boolean;
  // 내 색(이름 붙은 색)을 골랐던 반복 일정이면 그 id. 되돌릴 때 아직 있으면 다시 잇는다.
  categoryId?: string | null;
  skipDates: string[];
};

export async function deleteEventRoutine(id: string): Promise<DeletedEventRoutine | null> {
  const user = await requireUser();
  if (!isId(id)) return null;
  const routine = await prisma.eventRoutine.findFirst({ where: { id, userId: user.id }, include: { skips: { select: { date: true } } } });
  if (!routine) return null;
  await prisma.eventRoutine.delete({ where: { id: routine.id } });
  refresh();
  return {
    id: routine.id,
    title: routine.title,
    color: routine.color,
    startTime: routine.startTime,
    endTime: routine.endTime,
    freq: routine.freq,
    byWeekday: routine.byWeekday,
    byMonthday: routine.byMonthday,
    startDate: formatKST(routine.startDate),
    endDate: routine.endDate ? formatKST(routine.endDate) : null,
    paused: routine.pausedAt !== null,
    isPublic: routine.isPublic,
    categoryId: routine.categoryId,
    skipDates: routine.skips.map((skip) => formatKST(skip.date)),
  };
}

/** 방금 지운 반복 일정을 되살린다. 값은 브라우저에서 오므로 그대로 믿지 않는다. */
export async function restoreEventRoutine(snapshot: DeletedEventRoutine): Promise<string | void> {
  const user = await requireUser();
  if (!isId(snapshot.id) || typeof snapshot.title !== "string") return;
  const title = snapshot.title.trim().slice(0, MAX_TITLE_LENGTH);
  const freq = FREQS.find((value) => value === snapshot.freq);
  const startDate = readDate(snapshot.startDate);
  if (!title || !freq || !startDate || !isHexColor(snapshot.color)) return;
  if (!Array.isArray(snapshot.byWeekday) || !Array.isArray(snapshot.byMonthday) || !Array.isArray(snapshot.skipDates)) return;
  const time = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) < 24 * 60 ? (value as number) : null);
  if ((await routineCount(user.id)) >= LIMITS.routines) return (await getT(eventMessages))("routinesTooManyShort", { max: LIMITS.routines });
  // 브라우저에서 돌아온 값이라 내 카테고리로 아직 있을 때만 다시 잇는다.
  const category = isId(snapshot.categoryId)
    ? await prisma.eventCategory.findFirst({ where: { id: snapshot.categoryId, userId: user.id }, select: { id: true } })
    : null;

  try {
    await prisma.eventRoutine.create({
      data: {
        id: snapshot.id,
        userId: user.id,
        title,
        color: snapshot.color,
        startTime: time(snapshot.startTime),
        endTime: time(snapshot.endTime),
        freq,
        byWeekday: snapshot.byWeekday.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        byMonthday: snapshot.byMonthday.filter((d) => Number.isInteger(d) && d >= 1 && d <= 31),
        startDate,
        endDate: snapshot.endDate ? readDate(snapshot.endDate) : null,
        pausedAt: snapshot.paused ? new Date() : null,
        isPublic: snapshot.isPublic === true,
        categoryId: category?.id ?? null,
        skips: {
          create: snapshot.skipDates
            .slice(0, 2000)
            .flatMap((value) => {
              const date = readDate(String(value));
              return date ? [{ date }] : [];
            }),
        },
      },
    });
  } catch (error) {
    // 두 번 눌렀거나 이미 되살아난 경우.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      console.warn("[event-routine] 이미 되살린 반복 일정이다.", snapshot.id);
      return;
    }
    throw error;
  }
  refresh();
}
