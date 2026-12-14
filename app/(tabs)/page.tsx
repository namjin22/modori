import { headers } from "next/headers";

import { HomeView, type HomeData } from "@/components/home-view";
import { clipDiary } from "@/lib/diary";
import { isAiConfigured } from "@/lib/ai/llm";
import { avatarUrl } from "@/lib/avatar";
import {
  daysBetween,
  endOfMonthKST,
  formatKST,
  formatMonthKST,
  isWithinDays,
  parseKSTDate,
  parseKSTMonth,
  startOfMonthKST,
  todayIn,
} from "@/lib/date";
import { expandEventRoutines } from "@/lib/event-routine";
import { LIMITS } from "@/lib/limits";
import { prisma } from "@/lib/prisma";
import { groupReceivedReactions } from "@/lib/reactions";
import { ensureRoutineTodos, listRoutineRange } from "@/lib/routine-todos";
import { isMockAuth } from "@/lib/auth";
import { requireUser } from "@/lib/session";
import { listStash, releaseDueStash } from "@/lib/stash";
import { TUTORIAL_TEST_HEADER, shouldAutoShowTutorial, tourMode } from "@/lib/tutorial";

function readDate(raw: string | undefined, today: Date): Date {
  if (!raw) return today;

  try {
    const parsed = parseKSTDate(raw);
    // 할 일을 만들 수 있는 범위(오늘 앞뒤 10년) 밖이면 오늘로 돌린다. 그 밖에는 보여 줄 것이 없다.
    return isWithinDays(parsed, today, LIMITS.todoDays) ? parsed : today;
  } catch (error) {
    // 주소창을 손으로 고친 경우. 오늘로 돌린다.
    console.error("[feed] 날짜 형식이 잘못됐다.", error);
    return today;
  }
}

/** 달력에 보여줄 달. 주소에 없거나 잘못됐으면 고른 날이 속한 달. */
function readMonth(raw: string | undefined, fallback: Date, today: Date): Date {
  if (!raw) return startOfMonthKST(fallback);

  try {
    const parsed = parseKSTMonth(raw);
    return isWithinDays(parsed, today, LIMITS.todoDays) ? parsed : startOfMonthKST(fallback);
  } catch (error) {
    console.error("[feed] 월 형식이 잘못됐다.", error);
    return startOfMonthKST(fallback);
  }
}

const EVENT_SELECT = {
  id: true,
  title: true,
  startDate: true,
  endDate: true,
  startTime: true,
  endTime: true,
  color: true,
  memo: true,
  dday: true,
  isPublic: true,
  memoPublic: true,
  // 이름 붙은 색(일정 카테고리)을 골랐으면 그 id(2026-11-25).
  categoryId: true,
} as const;

const EVENT_ORDER = [
  // 손으로 바꾼 순서가 먼저다(components/event-section.tsx). 안 바꾼 일정은 모두 0이라 아래 순서를 따른다.
  { sortOrder: "asc" },
  { startDate: "asc" },
  { startTime: { sort: "asc", nulls: "first" } },
  { createdAt: "asc" },
] as const;

/**
 * 홈. 보이는 달 한 달치(와 고른 날)를 한 번에 받아 HomeView에 넘긴다. 달 안에서 날짜를 바꾸는 것은 브라우저가 한다.
 * 고른 날마다 서버를 다녀오던 때는 날짜를 누를 때마다 0.5~1초씩 기다렸다(docs/decisions.md "한 달치를 한 번에").
 */
