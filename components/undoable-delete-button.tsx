"use client";

import { useTransition } from "react";

import { useT } from "@/components/locale-provider";
import { useToast } from "@/components/toast";
import { common } from "@/lib/i18n/messages/common";
import { unstable_rethrow } from "next/navigation";

/**
 * 누르면 확인 없이 바로 지우고, 아래에 "되돌리기"를 띄운다.
 * 확인창은 매번 한 번 더 누르게 만들면서도 습관적으로 넘기게 되어 실수를 잘
 * 못 막는다. 지운 뒤 되살릴 수 있는 편이 빠르고 안전하다.
 */
export function UndoableDeleteButton<Snapshot>({
  id,
  remove,
  restore,
  message,
  onDone,
  className,
}: {
  id: string;
  remove: (id: string) => Promise<Snapshot | null>;
  // 되살리지 못한 까닭을 돌려주면 알림으로 보여준다.
  restore: (snapshot: Snapshot) => Promise<string | void>;
  message: string;
  // 떠 있는 창 안에서 지웠으면 그 창도 닫아야 한다.
  onDone?: () => void;
  className?: string;
}) {
  const toast = useToast();
  const t = useT(common);
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    startTransition(async () => {
      try {
        const snapshot = await remove(id);
        // 이미 없는 항목이어도(다른 탭에서 먼저 지웠을 수 있다) 창은 닫는다.
        if (snapshot) {
          toast({
            message,
            action: { label: t("undo"), run: () => restore(snapshot) },
          });
        }
        // 지우지 못했을 때는 창을 닫지 않는다. 창 안에서 고치던 글이 사라지면 안 된다.
        onDone?.();
      } catch (error) {
        // 세션이 끊겨 서버가 redirect("/login")을 하면 그것도 예외로 넘어온다. 삼키지 않고 돌려줘야 로그인 화면으로 간다.
        unstable_rethrow(error);
        console.error("[delete] 지우지 못했다.", error);
        toast({ message: t("deleteFailed") });
      }
    });
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      className={`${className ?? ""} disabled:opacity-50`}
    >
      {t("delete")}
    </button>
  );
}
