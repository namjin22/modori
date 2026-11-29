import Link from "next/link";

import { Avatar } from "@/components/avatar";

import { formatKST } from "@/lib/date";
import { formatMonthDay } from "@/lib/i18n/format";
import { social } from "@/lib/i18n/messages/social";
import { getLocale, getT } from "@/lib/i18n/server";
import type { Locale } from "@/lib/i18n";
import { notBlockedWith } from "@/lib/blocks";
import { prisma } from "@/lib/prisma";
import { countUnreadNotifications, requireUser } from "@/lib/session";

import { Dori } from "@/components/dori";
import { FeedItem } from "@/components/feed-item";
import { RecommendedFriends } from "@/components/recommended-friends";
import { SocialHeader } from "@/components/social-header";
import { ScrollRow } from "@/components/scroll-row";
import { SortableFriendRow } from "@/components/sortable-friend-row";
import { FRIEND_ROW_ORDER, FRIEND_ROW_SIZE } from "@/lib/friend-row";
import { avatarUrl } from "@/lib/avatar";

const FEED_SIZE = 50;

type FeedCursor = { doneAt: Date; id: string };

function readCursor(value: string | undefined): FeedCursor | null {
  if (!value) return null;
  const separator = value.lastIndexOf("_");
  if (separator <= 0) return null;
  const doneAt = new Date(value.slice(0, separator));
  const id = value.slice(separator + 1);
  return id && !Number.isNaN(doneAt.getTime()) ? { doneAt, id } : null;
}

function writeCursor(todo: { doneAt: Date | null; id: string }): string {
  return `${todo.doneAt?.toISOString() ?? ""}_${todo.id}`;
}