export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; month?: string; tour?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  // 가입 뒤 처음 홈을 열면 둘러보기를 화면 위에 한 번 띄운다(2026-11-16). 끝내거나 건너뛰면 다시 오지 않는다. 설정의 "사용법 다시 보기"는 ?tour=1.
  const tour = tourMode({
    auto: shouldAutoShowTutorial({ tutorialSeenAt: user.tutorialSeenAt, mockAuth: isMockAuth, testHeader: (await headers()).get(TUTORIAL_TEST_HEADER) }),
    param: params.tour,
  });
  const today = todayIn(user.timezone);
  const date = readDate(params.date, today);
  // 한 달 달력을 모든 화면 폭에서 늘 보인다. 예전 주소의 view=month는 무시한다.
  const monthStart = readMonth(params.month, date, today);
  const monthEnd = endOfMonthKST(monthStart);
  // 받아 둘 기간: 보이는 달, 그리고 달 밖의 날을 골라 둔 경우 그 날까지.
  const from = daysBetween(date, monthStart) > 0 ? date : monthStart;
  const to = daysBetween(monthEnd, date) > 0 ? date : monthEnd;

  // 이 날짜를 여는 순간 루틴 할 일이 없으면 만든다. 미래 날짜에는 만들지 않는다.
  await ensureRoutineTodos(user, date);
  // "다시 꺼낼 날"이 된 보관함 할 일을 오늘로 꺼낸다. 1분 반복(lib/push-loop.ts)도 하지만, 홈을 여는 순간 바로 보이게 여기서도 한다.
  await releaseDueStash({ userId: user.id });

  const [todos, categories, routines, events, upcoming, eventRoutines, eventSkips, diaryRows, stash] = await Promise.all([
    prisma.todo.findMany({
      where: { userId: user.id, date: { gte: from, lte: to } },
      // order는 동시 요청으로 같은 값이 생길 수 있어, 같을 때의 순서가 흔들리지 않게 만든 순서를 덧붙인다.
      orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        date: true,
        content: true,
        done: true,
        doneAt: true,
        color: true,
        memo: true,
        memoPublic: true,
        // 세부 할 일이면 큰 할 일의 id(2026-11-20). 화면이 큰 할 일 밑에 모아 그린다.
        parentId: true,
        // 우선순위로 볼 때 지금 할 차례를 정한다(2026-12-07).
        priority: true,
        category: { select: { id: true, name: true, color: true } },
        // 친구가 보낸 반응. 할 일 밑에 투두메이트처럼 보여준다(내가 내 일에 보낼 수는 없다).
        reactions: {
          where: { userId: { not: user.id } },
          orderBy: { createdAt: "asc" },
          select: { emoji: true, user: { select: { nickname: true } } },
        },
      },
    }),
    prisma.category.findMany({
      where: { userId: user.id, archivedAt: null },
      orderBy: { order: "asc" },
      select: { id: true, name: true, color: true, isPublic: true },
    }),
    listRoutineRange(user, from, to),
    // 기간에 조금이라도 걸쳐 있는 일정. 고른 날의 일정도 여기서 고른다.
    prisma.event.findMany({
      where: { userId: user.id, startDate: { lte: to }, endDate: { gte: from } },
      orderBy: [...EVENT_ORDER],
      select: EVENT_SELECT,
    }),
    // 아직 오지 않은 일정. 그 날짜를 열어보지 않아도 시험이 며칠 남았는지 보인다.
    // 보고 있는 날이 아니라 오늘을 기준으로 센다. 고른 날과 겹치는 것을 빼고 셋을 보여주는데,
    // 고른 날이 브라우저에서 바뀌므로 넉넉히 보내고 HomeView가 자른다.
    prisma.event.findMany({
      // D-day를 끈 일정은 "다가오는 일정"에 올리지 않는다(사용자가 고른 것만 남긴다).
      where: { userId: user.id, startDate: { gt: today }, dday: true },
      // 가까운 날이 먼저다. 하루 목록의 손으로 바꾼 순서(sortOrder)가 앞에 오면 순서를 바꾼 먼 일정이 가까운 일정을 20개 상한 밖으로 밀어낸다.
      orderBy: [{ startDate: "asc" }, { sortOrder: "asc" }, { startTime: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
      select: EVENT_SELECT,
      take: 20,
    }),
    // 반복 일정(일정 루틴)은 규칙만 있다. 기간에 걸치는 것을 받아 날짜로 펼친다(lib/event-routine.ts).
    prisma.eventRoutine.findMany({
      where: { userId: user.id, startDate: { lte: to }, OR: [{ endDate: null }, { endDate: { gte: from } }] },
    }),
    prisma.eventRoutineSkip.findMany({
      where: { date: { gte: from, lte: to }, eventRoutine: { userId: user.id } },
      select: { eventRoutineId: true, date: true },
    }),
    // 하루 화면에 보이는 일기(2026-11-17). 받아 둔 기간 안에서만, 글은 맛보기만 읽는다.
    prisma.diaryEntry.findMany({
      where: { userId: user.id, date: { gte: from, lte: to } },
      // 홈 카드는 글의 앞부분을 보인다(2026-11-26 요청, 11-24에는 내용을 보이지 않았다). 전체는 읽는 화면에서만 가져온다.
      select: { date: true, mood: true, content: true },
    }),
    // 할 일 보관함(2026-12-14). 날짜가 없어 고른 날과 상관없이 늘 같은 목록이다.
    listStash(user.id),
  ]);

  const data: HomeData = {
    profile: { nickname: user.nickname, bio: user.bio, avatar: avatarUrl(user) },
    today: formatKST(today),
    initialDate: formatKST(date),
    month: formatMonthKST(monthStart),
    from: formatKST(from),
    to: formatKST(to),
    todos: todos.map(({ reactions, date: day, doneAt, ...todo }) => ({
      ...todo,
      date: formatKST(day),
      doneAt: doneAt?.getTime() ?? null,
      received: groupReceivedReactions(
        reactions.map((reaction) => ({ emoji: reaction.emoji, nickname: reaction.user.nickname })),
      ),
    })),
    categories,
    scheduled: routines.scheduled,
    pending: routines.pending,
    // 보통 일정 다음에 반복 일정. 반복 일정은 끌어 기간을 바꾸거나 순서를 바꾸지 않는다(components/event-section.tsx).
    events: [...events, ...expandEventRoutines(eventRoutines, eventSkips, from, to)],
    upcoming,
    tour,
    aiReady: isAiConfigured(),
    priorityMode: user.priorityMode,
    diaries: diaryRows.map((row) => ({ date: formatKST(row.date), mood: row.mood, content: clipDiary(row.content) })),
    stash,
  };

  return <HomeView data={data} />;
}
