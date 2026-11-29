import { createSign } from "node:crypto";

import { apnsConfigFromEnv, sendToApns } from "@/lib/apns";
import { localeOrDefault, type Locale } from "@/lib/i18n";
import { prisma } from "@/lib/prisma";
import { sendToWebSubscriptions, vapidFromEnv } from "@/lib/web-push";

/**
 * 푸시 알림(받은 반응, 새 팔로워, 친구가 끝낸 일, 내가 정한 알림, 오늘 일정). Android 앱은 Google FCM(HTTP v1)으로, iOS 앱은 lib/apns.ts가 APNs로,
 * 컴퓨터 브라우저는 lib/web-push.ts가 웹 푸시로 보낸다.
 *
 * 새 의존성 없이 Node의 crypto로 서비스 계정 서명(JWT)을 만들어 액세스 토큰을 받는다. 서비스 계정 키는 서버 환경 변수
 * FIREBASE_SERVICE_ACCOUNT(JSON 통째로 또는 base64)에만 두고, 없으면 아무것도 보내지 않는다(개발·테스트).
 * 알림을 못 보내도 반응·팔로우 자체는 성공해야 하므로 오류는 삼키지 않고 기록만 남기고 넘긴다.
 */

const recentNotices = new Map<string, number>();
const NOTICE_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * 같은 사람이 같은 상대에게 보내는 같은 종류의 알림은 10분에 한 번만 보낸다. 반응이나 팔로우를 껐다 켜며 상대 폰을 계속
 * 울리지 못하게 한다. 서버 메모리에만 두므로(저장하지 않음) 재시작하면 비워진다.
 */
export function shouldNotify(key: string, now: number = Date.now()): boolean {
  const last = recentNotices.get(key);
  if (last !== undefined && now - last < NOTICE_COOLDOWN_MS) return false;
  recentNotices.set(key, now);
  // 오래된 것을 가끔 비운다. 사람 수만큼만 쌓이지만 끝없이 자라지 않게 한다.
  if (recentNotices.size > 5000) {
    for (const [k, t] of recentNotices) if (now - t >= NOTICE_COOLDOWN_MS) recentNotices.delete(k);
  }
  return true;
}

export type PushMessage = {
  title: string;
  body: string;
  /** 알림을 누르면 앱이 열 화면. 모도리 안의 경로("/feed/reactions")만 쓴다. */
  url: string;
  /** 같은 tag는 기기에서 하나로 묶인다(짧은 시간 안의 같은 알림이 쌓이지 않는다). */
  tag?: string;
};

/** 보낼 문구. 받는 사람의 언어에 따라 달라지는 문구는 언어를 받아 문구를 돌려주는 함수로 준다. */
export type PushInput = PushMessage | ((locale: Locale) => PushMessage);

export type ServiceAccount = { project_id: string; client_email: string; private_key: string };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

/** 환경 변수 값(JSON 또는 base64로 감싼 JSON)을 읽는다. 형식이 틀리면 null. */
export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw) return null;
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  try {
    const parsed = JSON.parse(text) as Partial<ServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return { project_id: parsed.project_id, client_email: parsed.client_email, private_key: parsed.private_key };
  } catch (error) {
    console.error("[push] FIREBASE_SERVICE_ACCOUNT를 읽지 못했다.", error instanceof Error ? error.name : error);
    return null;
  }
}

/** 액세스 토큰을 받을 때 내미는 서명된 신청서(JWT, RS256). */
export function createAssertion(account: ServiceAccount, nowSeconds: number): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 }),
  );
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(account.private_key);
  return `${header}.${claims}.${base64url(signature)}`;
}

/** FCM v1 요청 본문. 알림 문구는 그대로 화면에 뜨고, url은 눌렀을 때 앱이 읽는 값이다. */
export function buildFcmBody(token: string, message: PushMessage) {
  return {
    message: {
      token,
      notification: { title: message.title, body: message.body },
      data: { url: message.url },
      android: {
        priority: "HIGH",
        notification: message.tag ? { tag: message.tag } : {},
      },
    },
  };
}

type Fetch = typeof fetch;

let cached: { token: string; expiresAt: number } | null = null;

async function accessToken(account: ServiceAccount, fetchImpl: Fetch, nowMs: number): Promise<string | null> {
  if (cached && cached.expiresAt - 60_000 > nowMs) return cached.token;
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: createAssertion(account, Math.floor(nowMs / 1000)),
    }),
  });
  if (!response.ok) {
    console.error("[push] 액세스 토큰을 받지 못했다.", response.status);
    return null;
  }
  const json = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) return null;
  cached = { token: json.access_token, expiresAt: nowMs + (json.expires_in ?? 3600) * 1000 };
  return cached.token;
}

