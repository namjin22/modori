import { expect, test as base, type Page } from "@playwright/test";

import { addDays, formatKST, todayKST } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";
import { addTodo, chooseDate, homeReady, openTodo } from "./todo-helpers";

// 할 일 보관함(2026-12-14 요청): 날짜를 아직 못 정한 할 일을 담아 두고, 꺼내거나 "다시 꺼낼 날"에 저절로 돌아오게 한다.
const test = base.extend<{ email: string }>({
  email: async ({}, provide, testInfo) => {
    const email = `e2e-stash-${testInfo.testId.slice(-6)}-${RUN_TAG}@modori.test`;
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

/** 접힌 보관함을 펼친다. 개수는 접힌 줄의 이름에 들어 있다. */
async function openStash(page: Page, count: number) {
  await page.getByRole("button", { name: `보관함, ${count}개` }).click();
  await expect(page.getByLabel("보관함에 적을 할 일")).toBeVisible();
}

test("할 일 창에서 보관함에 넣으면 그 날 목록에서 빠지고, 알림의 되돌리기로 원래 날·순서로 돌아온다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `보관${testInfo.testId.slice(-6)}${RUN_TAG}`);
  await addTodo(page, "첫째 할 일");
  await addTodo(page, "책 반납하기");
  await addTodo(page, "셋째 할 일");
  const me = await prisma.user.findUniqueOrThrow({ where: { email } });
  const before = await prisma.todo.findFirstOrThrow({ where: { userId: me.id, content: "책 반납하기" } });

  await openTodo(page, "책 반납하기");
  await page.getByRole("dialog").getByRole("button", { name: "보관함에 넣기" }).click();
  await expect(page.getByText("보관함에 넣었어요")).toBeVisible();
  await expect(page.getByRole("button", { name: "책 반납하기", exact: true })).toHaveCount(0);
  await expect.poll(() => prisma.stashedTodo.count({ where: { userId: me.id } })).toBe(1);
  // 같은 id로 보관함에 들어간다(꺼내면 같은 할 일로 돌아온다).
  expect(await prisma.todo.findUnique({ where: { id: before.id } })).toBeNull();
  expect((await prisma.stashedTodo.findUniqueOrThrow({ where: { id: before.id } })).content).toBe("책 반납하기");
  await expect(page.getByRole("button", { name: "보관함, 1개" })).toBeVisible();

  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(() => prisma.stashedTodo.count({ where: { userId: me.id } })).toBe(0);
  const back = await prisma.todo.findUniqueOrThrow({ where: { id: before.id } });
  expect(formatKST(back.date)).toBe(formatKST(before.date));
  expect(back.order).toBe(before.order);
  await expect(page.getByRole("button", { name: "책 반납하기", exact: true })).toBeVisible();
});

test("보관함에 바로 적고, 고친 뒤 오늘 하기로 꺼내면 오늘 할 일 맨 아래에 붙는다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `적기${testInfo.testId.slice(-6)}${RUN_TAG}`);
  await addTodo(page, "원래 있던 일");
  const me = await prisma.user.findUniqueOrThrow({ where: { email } });

  await openStash(page, 0);
  await expect(page.getByText("날짜를 아직 못 정한 일을 넣어 두세요", { exact: false })).toBeVisible();
  const input = page.getByLabel("보관함에 적을 할 일");
  await input.fill("여행 계획 세우기");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.getByRole("button", { name: "보관함, 1개" })).toBeVisible();
  const row = await prisma.stashedTodo.findFirstOrThrow({ where: { userId: me.id } });
  expect(row.categoryId).toBeNull();

  // 줄을 눌러 이름을 고치고 카테고리를 고른다.
  await page.getByRole("button", { name: "여행 계획 세우기" }).click();
  const dialog = page.getByRole("dialog", { name: "보관함의 할 일" });
  await dialog.getByLabel("보관함 할 일 이름").fill("제주 여행 계획 세우기");
  await dialog.getByRole("button", { name: "보관함 할 일 카테고리" }).click();
  await page.getByRole("radiogroup", { name: "보관함 할 일 카테고리" }).getByRole("radio", { name: "오늘", exact: true }).click();
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await prisma.stashedTodo.findUniqueOrThrow({ where: { id: row.id } })).content).toBe("제주 여행 계획 세우기");
  expect((await prisma.stashedTodo.findUniqueOrThrow({ where: { id: row.id } })).categoryId).not.toBeNull();

  await page.getByRole("button", { name: "제주 여행 계획 세우기" }).click();
  await page.getByRole("dialog", { name: "보관함의 할 일" }).getByRole("button", { name: "오늘 하기" }).click();
  await expect(page.getByText("오늘 할 일로 꺼냈어요")).toBeVisible();
  await expect.poll(() => prisma.stashedTodo.count({ where: { userId: me.id } })).toBe(0);
  const taken = await prisma.todo.findUniqueOrThrow({ where: { id: row.id } });
  const first = await prisma.todo.findFirstOrThrow({ where: { userId: me.id, content: "원래 있던 일" } });
  expect(formatKST(taken.date)).toBe(formatKST(todayKST()));
  expect(taken.order).toBeGreaterThan(first.order);
  await expect(page.getByRole("listitem").filter({ hasText: "제주 여행 계획 세우기" })).toBeVisible();
});

