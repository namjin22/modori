import { expect, test, type Page } from "@playwright/test";

import { todayKST } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { homeReady } from "./todo-helpers";

// 내가 차단한 사람이 제3자(내가 팔로우한 친구)의 할 일에 남긴 반응은 누가 눌렀는지 창에 닉네임이 보이지 않는다(2026-11-29 검증에서 찾음).
// 차단은 둘 사이의 반응만 지우므로 제3자의 글에 남은 반응은 따로 걸러야 한다.
const EMAILS = ["me", "friend", "blocked", "other"].map((tag) => `e2e-blkr-${tag}-${RUN_TAG}@modori.test`);
const [ME, FRIEND, BLOCKED, OTHER] = EMAILS;

async function signIn(page: Page, email: string, nickname: string) {
  await page.goto("/login");
  await page.getByLabel("테스트 이메일").fill(email);
  await page.getByRole("button", { name: "테스트 로그인" }).click();
  await page.getByPlaceholder("닉네임").fill(nickname);
  await page.getByLabel("개인정보 수집·이용에 동의해요").check();
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(homeReady(page)).toBeVisible();
}

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  await prisma.$disconnect();
});

test("차단한 사람의 반응은 친구 화면의 누가 눌렀어요 창에 닉네임이 나오지 않는다", async ({ page }) => {
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  const make = (email: string, nickname: string) => prisma.user.create({ data: { email, nickname, privacyAgreedAt: new Date() } });
  const friend = await make(FRIEND, `친구${RUN_TAG}`);
  const blocked = await make(BLOCKED, `차단됨${RUN_TAG}`);
  const other = await make(OTHER, `다른이${RUN_TAG}`);
  const category = await prisma.category.create({ data: { userId: friend.id, name: "공부", color: "#2563eb", order: 0, isPublic: true } });
  const todo = await prisma.todo.create({
    data: { userId: friend.id, categoryId: category.id, date: todayKST(), content: "친구의 할 일", done: true, doneAt: new Date(), order: 0 },
  });
  for (const reactor of [blocked, other]) {
    await prisma.reaction.create({ data: { userId: reactor.id, todoId: todo.id, todoUserId: friend.id, emoji: "🔥" } });
  }

  await signIn(page, ME, `나${RUN_TAG}`);
  const me = await prisma.user.findUniqueOrThrow({ where: { email: ME } });
  await prisma.follow.create({ data: { followerId: me.id, followingId: friend.id } });
  await prisma.block.create({ data: { blockerId: me.id, blockedId: blocked.id } });

  await page.goto(`/feed/u/${friend.id}`);
  await expect(page.getByText("친구의 할 일")).toBeVisible();
  await page.getByRole("button", { name: /누가 눌렀는지 보기/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "누가 눌렀어요" });
  await expect(dialog).toContainText(`다른이${RUN_TAG}`);
  await expect(dialog).not.toContainText(`차단됨${RUN_TAG}`);
});
