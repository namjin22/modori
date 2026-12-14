import { expect, test as base } from "@playwright/test";

import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { homeReady } from "./todo-helpers";

// 관리 메뉴는 role="menu"라 방향키로 항목을 옮길 수 있어야 한다(2026-11-29 검증에서 찾음).
const test = base.extend<{ email: string }>({
  email: async ({}, provide, testInfo) => {
    const email = `e2e-menukeys-${testInfo.testId.slice(-6)}-${RUN_TAG}@modori.test`;
    await prisma.user.deleteMany({ where: { email } });
    await provide(email);
    await prisma.user.deleteMany({ where: { email } });
  },
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

test("여는 단추에서 아래 화살표로 열고, 방향키로 항목을 옮긴다", async ({ page, email }) => {
  await page.goto("/login");
  await page.getByLabel("테스트 이메일").fill(email);
  await page.getByRole("button", { name: "테스트 로그인" }).click();
  await page.getByLabel("닉네임").fill(`키보드${RUN_TAG}`);
  await page.getByLabel("개인정보 수집·이용에 동의해요").check();
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(homeReady(page)).toBeVisible();

  const button = page.getByRole("button", { name: "관리 메뉴" });
  await button.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menu", { name: "관리 메뉴" })).toBeVisible();

  // 열린 뒤 아래 화살표를 한 번 더 누르면 첫 항목, 이어서 다음 항목으로 가고 끝에서는 처음으로 돈다.
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "카테고리" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "루틴" })).toBeFocused();
  // 2026-12-14 우선순위가 관리 메뉴로 들어와 항목이 3개가 됐다(운영자 승인).
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "우선순위" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "카테고리" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menuitem", { name: "우선순위" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.getByRole("menuitem", { name: "카테고리" })).toBeFocused();
});