test("안 끝낸 세부 할 일은 같이 들어가고 같이 나오며, 끝낸 세부 할 일은 그 날에 남는다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `세부${testInfo.testId.slice(-6)}${RUN_TAG}`);
  const me = await prisma.user.findUniqueOrThrow({ where: { email } });
  const category = await prisma.category.findFirstOrThrow({ where: { userId: me.id } });
  const today = todayKST();
  const parent = await prisma.todo.create({ data: { userId: me.id, categoryId: category.id, content: "이사 준비", date: today, order: 0 } });
  const open = await prisma.todo.create({ data: { userId: me.id, categoryId: category.id, parentId: parent.id, content: "짐 싸기", date: today, order: 1 } });
  const done = await prisma.todo.create({
    data: { userId: me.id, categoryId: category.id, parentId: parent.id, content: "상자 사기", date: today, order: 2, done: true, doneAt: new Date() },
  });
  await page.reload();
  await expect(homeReady(page)).toBeVisible();

  await openTodo(page, "이사 준비");
  await page.getByRole("dialog").getByRole("button", { name: "보관함에 넣기" }).click();
  await expect.poll(() => prisma.stashedTodo.count({ where: { userId: me.id } })).toBe(2);
  expect((await prisma.stashedTodo.findUniqueOrThrow({ where: { id: open.id } })).parentId).toBe(parent.id);
  // 끝낸 세부 할 일은 오늘의 기록으로 남고 연결만 끊긴다.
  const left = await prisma.todo.findUniqueOrThrow({ where: { id: done.id } });
  expect(left.parentId).toBeNull();
  expect(formatKST(left.date)).toBe(formatKST(today));

  await page.reload();
  await openStash(page, 1);
  await expect(page.getByText("세부 할 일 1개")).toBeVisible();
  await page.getByRole("button", { name: /이사 준비/ }).click();
  const dialog = page.getByRole("dialog", { name: "보관함의 할 일" });
  await dialog.getByRole("button", { name: "다른 날에 하기" }).click();
  const tomorrow = formatKST(addDays(today, 1));
  await chooseDate(page, "꺼낼 날", tomorrow);
  await expect.poll(() => prisma.stashedTodo.count({ where: { userId: me.id } })).toBe(0);
  const parentBack = await prisma.todo.findUniqueOrThrow({ where: { id: parent.id } });
  const childBack = await prisma.todo.findUniqueOrThrow({ where: { id: open.id } });
  expect(formatKST(parentBack.date)).toBe(tomorrow);
  expect(formatKST(childBack.date)).toBe(tomorrow);
  expect(childBack.parentId).toBe(parent.id);
  expect(childBack.categoryId).toBe(parentBack.categoryId);
});

test("다시 꺼낼 날을 정하면 줄에 보이고, 그날이 되면 홈을 열 때 오늘 할 일로 돌아온다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `돌아옴${testInfo.testId.slice(-6)}${RUN_TAG}`);
  const me = await prisma.user.findUniqueOrThrow({ where: { email } });
  const today = todayKST();
  const item = await prisma.stashedTodo.create({ data: { userId: me.id, content: "치과 예약하기", order: 0 } });
  await page.reload();
  await openStash(page, 1);

  await page.getByRole("button", { name: "치과 예약하기" }).click();
  const dialog = page.getByRole("dialog", { name: "보관함의 할 일" });
  const later = addDays(today, 3);
  await chooseDate(page, "다시 꺼낼 날", formatKST(later));
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => {
    const row = await prisma.stashedTodo.findUniqueOrThrow({ where: { id: item.id } });
    return row.returnOn ? formatKST(row.returnOn) : null;
  }).toBe(formatKST(later));
  await expect(page.getByText(/에 돌아와요$/)).toBeVisible();

  // 오늘을 다시 꺼낼 날로 받지는 않는다(그냥 꺼내면 된다).
  await page.getByRole("button", { name: /치과 예약하기/ }).click();
  await chooseDate(page, "다시 꺼낼 날", formatKST(today));
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("다시 꺼낼 날은 내일부터 10년 안에서 골라 주세요.");
  await page.keyboard.press("Escape");

  // 그날이 됐다고 치고(DB에서 오늘로 당긴다) 홈을 열면 오늘 할 일로 돌아와 있다.
  await prisma.stashedTodo.update({ where: { id: item.id }, data: { returnOn: today } });
  await page.reload();
  await expect(homeReady(page)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "치과 예약하기" })).toBeVisible();
  await expect(page.getByRole("button", { name: "보관함, 0개" })).toBeVisible();
  expect(formatKST((await prisma.todo.findUniqueOrThrow({ where: { id: item.id } })).date)).toBe(formatKST(today));
});

test("끝낸 할 일의 창에는 보관함에 넣기가 없다", async ({ page, email }, testInfo) => {
  await signUp(page, email, `끝낸${testInfo.testId.slice(-6)}${RUN_TAG}`);
  await addTodo(page, "끝낸 일");
  await page.getByRole("listitem").filter({ hasText: "끝낸 일" }).getByRole("button", { name: "완료", exact: true }).click();
  await openTodo(page, "끝낸 일");
  await expect(page.getByRole("dialog").getByRole("button", { name: "보관함에 넣기" })).toHaveCount(0);
});
