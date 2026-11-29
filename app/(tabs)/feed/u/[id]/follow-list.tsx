import Link from "next/link";
import { notFound } from "next/navigation";

import { Avatar } from "@/components/avatar";
import { BackLink } from "@/components/back-link";
import { DoriMessage } from "@/components/dori-message";
import { SubmitButton } from "@/components/submit-button";
import { avatarUrl } from "@/lib/avatar";
import { FOLLOW_LIST_STEP, pageOfList } from "@/lib/follow-list";
import { notBlockedWith } from "@/lib/blocks";
import { social } from "@/lib/i18n/messages/social";
import { getT } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";

import { followUser } from "../../actions";

export type FollowListKind = "following" | "followers";

/**
 * 친구가 팔로우하는 사람 / 친구를 팔로우하는 사람. 친구 화면과 같이 내가 팔로우한 사람만 볼 수 있다.
 * 목록 속 사람은 내가 팔로우한 사람이면 그 사람 화면으로 잇고, 아니면 그 자리에서 팔로우한다
 * (친구 화면은 팔로우한 사람만 열린다).
 */
export async function FriendFollowList({ id, kind, size }: { id: string; kind: FollowListKind; size: number }) {
  const viewer = await requireUser();
  const t = await getT(social);
  const friend = await prisma.user.findFirst({
    where: { id, nickname: { not: null }, followers: { some: { followerId: viewer.id } }, ...notBlockedWith(viewer.id) },
    select: { id: true, nickname: true },
  });
  if (!friend) notFound();

  const [fetched, myFollowing] = await Promise.all([
    kind === "following"
      ? prisma.follow
          .findMany({
            where: { followerId: friend.id, following: { nickname: { not: null }, ...notBlockedWith(viewer.id) } },
            orderBy: { createdAt: "desc" },
            take: size + 1,
            select: { following: { select: { id: true, nickname: true, profileImage: true, avatarCharacter: true } } },
          })
          .then((list) => list.map((row) => row.following))
      : prisma.follow
          .findMany({
            where: { followingId: friend.id, follower: { nickname: { not: null }, ...notBlockedWith(viewer.id) } },
            orderBy: { createdAt: "desc" },
            take: size + 1,
            select: { follower: { select: { id: true, nickname: true, profileImage: true, avatarCharacter: true } } },
          })
          .then((list) => list.map((row) => row.follower)),
    prisma.follow.findMany({ where: { followerId: viewer.id }, select: { followingId: true } }),
  ]);
  const { rows, hasMore } = pageOfList(fetched, size);
  const following = new Set(myFollowing.map((follow) => follow.followingId));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex min-w-0 items-center gap-1">
        <BackLink href={`/feed/u/${friend.id}`} label={t("toFriend", { nickname: friend.nickname ?? "" })} />
        <h1 className="min-w-0 truncate text-2xl font-bold">
          {t("followListTitle", { nickname: friend.nickname ?? "", kind: kind === "following" ? t("followingTitleShort") : t("followersTitle") })}
        </h1>
      </header>

      {rows.length === 0 ? (
        <DoriMessage mood="calm">
          <p>{kind === "following" ? t("noFollowingOfFriend") : t("noFollowersOfFriend")}</p>
        </DoriMessage>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((person) => {
            const me = person.id === viewer.id;
            const followed = following.has(person.id);
            const face = (
              <>
                <Avatar src={avatarUrl(person)} size={36} />
                <span className="truncate font-medium">{person.nickname}</span>
              </>
            );
            return (
              <li key={person.id} className="flex items-center gap-3 rounded-2xl bg-surface p-4">
                {/* 팔로우하지 않은 사람의 화면은 "팔로우하면 볼 수 있어요" 안내가 뜬다. 나 자신은 열 화면이 없다. */}
                {me ? (
                  <span className="flex min-w-0 flex-1 items-center gap-3">{face}</span>
                ) : (
                  <Link prefetch={false} href={`/feed/u/${person.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                    {face}
                  </Link>
                )}

                {me ? (
                  <span className="shrink-0 text-sm text-muted">{t("me")}</span>
                ) : followed ? (
                  <span className="shrink-0 text-sm text-muted">{t("followingNow")}</span>
                ) : (
                  <form action={followUser} className="shrink-0">
                    <input type="hidden" name="targetId" value={person.id} />
                    <SubmitButton
                      pendingLabel={t("working")}
                      className="h-9 rounded-full bg-brand px-4 text-sm font-semibold text-brand-contrast"
                    >
                      {t("follow")}
                    </SubmitButton>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {hasMore && (
        <Link prefetch={false} href={`?n=${size + FOLLOW_LIST_STEP}`} className="self-center text-sm text-brand">
          {t("more")}
        </Link>
      )}
    </div>
  );
}
