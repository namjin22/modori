import { expect, test as base, type Page } from "@playwright/test";

import { todayIn } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { homeReady } from "./todo-helpers";

// 우선순위(2026-12-07 운영자 요청): 오늘의 할 일에 순위를 매기고, "우선순위로 보기"를 켜면 피드의 오늘 할 일에 지금 할 차례인 일 하나만 보인다.
const test = base.extend<{ email: string }>({
  email: async ({}, provide, testInfo) => {
    const email = `e2e-priority-${testInfo.testId.slice(-6)}-${RUN_TAG}@modori.test`;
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

/** 내 첫 카테고리에 오늘 할 일을 적힌 차례대로 만든다. */
async function seed(email: string, contents: string[], priorities: (number | null)[] = []) {
  const me = await prisma.user.findUniqueOrThrow({ where: { email } });
  const category = await prisma.category.findFirstOrThrow({ where: { userId: me.id }, orderBy: { order: "asc" } });
  const today = todayIn(me.timezone);
  const rows = [];
  for (const [index, content] of contents.entries()) {
    rows.push(await prisma.todo.create({ data: { userId: me.id, categoryId: category.id, content, date: today, order: index, priority: priorities[index] ?? null } }));
  }
  return { me, category, today, rows };
}

const rankedRows = (page: Page) => page.locator("[data-priority-row]");

async function prioritiesOf(userId: string) {
  const rows = await prisma.todo.findMany({ where: { userId, priority: { not: null } }, orderBy: { priority: "asc" }, select: { content: true, priority: true } });
  return rows.map((row) => `${row.priority}:${row.content}`);
}

test("누르는 차례대로 순위가 매겨지고, 켜면 피드에 지금 할 일 하나만 보이며 체크하면 다음 일이 올라온다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `순위${testInfo.testId.slice(-6)}${RUN_TAG}`);
  const { me, category, today, rows } = await seed(email, ["영어 단어", "수학 문제", "방 정리"]);
  // 세부 할 일은 큰 할 일을 따라가므로 순위 목록에 따로 나오지 않는다.
  await prisma.todo.create({ data: { userId: me.id, categoryId: category.id, parentId: rows[0].id, content: "단어 1~50", date: today, order: 3 } });

  // 피드의 관리 메뉴 안 "우선순위"로 들어간다(2026-12-14 운영자 요청·승인: 홈 위쪽 줄에서 메뉴로 옮겼다).
  await page.reload();
  await page.getByRole("button", { name: "관리 메뉴" }).click();
  await page.getByRole("menuitem", { name: "우선순위" }).click();
  await expect(page.getByRole("heading", { name: "우선순위", level: 1 })).toBeVisible();
  await expect(page.getByText("아래에서 할 일을 누르면 누른 차례대로 순서가 매겨져요.")).toBeVisible();
  await expect(page.getByRole("button", { name: "단어 1~50 순서에 넣기" })).toHaveCount(0);

  await page.getByRole("button", { name: "방 정리 순서에 넣기" }).click();
  await page.getByRole("button", { name: "영어 단어 순서에 넣기" }).click();
  await expect(rankedRows(page)).toHaveText(["방 정리", "영어 단어"].map((text) => new RegExp(text)));
  await expect(page.getByRole("button", { name: "수학 문제 순서에 넣기" })).toBeVisible();
  await expect.poll(() => prioritiesOf(me.id)).toEqual(["1:방 정리", "2:영어 단어"]);

  await page.getByRole("checkbox", { name: /우선순위로 보기/ }).check();
  await expect.poll(async () => (await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).priorityMode).toBe(true);

  await page.getByRole("link", { name: "피드로" }).click();
  const now = page.getByRole("region", { name: "지금 할 일" });
  await expect(now).toBeVisible();
  await expect(now.getByRole("button", { name: "방 정리", exact: true })).toBeVisible();
  await expect(now.getByText("영어 단어", { exact: true })).toHaveCount(0);
  await expect(now.getByText("다음 할 일 2개")).toBeVisible();
  // 다른 할 일과 카테고리 칩은 보이지 않는다.
  await expect(homeReady(page)).toHaveCount(0);

  // 체크하면 다음 순위가, 순위를 정한 일이 끝나면 안 정한 일이 올라온다.
  await now.getByRole("button", { name: "완료", exact: true }).first().click();
  await expect(now.getByRole("button", { name: "영어 단어", exact: true })).toBeVisible();
  await expect(now.getByText("다음 할 일 1개")).toBeVisible();
  await now.getByRole("button", { name: "완료", exact: true }).first().click();
  await expect(now.getByRole("button", { name: "수학 문제", exact: true })).toBeVisible();
  await expect(now.getByText(/다음 할 일/)).toHaveCount(0);

  // "모두 보기"로 평소 목록을 펼쳐 새 할 일을 적을 수 있고, "하나만 보기"로 접는다.
  await now.getByRole("button", { name: "모두 보기" }).click();
  await expect(homeReady(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "방 정리", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "하나만 보기" }).click();
  await expect(now).toBeVisible();
  await expect(homeReady(page)).toHaveCount(0);

  // 다른 날을 보면 평소 목록이다.
  await page.getByRole("link", { name: "다음 날" }).click();
  await expect(homeReady(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "지금 할 일" })).toHaveCount(0);
});

test("순서에서 빼거나 비울 수 있고, 끄면 피드는 평소 목록이다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `빼기${testInfo.testId.slice(-6)}${RUN_TAG}`);
  const { me } = await seed(email, ["운동", "독서", "빨래"], [2, 1, null]);

  await page.goto("/priority");
  await expect(rankedRows(page)).toHaveText([/독서/, /운동/]);

  await page.getByRole("button", { name: "독서 순서에서 빼기" }).click();
  await expect(rankedRows(page)).toHaveText([/운동/]);
  await expect.poll(() => prioritiesOf(me.id)).toEqual(["1:운동"]);
  await expect(page.getByRole("button", { name: "독서 순서에 넣기" })).toBeVisible();

  await page.getByRole("button", { name: "순서 비우기" }).click();
  await expect(rankedRows(page)).toHaveCount(0);
  await expect.poll(() => prioritiesOf(me.id)).toEqual([]);

  // 스위치는 꺼져 있다. 피드는 평소처럼 세 개가 다 보인다.
  await expect(page.getByRole("checkbox", { name: /우선순위로 보기/ })).not.toBeChecked();
  await page.goto("/");
  await expect(homeReady(page)).toBeVisible();
  for (const content of ["운동", "독서", "빨래"]) await expect(page.getByRole("button", { name: content, exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "지금 할 일" })).toHaveCount(0);
});
