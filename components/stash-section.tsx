"use client";

import { useRef, useState, useTransition } from "react";

import {
  addStashAction,
  deleteStashAction,
  restoreStashAction,
  takeOutStashAction,
  updateStashAction,
} from "@/app/(tabs)/stash-actions";
import { ChoicePicker } from "@/components/choice-picker";
import { DatePicker } from "@/components/date-picker";
import { useLocale, useT } from "@/components/locale-provider";
import { Modal } from "@/components/modal";
import { SubmitButton } from "@/components/submit-button";
import { useToast } from "@/components/toast";
import { UndoableDeleteButton } from "@/components/undoable-delete-button";
import { useSaveFailure } from "@/components/use-save-failure";
import { NO_CATEGORY_COLOR } from "@/lib/colors";
import { parseKSTDate } from "@/lib/date";
import { formatMonthDay } from "@/lib/i18n/format";
import { common } from "@/lib/i18n/messages/common";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";
import type { StashItem } from "@/lib/stash";

type CategoryOption = { id: string; name: string; color: string };

/**
 * 할 일 보관함(2026-12-14 요청): 날짜를 아직 못 정한 할 일을 담아 두는 곳. 홈의 할 일 아래에 접혀 있고, 날짜가 없어 어느 날을 보든 같다.
 * 접힌 줄에 개수가 보여 담아 둔 것을 잊지 않게 한다(관리 메뉴 안에 두면 열어 보지 않게 된다는 판단, docs/decisions.md).
 * 펼치면 바로 적는 칸과 목록이 나오고, 한 줄을 누르면 고치기·다시 꺼낼 날·꺼내기·지우기 창이 뜬다.
 */
