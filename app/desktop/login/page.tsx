import type { Metadata } from "next";

import { AutoSubmit } from "@/components/auto-submit";
import { DesktopHandoff } from "@/components/desktop-handoff";
import { Dori } from "@/components/dori";
import { APP_LOGIN_PROVIDERS, isAppLoginProvider, isChallenge, isMobileSource, issueDesktopCode } from "@/lib/desktop-login";
import { auth } from "@/lib/i18n/messages/auth";
import { getT } from "@/lib/i18n/server";
import { getCurrentUser, requireUser } from "@/lib/session";

import { continueDesktopLogin, switchDesktopAccount } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT(auth))("dlPageTitle"), robots: { index: false } };
}

/**
 * 데스크톱 앱이 연 브라우저 화면. 로그인이 안 돼 있으면 requireUser가 로그인(가입) 뒤 이리로 돌려보낸다.
 * 한 번 쓰는 코드를 만들어 modori:// 주소로 앱을 연다(lib/desktop-login.ts).
 */
export default async function DesktopLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ challenge?: string; provider?: string; confirmed?: string; from?: string }>;
}) {
  const { challenge, provider, confirmed, from } = await searchParams;
  const t = await getT(auth);
  const mobileFrom = isMobileSource(from) ? from : null;
  if (!isChallenge(challenge)) {
    return (
      <Frame mood="confused" title={t("dlRestartTitle")}>
        {t("dlRestartBody")}
      </Frame>
    );
  }

  // 앱에서 Google·DataGSM 버튼을 눌러 왔고 아직 로그인 전이면, 로그인 버튼을 한 번 더 누르지 않게 바로 이어 간다.
  if (isAppLoginProvider(provider) && !(await getCurrentUser())) {
    return (
      <Frame mood="hello" title={t("dlGoingTitle")}>
        <AutoSubmit action={continueDesktopLogin}>
          <input type="hidden" name="provider" value={provider} />
          <input type="hidden" name="challenge" value={challenge} />
          {mobileFrom && <input type="hidden" name="from" value={mobileFrom} />}
          <button
            type="submit"
            className="flex h-14 w-full items-center justify-center rounded-2xl bg-brand text-base font-semibold text-brand-contrast"
          >
            {t("dlContinueWith", { provider: APP_LOGIN_PROVIDERS[provider] })}
          </button>
        </AutoSubmit>
      </Frame>
    );
  }

  // 모바일 앱은 닉네임·사진 정하기(가입)를 브라우저 창에서 하지 않는다. 그 화면이 앱 위에 뜬 웹 창이라 앱이 아니라 웹사이트처럼 보였다.
  // 코드를 받아 앱으로 돌아가면 앱 창이 "/"에서 온보딩으로 보낸다. 로그인 전이면 requireUser가 로그인 화면으로 보낸다.
  const user = (mobileFrom ? await getCurrentUser() : null) ?? (await requireUser());
  const name = user.nickname ?? t("dlFallbackName");

  // 앱에서 로그아웃해도 이 브라우저의 로그인은 남는다. 앱에서 로그인 버튼을 눌렀는데 이미 로그인돼 있으면
  // 그 계정으로 바로 넘기지 않고, 이 계정으로 갈지 다른 계정으로 갈지 묻는다.
  if (isAppLoginProvider(provider) && confirmed !== "1") {
    return (
      <Frame mood="hello" title={t("dlConfirmTitle", { name })}>
        <p>{t("dlAlreadyIn")}</p>
        <a
          href={`/desktop/login?challenge=${encodeURIComponent(challenge)}&provider=${provider}&confirmed=1${mobileFrom ? `&from=${mobileFrom}` : ""}`}
          className="flex h-14 w-full items-center justify-center rounded-2xl bg-brand text-base font-semibold text-brand-contrast"
        >
          {t("dlContinueAs", { name })}
        </a>
        <form action={switchDesktopAccount} className="flex w-full flex-col">
          <input type="hidden" name="provider" value={provider} />
          <input type="hidden" name="challenge" value={challenge} />
          {mobileFrom && <input type="hidden" name="from" value={mobileFrom} />}
          <button
            type="submit"
            className="flex h-14 w-full items-center justify-center rounded-2xl bg-surface text-base font-semibold text-foreground"
          >
            {t("dlOtherAccount")}
          </button>
        </form>
      </Frame>
    );
  }

  const code = await issueDesktopCode(user.id, challenge);

  return (
    <Frame mood="hello" title={user.nickname ? t("dlBackNamed", { name: user.nickname }) : t("dlBack")}>
      <DesktopHandoff href={`modori://login?code=${encodeURIComponent(code)}`} />
    </Frame>
  );
}

function Frame({
  mood,
  title,
  children,
}: {
  mood: "hello" | "confused";
  title: string;
  children: React.ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col items-center justify-center gap-4 px-6 text-center">
      <Dori mood={mood} size={110} />
      <h1 className="text-xl font-bold">{title}</h1>
      <div className="flex w-full flex-col gap-3 text-sm text-muted">{children}</div>
    </main>
  );
}
