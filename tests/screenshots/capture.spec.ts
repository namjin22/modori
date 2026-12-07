import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { formatKST } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { FRIEND, ME, seed, today, type Seeded } from "./seed";

const OUT = path.join("docs", "screenshots", process.env.SCREENSHOT_DIR ?? formatKST(today));

const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

/**
 * 창을 페이지 높이만큼 늘려 찍고 되돌린다. fullPage로 찍으면 아래 탭 바(fixed)가 원래 창 높이 자리에 박혀
 * 내용 한가운데를 가린다.
 */
async function shoot(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("창 크기를 알 수 없다.");
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
  await page.screenshot({ path: path.join(OUT, `${name}.jpg`), type: "jpeg", quality: 80 });
  await page.setViewportSize(viewport);
}

/** 창 크기 그대로 한 화면만 찍는다. 화면 위에 덮이는 안내(둘러보기)는 창을 늘리면 보이는 모습과 달라진다. */
async function shootView(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `${name}.jpg`), type: "jpeg", quality: 80 });
}

/**
 * Google Play 스토어 등록정보용. 스토어는 9:16(또는 16:9)만 받아서 창을 늘리지 않고 화면 한 장 크기로 찍는다.
 * 1080×1920이 되도록 405×720에 배율 2.667을 준다. STORE_ASSETS=1일 때만 돈다.
 */
async function shootStore(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  // 스크롤바가 찍혀 오른쪽이 잘려 보인다.
  await page.addStyleTag({ content: "::-webkit-scrollbar{display:none}html{scrollbar-width:none}" });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), type: "png" });
}

let seeded: Seeded;

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  seeded = await seed();
});

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { in: [ME, FRIEND] } } });
  await prisma.$disconnect();
});

// STORE_ASSETS=1은 Google Play용, STORE_ASSETS=ios는 App Store용(iPhone 6.9인치 1320×2868). 둘 다 아니면 릴리스 스크린샷을 찍는다.
const STORE = process.env.STORE_ASSETS === "1";
const IOS = process.env.STORE_ASSETS === "ios";

test.describe("스토어 스크린샷", () => {
  test.skip(!STORE, "STORE_ASSETS=1일 때만 찍는다");
  test.use({ viewport: { width: 405, height: 720 }, deviceScaleFactor: 2.667 });

  test("휴대전화", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/login");
    await page.getByLabel("테스트 이메일").fill(ME);
    await page.getByRole("button", { name: "테스트 로그인" }).click();
    await expect(page.getByRole("button", { name: "공부에 할 일 쓰기" })).toBeVisible();

    const screens: [string, string][] = [
      ["1-home", "/"],
      ["2-calendar", "/?view=month"],
      ["3-social", "/feed"],
      ["4-friend", `/feed/u/${seeded.friendId}`],
      ["5-notifications", "/feed/reactions"],
      ["6-stats", "/stats"],
    ];
    for (const [name, url] of screens) {
      await page.goto(url);
      await shootStore(page, `store-phone-${name}`);
    }
  });
});

test.describe("App Store 스크린샷", () => {
  test.skip(!IOS, "STORE_ASSETS=ios일 때만 찍는다");
  // iPhone 16/17 Pro Max(6.9인치)의 1320×2868. 440×956에 배율 3.
  test.use({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3 });

  test("iPhone", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/login");
    await page.getByLabel("테스트 이메일").fill(ME);
    await page.getByRole("button", { name: "테스트 로그인" }).click();
    await expect(page.getByRole("button", { name: "공부에 할 일 쓰기" })).toBeVisible();

    const screens: [string, string][] = [
      ["1-home", "/"],
      ["2-social", "/feed"],
      ["3-friend", `/feed/u/${seeded.friendId}`],
      ["5-notifications", "/feed/reactions"],
      ["6-stats", "/stats"],
    ];
    for (const [name, url] of screens) {
      await page.goto(url);
      await shootStore(page, `store-ios-${name}`);
    }

    // 반응 보내기 창(떠 있는 창이라 창 크기 그대로, 열리는 움직임이 끝난 뒤).
    await page.goto("/feed");
    await page.getByRole("button", { name: "반응 보내기" }).first().click();
    await expect(page.getByRole("dialog", { name: "반응 보내기" })).toBeVisible();
    await page.waitForTimeout(500);
    await shootStore(page, "store-ios-4-reaction");
  });
});

