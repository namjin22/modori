import { expect, test as base } from "@playwright/test";

import { prisma } from "@/lib/prisma";

import { homeReady } from "./todo-helpers";
import { RUN_TAG } from "./run-tag";

// 팔로우 목록은 한 번에 100명만 읽고 "더 보기"로 늘린다(2026-11-29 검증에서 찾음: 목록 전체와 사진을 한 번에 읽었다).
const PREFIX = `e2e-fl-${RUN_TAG}`;
const test = base.extend<{ email: string }>({
  email: async ({}, provide) => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
    await provide(`${PREFIX}-me@modori.test`);
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
  },
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

test("팔로잉 목록은 100명까지 보이고 더 보기로 나머지가 나온다", async ({ page, email }) => {
  await page.goto("/login");
  await page.getByLabel("테스트 이메일").fill(email);
  await page.getByRole("button", { name: "테스트 로그인" }).click();
  await page.getByPlaceholder("닉네임").fill(`목록${RUN_TAG}`);
  await page.getByLabel("개인정보 수집·이용에 동의해요").check();
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(homeReady(page)).toBeVisible();

  const me = await prisma.user.findUniqueOrThrow({ where: { email } });
  const created = await prisma.user.createManyAndReturn({
    data: Array.from({ length: 105 }, (_, index) => ({
      email: `${PREFIX}-f${index}@modori.test`,
      nickname: `팔${String(index).padStart(3, "0")}${RUN_TAG}`,
      privacyAgreedAt: new Date(),
    })),
    select: { id: true },
  });
  // 가장 최근에 팔로우한 사람이 위에 오므로 시각을 벌려 둔다.
  const base = Date.now() - 200_000;
  await prisma.follow.createMany({
    data: created.map((user, index) => ({ followerId: me.id, followingId: user.id, createdAt: new Date(base + index * 1000) })),
  });

  await page.goto("/feed/following");
  const items = page.locator("main ul > li");
  await expect(items).toHaveCount(100);
  await page.getByRole("link", { name: "더 보기 →" }).click();
  await expect(items).toHaveCount(105);
  await expect(page.getByRole("link", { name: "더 보기 →" })).toHaveCount(0);
});
