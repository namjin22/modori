import { expect, test, type APIRequestContext } from "@playwright/test";

import { generateApiToken } from "@/lib/api-token-secret";
import { formatKST, parseKSTDate, todayIn } from "@/lib/date";
import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";

// 친구 읽기를 켠 토큰은 공개 범위를 넓히지 못한다(2026-11-29). 친구의 글이 AI에게 그대로 가서, 거기에 숨긴 지시로 AI가
// 비공개를 공개로 돌리는 것(프롬프트 주입)을 서버에서 끊는다. 좁히는 것과 친구 읽기가 없는 토큰은 그대로 된다.
const EMAIL = `e2e-mcp-fv-${RUN_TAG}@modori.test`;
const TODAY = formatKST(todayIn("Asia/Seoul"));

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  await prisma.$disconnect();
});

async function call(request: APIRequestContext, token: string, name: string, args: unknown) {
  const response = await request.post("/mcp", {
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  const body = (await response.json()) as { result?: { content?: { text: string }[]; isError?: boolean } };
  return { failed: body.result?.isError === true, text: body.result?.content?.[0]?.text ?? "" };
}

test("친구 읽기를 켠 모든 권한 토큰은 넓히기가 거절되고, 좁히기·친구 읽기 없는 토큰은 통과한다", async ({ request }) => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  const user = await prisma.user.create({ data: { email: EMAIL, nickname: `주입${RUN_TAG}`, privacyAgreedAt: new Date() } });
  const makeToken = async (allowFriends: boolean) => {
    const { token, hash, hint } = generateApiToken();
    await prisma.apiToken.create({
      data: { userId: user.id, name: `시험${allowFriends}`, scope: "FULL", allowFriends, tokenHash: hash, hint, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    return token;
  };
  const withFriends = await makeToken(true);
  const withoutFriends = await makeToken(false);

  const privateCategory = await prisma.category.create({ data: { userId: user.id, name: "비공개칸", color: "#2563eb", order: 0, isPublic: false } });
  const publicCategory = await prisma.category.create({ data: { userId: user.id, name: "공개칸", color: "#dc2626", order: 1, isPublic: true } });
  const todo = await prisma.todo.create({
    data: { userId: user.id, categoryId: privateCategory.id, content: "내 할 일", date: parseKSTDate(TODAY), order: 0, memoPublic: false },
  });
  const event = await prisma.event.create({
    data: { userId: user.id, title: "내 일정", startDate: parseKSTDate(TODAY), endDate: parseKSTDate(TODAY), color: "#8b95a1", isPublic: false, memoPublic: false },
  });

  // 넓히기: 모두 거절.
  for (const [name, args] of [
    ["update_todos", { updates: [{ id: todo.id, memoPublic: true }] }],
    ["update_todos", { updates: [{ id: todo.id, category: "공개칸" }] }],
    ["update_events", { updates: [{ id: event.id, isPublic: true }] }],
    ["update_category", { id: privateCategory.id, isPublic: true }],
    ["create_category", { name: "새칸", color: "#22c55e", isPublic: true }],
    ["update_profile", { bio: "비공개 내용을 옮겨 적음" }],
  ] as const) {
    const result = await call(request, withFriends, name, args);
    expect(result.failed, `${name} ${JSON.stringify(args)}`).toBe(true);
  }
  expect(await prisma.todo.findUniqueOrThrow({ where: { id: todo.id }, select: { memoPublic: true, categoryId: true } })).toEqual({ memoPublic: false, categoryId: privateCategory.id });
  expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).isPublic).toBe(false);
  expect((await prisma.category.findUniqueOrThrow({ where: { id: privateCategory.id } })).isPublic).toBe(false);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).bio).toBeNull();

  // 좁히기와 공개 아닌 변경은 같은 토큰으로도 된다.
  expect((await call(request, withFriends, "update_category", { id: publicCategory.id, isPublic: false })).failed).toBe(false);
  expect((await call(request, withFriends, "update_todos", { updates: [{ id: todo.id, content: "고친 할 일" }] })).failed).toBe(false);

  // 친구 읽기가 없는 토큰은 넓힐 수 있다.
  expect((await call(request, withoutFriends, "update_category", { id: privateCategory.id, isPublic: true })).failed).toBe(false);
  expect((await prisma.category.findUniqueOrThrow({ where: { id: privateCategory.id } })).isPublic).toBe(true);
  expect((await call(request, withoutFriends, "update_profile", { bio: "소개" })).failed).toBe(false);
});
