import { expect, test as base, type Page } from "@playwright/test";

import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { homeReady } from "./todo-helpers";

// 달을 넘기면 고른 날도 그 달 안으로 옮겨진다: 이전 달은 마지막 날, 다음 달은 첫날. 흐린 앞뒤 달 날짜를 누르면 그 달로 넘어가 그 날이 골라진다(2026-11-30 요청).
const test = base.extend<{ email: string }>({
  email: async ({}, provide, testInfo) => {
    const email = `e2e-calnav-${testInfo.testId}-${RUN_TAG}@modori.test`;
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

const heading = (page: Page, text: string) => page.getByRole("heading", { level: 1, name: text });

test("이전 달 화살표는 그 달의 마지막 날을, 다음 달 화살표는 첫날을 고른다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `달넘김${testInfo.testId.slice(-6)}${RUN_TAG}`);

  // 2026년 12월 1일(화)을 고른 채 이전 달로: 11월 30일(월).
  await page.goto("/?date=2026-12-01&month=2026-12");
  await expect(heading(page, "12월 1일 화요일")).toBeVisible();
  await page.getByRole("link", { name: "이전 달" }).click();
  await expect(page).toHaveURL(/date=2026-11-30&month=2026-11$/);
  await expect(page.getByRole("heading", { level: 2, name: "2026년 11월" })).toBeVisible();
  await expect(heading(page, "11월 30일 월요일")).toBeVisible();

  // 다음 달로: 12월 1일.
  await page.getByRole("link", { name: "다음 달" }).click();
  await expect(page).toHaveURL(/date=2026-12-01&month=2026-12$/);
  await expect(heading(page, "12월 1일 화요일")).toBeVisible();

  // 해를 넘길 때도 같다: 12월에서 다음 달은 2027년 1월 1일, 거기서 이전 달은 12월 31일.
  await page.getByRole("link", { name: "다음 달" }).click();
  await expect(page).toHaveURL(/date=2027-01-01&month=2027-01$/);
  await page.getByRole("link", { name: "이전 달" }).click();
  await expect(page).toHaveURL(/date=2026-12-31&month=2026-12$/);
});

test("흐린 앞뒤 달 날짜를 누르면 그 달로 넘어가면서 그 날이 골라진다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `흐린날${testInfo.testId.slice(-6)}${RUN_TAG}`);

  // 2026년 11월 달력의 마지막 줄 뒤쪽 흐린 12월 1일.
  await page.goto("/?date=2026-11-10&month=2026-11");
  await page.getByRole("link", { name: "12월 1일로 이동" }).click();
  await expect(page).toHaveURL(/date=2026-12-01&month=2026-12$/);
  await expect(page.getByRole("heading", { level: 2, name: "2026년 12월" })).toBeVisible();
  await expect(heading(page, "12월 1일 화요일")).toBeVisible();

  // 12월 달력의 첫 줄 앞쪽 흐린 11월 29일(일).
  await page.getByRole("link", { name: "11월 29일로 이동" }).click();
  await expect(page).toHaveURL(/date=2026-11-29&month=2026-11$/);
  await expect(page.getByRole("heading", { level: 2, name: "2026년 11월" })).toBeVisible();
  await expect(heading(page, "11월 29일 일요일")).toBeVisible();
});
