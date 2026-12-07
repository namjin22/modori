"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { useT } from "@/components/locale-provider";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";

/**
 * "우선순위로 보기"를 켰을 때 오늘의 할 일 자리(2026-12-07). 지금 할 차례인 일 하나만 보이고, 체크하면 다음 일이 올라온다.
 * 다 끝냈을 때의 축하는 위 진행 막대(TodoProgress)가 띄워서 여기서는 따로 말하지 않는다.
 * 새 할 일은 카테고리 이름을 눌러 적으므로, "모두 보기"로 평소 목록을 잠깐 펼칠 수 있게 둔다.
 */
export function PriorityFocus({ current, remaining, onShowAll }: { current: ReactNode | null; remaining: number; onShowAll: () => void }) {
  const t = useT(todoMessages);
  return (
    <section aria-labelledby="priority-now" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="priority-now" className="text-sm font-semibold">
          {t("priorityNow")}
        </h2>
        <Link prefetch={false} href="/priority" className="text-sm text-brand">
          {t("priorityEdit")}
        </Link>
      </div>
      {current && <div className="rounded-2xl bg-surface px-3">{current}</div>}
      <div className="flex items-center justify-between gap-2 text-sm text-muted">
        <span>{remaining > 0 ? t("priorityRemaining", { count: remaining }) : null}</span>
        <button type="button" onClick={onShowAll} className="rounded-full px-3 py-1 hover:bg-surface-hover hover:text-foreground">
          {t("priorityShowAll")}
        </button>
      </div>
    </section>
  );
}