/** 시험에서 캐시를 비운다. */
export function resetPushCache() {
  cached = null;
}

// 응답이 오지 않고 걸리면 undici 기본(약 5분)까지 이 사람의 알림 발송이 붙잡힌다. APNs·웹 푸시와 같이 10초로 자른다.
const FCM_TIMEOUT_MS = 10_000;

/**
 * 기기 알림 번호들에 같은 알림을 보낸다. Google이 "더는 없는 번호"(앱을 지운 기기 등)라고 답한 번호를 돌려준다.
 */
export async function sendToTokens(
  tokens: string[],
  message: PushMessage,
  account: ServiceAccount,
  fetchImpl: Fetch = fetch,
  nowMs: number = Date.now(),
): Promise<string[]> {
  if (tokens.length === 0) return [];
  const access = await accessToken(account, fetchImpl, nowMs);
  if (!access) return [];

  const gone: string[] = [];
  for (const token of tokens) {
    // 번호 하나가 던지거나 멈춰도 같은 사람의 다른 기기에는 보내고, 그때까지 모은 "없는 번호"도 잃지 않는다.
    try {
      const response = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify(buildFcmBody(token, message)),
        signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
      });
      if (response.ok) continue;
      const text = await response.text();
      // 404 UNREGISTERED: 이 번호는 더 쓸 수 없다. 그 밖의 오류(일시 장애 등)는 번호를 남겨 두고 기록만 한다.
      if (response.status === 404 || text.includes("UNREGISTERED")) gone.push(token);
      else console.error("[push] 알림을 보내지 못했다.", response.status, text.slice(0, 200));
    } catch (error) {
      console.error("[push] 알림을 보내지 못했다.", error instanceof Error ? error.name : error);
    }
  }
  return gone;
}

/**
 * 사람 한 명의 모든 기기에 알림을 보낸다. Android는 FCM(서비스 계정 키), iOS는 APNs(Apple 키), 컴퓨터 브라우저는 웹 푸시(VAPID 키)로
 * 나눠 보내고, 해당 키가 서버에 없으면 그쪽은 조용히 넘어간다. 한쪽이 실패해도 다른 쪽은 보낸다.
 * 오늘 일정 알림은 `web: false`로 부른다. 앱 푸시로만 허용한 것이다(CLAUDE.md 규칙 7).
 */
export async function sendPushToUser(
  userId: string,
  input: PushInput,
  { web = true }: { web?: boolean } = {},
): Promise<void> {
  const account = parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT);
  const apns = apnsConfigFromEnv();
  const vapid = web ? vapidFromEnv() : null;
  if (!account && !apns && !vapid) return;
  try {
    const [rows, subscriptions, owner] = await Promise.all([
      account || apns ? prisma.pushToken.findMany({ where: { userId }, select: { token: true, platform: true } }) : [],
      vapid
        ? prisma.webPushSubscription.findMany({ where: { userId }, select: { endpoint: true, p256dh: true, auth: true } })
        : [],
      // 문구를 받는 사람의 언어로 만들어야 하면 그 사람의 언어를 읽는다.
      typeof input === "function" ? prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }) : null,
    ]);
    const message = typeof input === "function" ? input(localeOrDefault(owner?.locale)) : input;
    const tokensOf = (platform: string) => rows.filter((row) => row.platform === platform).map((row) => row.token);

    const [android, ios, browsers] = await Promise.allSettled([
      account ? sendToTokens(tokensOf("android"), message, account) : Promise.resolve([] as string[]),
      apns ? sendToApns(tokensOf("ios"), message, apns) : Promise.resolve([] as string[]),
      vapid ? sendToWebSubscriptions(subscriptions, message, vapid) : Promise.resolve([] as string[]),
    ]);
    const gone: string[] = [];
    for (const result of [android, ios]) {
      if (result.status === "fulfilled") gone.push(...result.value);
      else console.error("[push] 알림을 보내는 중 오류가 났다.", result.reason);
    }
    if (gone.length > 0) await prisma.pushToken.deleteMany({ where: { token: { in: gone } } });
    if (browsers.status === "rejected") console.error("[push] 웹 푸시를 보내는 중 오류가 났다.", browsers.reason);
    else if (browsers.value.length > 0) {
      await prisma.webPushSubscription.deleteMany({ where: { endpoint: { in: browsers.value } } });
    }
  } catch (error) {
    console.error("[push] 알림을 보내는 중 오류가 났다.", error);
  }
}
