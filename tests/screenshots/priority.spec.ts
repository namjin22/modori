import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { addDays, formatKST, todayKST } from "@/lib/date";
import { prisma } from "@/lib/prisma";

// 릴리스 스크린샷 중 2026-12-07에 새로 생긴 화면: 우선순위 화면, 우선순위로 볼 때의 피드("지금 할 일" 하나).
// 데모 데이터는 이 파일이 따로 만든다(다른 촬영 파일의 데모 계정과 겹치지 않는다). 번호는 36 뒤로 37부터 붙인다.
// 운영 화면은 찍지 않는다. 테스트 DB에 계정을 만들고 지운다.
const OUT = path.join("docs", "screenshots", process.env.SCREENSHOT_DIR ?? formatKST(todayKST()));
const EMAIL = "screens-priority@modori.test";
const today = todayKST();

const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  const me = await prisma.user.create({
    data: { email: EMAIL, nickname: "모도리", bio: "매일을 채워가요", privacyAgreedAt: new Date(), createdAt: addDays(today, -60), priorityMode: true },
  });
  const study = await prisma.category.create({ data: { userId: me.id, name: "공부", color: "#2563eb", isPublic: true, order: 0 } });
  const exercise = await prisma.category.create({ data: { userId: me.id, name: "운동", color: "#22c55e", isPublic: true, order: 1 } });
  const life = await prisma.category.create({ data: { userId: me.id, name: "생활", color: "#f97316", isPublic: false, order: 2 } });
  // 순위: 영어 단어(끝냄) → 정보처리기능사 → 수학 문제집. 줄넘기·방 정리는 아직 안 정했다.
  const todos: { content: string; categoryId: string; priority: number | null; done?: boolean }[] = [
    { content: "정보처리기능사 기출 1회", categoryId: study.id, priority: 2 },
    { content: "수학 문제집 3장", categoryId: study.id, priority: 3 },
    { content: "영어 단어 50개", categoryId: study.id, priority: 1, done: true },
    { content: "줄넘기 500개", categoryId: exercise.id, priority: null },
    { content: "방 정리", categoryId: life.id, priority: null },
  ];
  for (const [order, todo] of todos.entries()) {
    await prisma.todo.create({
      data: { userId: me.id, date: today, order, content: todo.content, categoryId: todo.categoryId, priority: todo.priority, done: todo.done ?? false, doneAt: todo.done ? new Date() : null },
    });
  }
});

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  await prisma.$disconnect();
});

/** 창을 페이지 높이만큼 늘려 찍는다(capture.spec.ts의 shoot과 같다). 나타남 움직임(0.3초)이 끝난 뒤 찍는다. */
async function shoot(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("창 크기를 알 수 없다.");
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
  await page.screenshot({ path: path.join(OUT, `${name}.jpg`), type: "jpeg", quality: 80 });
  await page.setViewportSize(viewport);
}

for (const viewport of VIEWPORTS) {
  test(`${viewport.name} 우선순위 화면`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/login");
    await page.getByLabel("테스트 이메일").fill(EMAIL);
    await page.getByRole("button", { name: "테스트 로그인" }).click();

    // 38 우선순위로 볼 때의 피드: 할 일 목록 대신 "지금 할 일" 하나, 남은 개수, 순서 바꾸기·모두 보기.
    const now = page.getByRole("region", { name: "지금 할 일" });
    await expect(now.getByRole("button", { name: "정보처리기능사 기출 1회", exact: true })).toBeVisible();
    await shoot(page, `${viewport.name}-38-priority-feed`);

    // 37 우선순위 화면: 스위치, 순서(번호·끝낸 일은 줄 긋기·빼기), 아직 정하지 않은 할 일(누르면 순서 끝에).
    await page.getByRole("link", { name: "순서 바꾸기" }).click();
    await expect(page.locator("[data-priority-row]")).toHaveCount(3);
    // 누른 자리에 남은 마우스가 아래 줄을 hover로 칠하지 않게 치운다.
    await page.mouse.move(0, 0);
    await shoot(page, `${viewport.name}-37-priority`);
  });
}
