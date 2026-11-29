import { expect, test as base, type Page } from "@playwright/test";

import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { homeReady } from "./todo-helpers";

// 주소의 date·month를 연도 끝값으로 고쳐도 서버가 그 기간을 하루씩 돌지 않고 오늘 화면으로 돌아온다(2026-11-29 검증에서 찾음).
const test = base.extend<{ email: string }>({
  email: async ({}, provide, testInfo) => {
    const email = `e2e-daterange-${testInfo.testId}-${RUN_TAG}@modori.test`;
    await prisma.user.deleteMany({ where: { email } });
    await provide(email);
    await prisma.user.deleteMany({ where: { email } });
  },
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

async function signUp(page: Page, email: string, nickname: string) {
  await page.goto("/login");
  await page.getByLabel("테스트 이메일").fill(email);
  await page.getByRole("button", { name: "테스트 로그인" }).click();
  await page.getByPlaceholder("닉네임").fill(nickname);
  await page.getByLabel("개인정보 수집·이용에 동의해요").check();
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(homeReady(page)).toBeVisible();
}

test("홈의 date·month를 아주 먼 값으로 고치면 오늘 화면으로 돌아온다", async ({ page, email }) => {
  await signUp(page, email, "범위확인");
  const today = await page.evaluate(() => new Date().getFullYear());

  for (const query of ["date=0100-01-01", "date=9999-12-31", "month=0100-01", "month=9999-12"]) {
    const started = Date.now();
    const response = await page.goto(`/?${query}`);
    expect(response?.status(), query).toBe(200);
    await expect(homeReady(page), query).toBeVisible();
    // 범위를 안 자르면 수십만 일을 도느라 한참 걸린다. 여유 있게 잡아도 이 안에는 끝난다.
    expect(Date.now() - started, query).toBeLessThan(15_000);
    await expect(page.getByRole("heading", { name: new RegExp(`${today}년 [0-9]+월`) }).first(), query).toBeVisible();
  }
});