for (const viewport of STORE || IOS ? [] : VIEWPORTS) {
  test(`${viewport.name} 화면`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ colorScheme: "light" });

    await page.goto("/login");
    await shoot(page, `${viewport.name}-01-login`);

    await page.getByLabel("테스트 이메일").fill(ME);
    await page.getByRole("button", { name: "테스트 로그인" }).click();
    // 데모 계정은 기본 카테고리 대신 직접 만든 카테고리를 쓴다.
    await expect(page.getByRole("button", { name: "공부에 할 일 쓰기" })).toBeVisible();

    const screens: [string, string][] = [
      ["02-home", "/"],
      ...(viewport.name === "phone" ? [["03-calendar", "/?view=month"] as [string, string]] : []),
      ["04-social", "/feed"],
      ["05-friend", `/feed/u/${seeded.friendId}`],
      ["06-notifications", "/feed/reactions"],
      ["07-stats", "/stats"],
      ["08-mypage", "/settings"],
      ["17-ai-connection", "/settings/ai"],
      // 일기와 AI 도우미(2026-11-17). 번호는 둘러보기(18~20) 뒤에 이어 붙인다.
      ["21-diary", "/diary"],
      // 2026-11-24부터 /diary/<날짜>는 읽는 화면이다. 22번은 계속 쓰는 화면을 찍는다.
      ["22-diary-write", `/diary/${formatKST(today)}/edit`],
      ["23-friend-diary", `/feed/u/${seeded.friendId}/diary`],
      ["24-ai-helper", "/ai"],
    ];
    for (const [name, url] of screens) {
      await page.goto(url);
      await shoot(page, `${viewport.name}-${name}`);
    }

    // 둘러보기(2026-11-16): 첫 안내, 달력을 짚은 단계, 할 일 줄을 짚은 단계. 구멍이 자리 잡는 움직임(0.3초)이 끝난 뒤 찍는다.
    await page.goto("/?tour=1");
    const tour = page.getByRole("dialog", { name: "모도리 둘러보기" });
    await expect(tour).toBeVisible();
    await shootView(page, `${viewport.name}-18-tour-intro`);
    await tour.getByRole("button", { name: "시작하기" }).click();
    await tour.getByRole("button", { name: "다음" }).click();
    await expect(tour.getByRole("heading", { name: "달력", exact: true })).toBeVisible();
    await page.waitForTimeout(600);
    await shootView(page, `${viewport.name}-19-tour-calendar`);
    while (!(await tour.getByRole("heading", { name: "할 일 줄", exact: true }).isVisible())) {
      await tour.getByRole("button", { name: "다음" }).click();
    }
    await page.waitForTimeout(600);
    await shootView(page, `${viewport.name}-20-tour-todo`);
    await page.keyboard.press("Escape");

    // 할 일을 눌렀을 때 뜨는 창(메모, 다른 날에 하기).
    await page.goto("/");
    await page.getByRole("button", { name: /^수학 문제집 3장/ }).click();
    // 끝낸 할 일이면 "다른 날 또 하기", 안 끝낸 일이면 "다른 날에 하기"다(2026-10-14).
    await page.getByRole("button", { name: /^다른 날(에| 또) 하기$/ }).click();
    // 날짜 칸이 떠오르는 움직임(animate-rise)이 끝난 뒤 찍는다. 안 기다리면 흐리게 찍혔다(2026-11-24).
    await page.waitForTimeout(600);
    await shoot(page, `${viewport.name}-10-todo-sheet`);

    // 9/30 이후 새로 생긴 화면: 친구의 팔로우 목록, 반응을 누른 사람 창, 일정 만들기 창.
    await page.goto(`/feed/u/${seeded.friendId}/following`);
    await shoot(page, `${viewport.name}-11-friend-following`);

    await page.goto("/feed");
    await page.getByRole("button", { name: /누가 눌렀는지 보기/ }).first().click();
    await expect(page.getByRole("dialog", { name: "누가 눌렀어요" })).toBeVisible();
    await shoot(page, `${viewport.name}-12-reaction-who`);

    await page.goto("/");
    await page.getByRole("button", { name: "일정", exact: true }).click();
    await expect(page.getByLabel("새 일정 이름")).toBeVisible();
    await shoot(page, `${viewport.name}-13-event-form`);

    // 날짜 고르는 창(일정 만들기 안에서 시작일을 누른다).
    await page.getByRole("button", { name: /^새 일정 시작일:/ }).click();
    await expect(page.getByRole("dialog", { name: "날짜 고르기" })).toBeVisible();
    // 떠 있는 창은 열리는 움직임이 끝난 뒤, 늘리지 않은 창 크기 그대로 찍는다(늘리면 창이 페이지 가운데로 가 버린다).
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `${viewport.name}-14-date-picker.jpg`), type: "jpeg", quality: 80 });

    // 반응 보내기 창: 캐릭터 탭과 이모지 탭. 떠 있는 창이라 14번처럼 창 크기 그대로 찍는다.
    await page.goto("/feed");
    await page.getByRole("button", { name: "반응 보내기" }).first().click();
    const picker = page.getByRole("dialog", { name: "반응 보내기" });
    await expect(picker).toBeVisible();
    await picker.getByRole("tab", { name: "몽이" }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `${viewport.name}-15-reaction-picker.jpg`), type: "jpeg", quality: 80 });
    await picker.getByRole("tab", { name: "이모지" }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `${viewport.name}-16-reaction-emoji.jpg`), type: "jpeg", quality: 80 });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await shoot(page, `${viewport.name}-09-home-dark`);
  });
}
