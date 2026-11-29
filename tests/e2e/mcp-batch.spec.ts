import { expect, test } from "@playwright/test";

import { generateApiToken } from "@/lib/api-token-secret";
import { prisma } from "@/lib/prisma";

import { RUN_TAG } from "./run-tag";

// /mcp는 JSON-RPC 배치(요청 하나에 호출 여러 개)를 받지 않는다. 속도 제한이 HTTP 요청 하나를 한 번으로 세서, 배치로 읽기 도구를 한꺼번에 100번 돌릴 수 있었다(2026-11-29 검증에서 찾음).
const EMAIL = `e2e-mcp-batch-${RUN_TAG}@modori.test`;

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  await prisma.$disconnect();
});

test("배치 요청은 400으로 거절하고 한 건씩 보내는 요청은 그대로 받는다", async ({ request }) => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  const user = await prisma.user.create({ data: { email: EMAIL, nickname: `배치${RUN_TAG}`, privacyAgreedAt: new Date() } });
  const { token, hash, hint } = generateApiToken();
  await prisma.apiToken.create({
    data: { userId: user.id, name: "시험", scope: "READ", tokenHash: hash, hint, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` };

  const one = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const batch = await request.post("/mcp", { headers, data: [one, { ...one, id: 2 }] });
  expect(batch.status()).toBe(400);
  expect(await batch.text()).toContain("Batch requests are not supported");

  const single = await request.post("/mcp", { headers, data: one });
  expect(single.status()).toBe(200);
});