export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<{ after?: string; r?: string }>;
}) {
  const user = await requireUser();
  const t = await getT(social);
  const locale = await getLocale();
  const { after, r } = await searchParams;
  const cursor = readCursor(after);

  const [page, follows, followingCount, unreadCount] = await Promise.all([
    // 팔로우한 사람이 완료한 할 일 중 공개 카테고리만.
    // 카테고리를 고르지 않은 할 일은 공개 여부를 정한 적이 없으므로 내보내지 않는다.
    prisma.todo.findMany({
      where: {
        done: true,
        category: { isPublic: true },
        user: { followers: { some: { followerId: user.id } } },
        ...(cursor
          ? {
              OR: [
                { doneAt: { lt: cursor.doneAt } },
                { doneAt: cursor.doneAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      // 같은 완료 시각에서는 id를 두 번째 정렬 기준으로 사용한다.
      orderBy: [{ doneAt: "desc" }, { id: "desc" }],
      // 한 개 더 불러서 다음 쪽이 있는지 본다. 전체 개수를 세는 것보다 싸다.
      take: FEED_SIZE + 1,
      include: {
        user: { select: { id: true, nickname: true } },
        category: { select: { name: true, color: true } },
        reactions: {
          // 내가 차단했거나 나를 차단한 사람의 반응은 닉네임이 보이지 않게 뺀다(차단은 둘 사이의 반응만 지워서 제3자의 글에 남은 반응은 그대로다).
          where: { user: notBlockedWith(user.id) },
          select: { emoji: true, userId: true, user: { select: { nickname: true } } },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
    // 위쪽 친구 줄에 쓴다. 내가 끌어 정한 순서가 먼저, 안 바꾼 사이는 최근에 팔로우한 사람이 앞에 온다(lib/friend-row.ts).
    // 프로필 사진(한 장 약 9KB)을 같이 읽으므로 친구가 수백 명이어도 이만큼만 읽는다. 나머지는 "전체 보기"로 팔로우 목록에서 본다.
    prisma.follow.findMany({
      where: { followerId: user.id },
      orderBy: [...FRIEND_ROW_ORDER],
      take: FRIEND_ROW_SIZE,
      select: { following: { select: { id: true, nickname: true, profileImage: true, avatarCharacter: true } } },
    }),
    prisma.follow.count({ where: { followerId: user.id } }),
    // 레이아웃이 같은 값을 이미 셌다. cache()가 막아주므로 질의는 한 번이다.
    countUnreadNotifications(user.id, user.lastSeenAt, user.notifyFriendDone),
  ]);

  const hasMore = page.length > FEED_SIZE;
  const todos = hasMore ? page.slice(0, FEED_SIZE) : page;
  const nextCursor = hasMore ? writeCursor(todos[todos.length - 1]) : null;

  // 할 일마다 사진(약 9KB)을 끌어오면 같은 사람 사진을 수십 번 읽는다. 사람마다 한 번.
  const authors = await prisma.user.findMany({
    where: { id: { in: [...new Set(todos.map((todo) => todo.user.id))] } },
    select: { id: true, profileImage: true, avatarCharacter: true },
  });
  const friends = follows.map((follow) => follow.following);
  const avatars = new Map(authors.map((author) => [author.id, avatarUrl(author)]));

  return (
    <div className="flex flex-col gap-6">
      <SocialHeader unread={unreadCount} />

      {/* "팔로우 중" 칩은 없앴다(2026-10-21 운영자 요청). 목록은 마이페이지의 팔로우 숫자와 친구 줄의 "전체 보기"로 간다. */}

      {/* 친구 얼굴을 가로로 늘어놓고 옆으로 넘긴다. 누르면 그 친구 화면으로 가고, 끌면 순서가 바뀐다(components/sortable-friend-row.tsx).
          화면 가장자리까지 스크롤되게 바깥 여백만큼 넓혔다. */}
      {friends.length > 0 && (
        <nav aria-label={t("friendsNav")}>
          <ScrollRow bleed arrowTop={28}>
            <SortableFriendRow
              friends={friends.map((friend) => ({ id: friend.id, nickname: friend.nickname ?? "", avatar: avatarUrl(friend) }))}
              moreCount={Math.max(0, followingCount - friends.length)}
            />
          </ScrollRow>
        </nav>
      )}

      {todos.length === 0 ? (
        <>
        <div className="flex flex-col items-center rounded-2xl bg-surface p-8 text-center">
          <Dori mood={followingCount === 0 ? "hello" : "calm"} size={88} className="mb-2" />
          <p className="text-sm text-muted">
            {after
              ? t("noOlder")
              : followingCount === 0
                ? t("noFollowing")
                : t("noDoneYet")}
          </p>
          {followingCount === 0 && (
            <Link prefetch={false}
              href="/feed/search"
              className="mt-3 inline-block text-sm text-brand"
            >
              {t("searchByNickname")}
            </Link>
          )}
        </div>
        {/* 아무도 팔로우하지 않은 사람은 누구를 찾아야 할지 모른다. 이름을 몰라도 바로 팔로우할 사람을 보여 준다. */}
        {followingCount === 0 && !after && <RecommendedFriends userId={user.id} seed={r} shufflePath="/feed" />}
        </>
      ) : (
        // 같은 사람이 같은 날 끝낸 일은 카드 한 장에 한 줄씩 묶는다. 할 일마다
        // 카드를 따로 쓰면 이름과 날짜가 줄마다 반복되고 한 화면에 서너 개밖에 안 보인다.
        <ul className="flex flex-col gap-3">
          {groupByAuthorAndDay(todos, locale).map((group) => (
            <li key={group.key} className="rounded-2xl bg-surface px-4 pb-1 pt-3.5">
              <div className="flex items-center gap-2">
                <Link prefetch={false}
                  href={`/feed/u/${group.user.id}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  <Avatar src={avatars.get(group.user.id) ?? null} size={28} />
                  <span className="truncate text-sm font-semibold">
                    {group.user.nickname}
                  </span>
                </Link>
                <span className="text-xs text-muted">{group.date}</span>
              </div>
              <ul className="divide-y divide-border">
                {group.items.map((todo) => (
                  <FeedItem
                    key={todo.id}
                    compact
                    todo={{
                      id: todo.id,
                      content: todo.content,
                      date: group.date,
                      user: todo.user,
                      color: todo.color,
                      category: todo.category,
                      reactions: todo.reactions,
                    }}
                    viewerId={user.id}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      {(nextCursor || after) && (
        <div className="flex items-center justify-between">
          {after ? (
            <Link prefetch={false} href="/feed" className="text-sm text-muted">
              {t("toLatest")}
            </Link>
          ) : (
            <span />
          )}
          {nextCursor && (
            <Link prefetch={false}
              href={`/feed?after=${nextCursor}`}
              className="text-sm font-medium text-brand"
            >
              {t("more")}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/** 피드는 끝낸 시각 순서다. 그 순서를 지키면서, 붙어 있는 같은 사람·같은 날끼리만 묶는다. */
function groupByAuthorAndDay<T extends { date: Date; user: { id: string } }>(
  todos: T[],
  locale: Locale,
): { key: string; date: string; user: T["user"]; items: T[] }[] {
  const groups: { key: string; date: string; user: T["user"]; items: T[] }[] = [];

  for (const todo of todos) {
    const date = formatMonthDay(locale, todo.date);
    const last = groups.at(-1);
    if (last && last.user.id === todo.user.id && formatKST(last.items[0].date) === formatKST(todo.date)) {
      last.items.push(todo);
    } else {
      groups.push({ key: `${todo.user.id}-${todo.date.getTime()}-${groups.length}`, date, user: todo.user, items: [todo] });
    }
  }

  return groups;
}
