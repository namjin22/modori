"use client";

import { useOptimistic, useTransition } from "react";

import { savePriorityOrder, setPriorityMode } from "@/app/(tabs)/priority/actions";
import { LabeledSwitch } from "@/components/labeled-switch";
import { useT } from "@/components/locale-provider";
import { SortableList } from "@/components/sortable-list";
import { useSaveFailure } from "@/components/use-save-failure";
import { NO_CATEGORY_COLOR } from "@/lib/colors";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";

export type PriorityItem = { id: string; content: string; done: boolean; color: string | null };

/**
 * 우선순위 화면. 아래 "아직 정하지 않은 할 일"을 누르는 차례대로 위 "순서" 끝에 붙고, 순서 안에서는 끌어서 바꾼다.
 * 폰에서 끌기만으로 열 개를 늘어놓으면 길게 누르고 옮기기를 열 번 해야 한다. 처음 정할 때는 누르기, 고칠 때만 끌기.
 * 무엇을 바꾸든 순서 전체를 서버에 다시 저장한다(app/(tabs)/priority/actions.ts).
 */
export function PriorityBoard({ items, ranked, on }: { items: PriorityItem[]; ranked: string[]; on: boolean }) {
  const t = useT(todoMessages);
  const [order, setOrder] = useOptimistic(ranked);
  const [mode, setMode] = useOptimistic(on);
  const [, startTransition] = useTransition();
  const saveFailed = useSaveFailure();

  const byId = new Map(items.map((item) => [item.id, item]));
  const rankedItems = order.flatMap((id) => byId.get(id) ?? []);
  const inOrder = new Set(order);
  // 끝낸 일은 순서를 정할 까닭이 없다. 이미 순서에 있던 끝낸 일은 위에 그대로 남는다.
  const rest = items.filter((item) => !inOrder.has(item.id) && !item.done);

  function save(next: string[]) {
    startTransition(async () => {
      setOrder(next);
      try {
        await savePriorityOrder(next);
      } catch (error) {
        saveFailed(error);
      }
    });
  }

  function toggle(next: boolean) {
    startTransition(async () => {
      setMode(next);
      try {
        await setPriorityMode(next);
      } catch (error) {
        saveFailed(error);
      }
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl bg-surface p-4">
        <LabeledSwitch name="priorityMode" title={t("priorityModeTitle")} description={t("priorityModeHint")} checked={mode} onChange={toggle} />
      </section>

      {items.length === 0 ? (
        <p className="text-sm text-muted">{t("priorityNoTodos")}</p>
      ) : (
        <>
          <section aria-labelledby="priority-ranked" className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="priority-ranked" className="font-semibold">
                {t("priorityRanked")}
              </h2>
              {order.length > 0 && (
                <button type="button" onClick={() => save([])} className="text-sm text-muted hover:text-foreground">
                  {t("priorityClear")}
                </button>
              )}
            </div>
            {rankedItems.length === 0 ? (
              <p className="text-sm text-muted">{t("priorityRankedEmpty")}</p>
            ) : (
              // 번호는 CSS 카운터로 매긴다. 끄는 동안 목록이 줄 차례를 먼저 바꾸므로, 서버 응답을 기다리지 않고 번호가 따라간다.
              <div className="flex flex-col gap-2 [counter-reset:rank]">
                <p className="text-xs text-muted">{t("priorityRankedHint")}</p>
                <SortableList
                  variant="card"
                  gap="gap-2"
                  noun={t("priorityNoun")}
                  items={rankedItems.map((item) => ({
                    id: item.id,
                    label: item.content,
                    node: <RankedRow item={item} onRemove={() => save(order.filter((id) => id !== item.id))} />,
                  }))}
                  save={(next) => savePriorityOrder(next)}
                />
              </div>
            )}
          </section>

          <section aria-labelledby="priority-rest" className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h2 id="priority-rest" className="font-semibold">
                {t("priorityRest")}
              </h2>
              {rest.length > 0 && <p className="text-xs text-muted">{t("priorityRestHint")}</p>}
            </div>
            {rest.length === 0 ? (
              <p className="text-sm text-muted">{t("priorityRestEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {rest.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-label={t("priorityAdd", { item: item.content })}
                      onClick={() => save([...order, item.id])}
                      className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-3 text-left transition-colors hover:bg-surface-hover active:scale-[0.99]"
                    >
                      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-lg text-muted">
                        +
                      </span>
                      <ColorDot color={item.color} />
                      <span className="min-w-0 flex-1 truncate">{item.content}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ColorDot({ color }: { color: string | null }) {
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color ?? NO_CATEGORY_COLOR }} />;
}

/** 순서의 한 줄: 번호, 색, 내용, 빼기. 줄 아무 데나 잡고 끈다(폰은 길게 눌러 집는다). */
function RankedRow({ item, onRemove }: { item: PriorityItem; onRemove: () => void }) {
  const t = useT(todoMessages);
  return (
    <div className="flex items-center gap-3 py-2 pl-4 pr-2" data-priority-row={item.content}>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-brand-contrast [counter-increment:rank] before:content-[counter(rank)]" />
      <ColorDot color={item.color} />
      <span className={`min-w-0 flex-1 truncate ${item.done ? "text-muted line-through" : ""}`}>
        {item.content}
        {item.done && <span className="sr-only"> ({t("priorityDoneMark")})</span>}
      </span>
      <button
        type="button"
        data-no-drag
        aria-label={t("priorityRemove", { item: item.content })}
        onClick={onRemove}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-lg text-muted hover:bg-surface-hover hover:text-foreground"
      >
        ×
      </button>
    </div>
  );
}