export function StashSection({ items, categories, today }: { items: StashItem[]; categories: CategoryOption[]; today: string }) {
  const t = useT(todoMessages);
  const [open, setOpen] = useState(false);

  return (
    <section aria-label={t("stashTitle")} className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t("stashToggle", { count: items.length })}
        onClick={() => setOpen(!open)}
        className="flex h-11 items-center justify-between rounded-2xl bg-surface px-4 text-sm hover:bg-surface-hover"
      >
        <span className="font-medium">{t("stashTitle")}</span>
        <span aria-hidden className="flex items-center gap-2 text-muted">
          <span className="tabular-nums">{items.length}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`transition-transform ${open ? "rotate-180" : ""}`}>
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>

      {open && (
        <div className="flex animate-rise flex-col gap-2 rounded-2xl bg-surface p-3">
          <StashAdder />
          {items.length === 0 ? (
            <p className="px-1 py-2 text-sm text-muted">{t("stashEmpty")}</p>
          ) : (
            <ul className="flex flex-col">
              {items.map((item) => (
                <li key={item.id}>
                  <StashRow item={item} categories={categories} today={today} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** 보관함에 날짜 없이 바로 적는 칸. 카테고리는 적은 뒤 그 줄을 눌러 고른다(칸을 하나로 두어 빠르게 적게). */
function StashAdder() {
  const t = useT(todoMessages);
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const saveFailed = useSaveFailure();

  function submit() {
    const field = input.current;
    const text = field?.value.trim() ?? "";
    if (!field || !text) return;
    field.value = "";
    const formData = new FormData();
    formData.set("content", text);
    startTransition(async () => {
      try {
        const result = await addStashAction(formData);
        if (!result.ok) {
          // 그사이 다음 것을 적고 있었으면 덮지 않는다.
          if (field.value === "") field.value = text;
          toast({ message: result.message });
        }
      } catch (error) {
        if (field.value === "") field.value = text;
        saveFailed(error);
      }
    });
  }

  return (
    <div className="flex items-center gap-2">
      <input
        ref={input}
        maxLength={200}
        placeholder={t("stashPlaceholder")}
        aria-label={t("stashInputLabel")}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          submit();
        }}
        className="h-10 min-w-0 flex-1 rounded-xl bg-surface-hover px-3 text-sm outline-none placeholder:text-muted focus:ring-2 focus:ring-brand"
      />
      <button type="button" disabled={pending} onClick={submit} className="h-10 shrink-0 rounded-xl px-3 text-sm font-semibold text-brand hover:bg-surface-hover disabled:opacity-50">
        {t("stashSubmit")}
      </button>
    </div>
  );
}

function StashRow({ item, categories, today }: { item: StashItem; categories: CategoryOption[]; today: string }) {
  const t = useT(todoMessages);
  const tc = useT(common);
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const saveFailed = useSaveFailure();
  const color = item.color ?? item.category?.color ?? NO_CATEGORY_COLOR;

  function takeOut(day: string) {
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await takeOutStashAction(item.id, day);
        if (!result.ok) {
          setMessage(result.message);
          return;
        }
        setOpen(false);
        toast({ message: result.message });
      } catch (error) {
        saveFailed(error);
      }
    });
  }

  const button = "h-10 flex-1 rounded-xl border border-border text-sm font-medium disabled:opacity-50";

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setPicking(false);
          setMessage(null);
          setOpen(true);
        }}
        className="flex w-full items-start gap-3 rounded-xl px-1 py-2.5 text-left hover:bg-surface-hover"
      >
        <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{item.content}</span>
          {(item.children.length > 0 || item.returnOn) && (
            <span className="text-xs text-muted">
              {[
                item.children.length > 0 ? t("stashSubCount", { count: item.children.length }) : null,
                item.returnOn ? t("stashReturnsOn", { date: formatMonthDay(locale, parseKSTDate(item.returnOn)) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </span>
      </button>

      <Modal open={open} onClose={() => setOpen(false)} title={t("stashModalTitle")}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            setMessage(null);
            startTransition(async () => {
              try {
                const result = await updateStashAction(formData);
                if (!result.ok) {
                  setMessage(result.message);
                  return;
                }
                setOpen(false);
              } catch (error) {
                saveFailed(error);
              }
            });
          }}
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="id" value={item.id} />
          <input
            name="content"
            defaultValue={item.content}
            maxLength={200}
            required
            autoFocus
            data-autofocus
            aria-label={t("stashEditLabel")}
            className="h-12 w-full rounded-xl bg-surface-hover px-4 text-[15px] outline-none focus:ring-2 focus:ring-brand"
          />
          <div className="flex items-center gap-3 text-sm">
            <span className="shrink-0 text-muted">{t("categoryLabel")}</span>
            <div className="min-w-0 flex-1">
              <ChoicePicker
                label={t("stashCategoryPicker")}
                name="categoryId"
                defaultValue={item.category?.id ?? ""}
                options={[{ value: "", label: t("uncategorized"), color: NO_CATEGORY_COLOR }, ...categories.map((option) => ({ value: option.id, label: option.name, color: option.color }))]}
              />
            </div>
          </div>

          {/* 꺼내기는 자주 누르므로 다시 꺼낼 날보다 위에 둔다(할 일 창의 날짜 옮기기와 같은 자리). */}
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              <button type="button" disabled={pending} onClick={() => takeOut(today)} className={button}>
                {t("stashTakeToday")}
              </button>
              <button
                type="button"
                aria-expanded={picking}
                onClick={() => setPicking(!picking)}
                className={`${button} ${picking ? "border-brand text-brand" : ""}`}
              >
                {t("stashTakeOther")}
              </button>
            </div>
            {picking && (
              <div className="flex animate-rise flex-col gap-2 rounded-xl border border-border p-3">
                <p className="text-xs text-muted">{t("stashTakeWhich")}</p>
                <DatePicker label={t("stashTakeDate")} onChange={takeOut} compact confirm />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">{t("stashReturnOn")}</span>
            <DatePicker label={t("stashReturnOn")} name="returnOn" defaultValue={item.returnOn ?? ""} clearable emptyText={t("stashReturnNone")} compact />
            <p className="text-xs text-muted">{t("stashReturnHint")}</p>
          </div>

          {item.children.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <ul aria-label={t("subTodoTitle")} className="flex flex-col gap-1.5 text-sm">
                {item.children.map((child) => (
                  <li key={child.id} className="truncate rounded-lg bg-surface-hover px-3 py-2">
                    {child.content}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted">{t("stashSubHint")}</p>
            </div>
          )}

          {message && (
            <p role="alert" className="text-sm text-danger">
              {message}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <UndoableDeleteButton
              id={item.id}
              remove={deleteStashAction}
              restore={restoreStashAction}
              message={t("stashDeleted")}
              onDone={() => setOpen(false)}
              className="h-10 rounded-xl px-3 text-sm font-medium text-danger"
            />
            <SubmitButton pending={pending} pendingLabel={tc("saving")} className="h-10 rounded-xl bg-brand px-5 text-sm font-semibold text-brand-contrast">
              {tc("save")}
            </SubmitButton>
          </div>
        </form>
      </Modal>
    </>
  );
}
