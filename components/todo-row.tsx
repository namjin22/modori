"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { addTodo, deleteTodo, moveTodo, repeatTodo, restoreTodo, updateTodo } from "@/app/(tabs)/actions";
import { stashTodoAction, undoStashAction } from "@/app/(tabs)/stash-actions";
import { ChoicePicker } from "@/components/choice-picker";
import { DatePicker } from "@/components/date-picker";
import { DetailHeader, DetailRow, DetailRows, memoSummary } from "@/components/detail-panel";
import { useT } from "@/components/locale-provider";
import { MemoPrivateToggle } from "@/components/memo-private-toggle";
import { Modal } from "@/components/modal";
import { ReceivedReactions } from "@/components/received-reactions";
import { SubmitButton } from "@/components/submit-button";
import { TodoCheckbox } from "@/components/todo-checkbox";
import { type HomeTodo, PENDING_PREFIX, useTodoStore } from "@/components/todo-store";
import { useToast } from "@/components/toast";
import { UndoableDeleteButton } from "@/components/undoable-delete-button";
import { useSaveFailure } from "@/components/use-save-failure";
import { addDays, formatKST, parseKSTDate } from "@/lib/date";
import { MAX_MEMO_LENGTH } from "@/lib/memo";
import { common } from "@/lib/i18n/messages/common";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";
import type { ReceivedReaction } from "@/lib/reactions";

type Todo = {
  id: string;
  content: string;
  done: boolean;
  color: string | null;
  memo: string | null;
  memoPublic?: boolean;
  // 세부 할 일이면 큰 할 일의 id(2026-11-20).
  parentId?: string | null;
  category: { id?: string; name: string; color: string } | null;
};

type CategoryOption = { id: string; name: string; color: string };

/**
 * 할 일 한 줄. 글자를 누르면 창이 떠서 글자와 메모를 고치고, 다른 날로 옮기거나 지운다.
 * 메모는 글자 밑에 몇 줄만 보여준다. 색은 카테고리를 따라가므로 여기서 고르지 않는다.
 *
 * 큰 할 일 밑에는 세부 할 일이 꼬리처럼 달린다(2026-11-20). 세부 할 일은 이 컴포넌트를 child로 다시 그린 것이고,
 * 큰 할 일의 오른쪽에 끝낸 개수(1/3)가 보인다. 큰 할 일을 끌면 세부 할 일도 같이 움직인다(한 줄 안에 들어 있다).
 */
export function TodoRow({
  todo,
  date,
  quickMove,
  received = [],
  saving = false,
  categories,
  subTodos = [],
  child = false,
}: {
  todo: Todo;
  // 이 할 일의 날짜("YYYY-MM-DD"). "다른 날에 하기"의 처음 값(다음 날)을 여기서 정한다.
  date: string;
  // 한 번에 옮기는 버튼. 오늘 할 일은 내일로(tomorrow), 오늘이 아닌 날(지난 날·앞날)의 할 일은 오늘로(today) 옮긴다(components/home-view.tsx가 정한다).
  quickMove: { kind: "today" | "tomorrow"; target: string };
  // 친구들이 이 할 일에 보낸 반응. 종류별로 묶여 온다.
  received?: ReceivedReaction[];
  // 방금 적어 서버가 아직 모르는 할 일. 저장이 끝날 때까지(잠깐) 누를 수 없다.
  saving?: boolean;
  // 옮길 수 있는 카테고리(보관하지 않은 것). 주면 창에서 카테고리를 고를 수 있다. 폰에서는 끌어 옮기기가 어려워 이 길을 둔다.
  categories?: CategoryOption[];
  // 이 큰 할 일 밑의 세부 할 일(같은 날). 화면이 큰 할 일 밑에 모아 넘긴다.
  subTodos?: HomeTodo[];
  // 세부 할 일 한 줄이면 true. 옮기기·카테고리·세부 할 일 달기가 없고 창이 짧다.
  child?: boolean;
}) {
  const t = useT(todoMessages);
  const tc = useT(common);
  const [open, setOpen] = useState(false);
  // 저장에 실패한 고친 글자. 다시 연 창에 그대로 채운다.
  const [draft, setDraft] = useState<{ content: string; memo: string } | null>(null);
  // "다른 날에 하기"로 골라 둔 날(없으면 null). 저장을 눌러야 옮겨진다.
  const [plan, setPlan] = useState<string | null>(null);
  const [planMessage, setPlanMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const saveFailed = useSaveFailure();
  const store = useTodoStore();
  const canAddSub = !child && !saving;
  const subDone = subTodos.filter((sub) => sub.done).length;
  // 창 안의 화면(2026-11-24 요청): 첫 화면, 세부 할 일, 메모. 세 화면 모두 한 폼 안에 있어 숨긴 칸의 값도 저장할 때 함께 간다.
  const [view, setView] = useState<"main" | "sub" | "memo">("main");
  // 메모 요약을 첫 화면 줄에 보이려고 메모 칸의 값을 쥐고 있는다. 창을 열 때 저장된 값(또는 실패한 글)으로 채운다.
  const [memoText, setMemoText] = useState("");
  const lastView = useRef<"main" | "sub" | "memo">("main");
  const subSection = useRef<HTMLElement>(null);
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const subRow = useRef<HTMLButtonElement>(null);
  const memoRow = useRef<HTMLButtonElement>(null);

  // 넘어간 화면에서는 그 칸으로, 돌아오면 눌렀던 줄로 포커스를 옮긴다(키보드·화면 읽기가 길을 잃지 않게).
  useEffect(() => {
    if (view === "memo") memoInput.current?.focus();
    else if (view === "sub") subSection.current?.querySelector("input")?.focus();
    else if (lastView.current === "memo") memoRow.current?.focus();
    else if (lastView.current === "sub") subRow.current?.focus();
    lastView.current = view;
  }, [view]);

  return (
    // 방금 적은 할 일은 살짝 떠오르며 들어온다(저장이 끝나 진짜 줄로 바뀔 때는 움직이지 않는다).
    <div className={`${child ? "py-1.5" : "py-2.5"} ${saving ? "pointer-events-none animate-rise opacity-60" : ""}`} aria-busy={saving || undefined}>
      {/* 메모가 있으면 줄이 길어진다. 체크는 가운데가 아니라 할 일 글자 줄에 맞춘다. */}
      <div data-tour={child ? undefined : "todo-row"} className="flex items-start gap-3">
        <div className="mt-px">
          <TodoCheckbox id={todo.id} done={todo.done} color={todo.color ?? todo.category?.color} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <button
            type="button"
            onClick={() => {
              setPlan(null);
              setPlanMessage(null);
              lastView.current = "main";
              setView("main");
              setMemoText(draft?.memo ?? todo.memo ?? "");
              setOpen(true);
            }}
            className="flex min-w-0 flex-col text-left"
          >
            <span className={`truncate transition-colors ${todo.done ? "text-muted line-through" : ""}`}>
              {todo.content}
            </span>
            {todo.memo && (
              <span className="line-clamp-3 whitespace-pre-line wrap-break-word text-[13px] text-muted">
                {todo.memo}
              </span>
            )}
          </button>
        </div>

        {/* 세부 할 일을 몇 개 끝냈는지. 큰 할 일의 체크와는 따로다(다 끝내도 큰 할 일이 저절로 끝나지 않는다). */}
        {subTodos.length > 0 && (
          <span aria-label={t("subProgress", { total: subTodos.length, done: subDone })} className="mt-0.5 shrink-0 text-xs font-semibold tabular-nums text-muted">
            <span aria-hidden>
              {subDone}/{subTodos.length}
            </span>
          </span>
        )}

        {/* 친구가 보낸 반응(줄 오른쪽 끝에 겹친 그림과 개수). 반응이 많아도 줄이 길어지지 않는다. 누르면 누가 보냈는지 보인다. */}
        <ReceivedReactions received={received} />
      </div>

      {/* 세부 할 일: 큰 할 일의 체크박스 가운데에서 내려오는 세로줄 옆에 들여 쓴다. */}
      {subTodos.length > 0 && (
        <ul aria-label={t("subTodoList", { name: todo.content })} className="mt-1 ml-2.5 flex flex-col border-l-2 border-border pl-[1.15rem]">
          {subTodos.map((sub) => (
            <li key={sub.id}>
              <TodoRow child todo={sub} date={date} quickMove={quickMove} received={sub.received} saving={sub.id.startsWith(PENDING_PREFIX)} />
            </li>
          ))}
        </ul>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={child ? t("modalTitleSub") : t("modalTitle")}>
        <form
          // 실패하면 창을 열어 둔 채 고친 글자를 남긴다. form action은 실패해도
          // 입력칸을 처음 값으로 되돌려서 onSubmit으로 보낸다.
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            const edited = { content: String(formData.get("content") ?? ""), memo: String(formData.get("memo") ?? "") };
            const target = plan;
            // 같은 날로는 옮기지 않는다. 서버도 같은 이유로 거절하지만, 먼저 옮겨 보이면 줄이 사라졌다 돌아온다.
            if (target !== null && target === date) {
              setPlanMessage(todo.done ? t("sameDayAgain") : t("sameDayMove"));
              return;
            }
            setPlanMessage(null);
            // 한 달치를 받아 둔 홈에서는 고친 글자를 먼저 보여 주고 창을 바로 닫는다(전환 밖에서 닫아야 응답을 기다리지 않는다).
            // 실패하면 고친 글자를 담은 채 창을 다시 연다.
            if (store) setOpen(false);
            startTransition(async () => {
              if (store) {
                const memo = edited.memo.trim();
                const category = categories?.find((option) => option.id === formData.get("categoryId"));
                const moved = category && category.id !== todo.category?.id;
                store({
                  type: "patch",
                  id: todo.id,
                  patch: {
                    content: edited.content.trim(),
                    memo: memo || null,
                    memoPublic: formData.get("memoPrivate") !== "on",
                    ...(moved && { category, color: null }),
                  },
                });
                if (target) previewMove(store, todo, target);
              }
              try {
                await updateTodo(formData);
                setDraft(null);
                if (target) {
                  const result = await (todo.done ? repeatTodo(todo.id, target) : moveTodo(todo.id, target));
                  if (!result.ok) {
                    // 글자·메모는 이미 저장됐다. 옮기지 못한 이유만 알린다.
                    if (store) toast({ message: result.message });
                    else setPlanMessage(result.message);
                    return;
                  }
                  toast({ message: result.message });
                }
                // 홈에서는 이미 닫았다. 그사이 다시 열어 고치는 중일 수 있어 또 닫지 않는다.
                if (!store) setOpen(false);
              } catch (error) {
                setDraft(edited);
                setOpen(true);
                saveFailed(error);
              }
            });
          }}
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="id" value={todo.id} />
          {/* 첫 화면: 이름·카테고리·날짜 옮기기, 그리고 세부 할 일·메모로 넘어가는 줄(2026-11-24 요청: 한 화면에 다 떠서 조잡하다). */}
          <div hidden={view !== "main"} className="flex flex-col gap-3">
            {/* 할 일 칸에서 Enter를 누르면 예전처럼 바로 저장된다. 비운 채 다른 화면에서 저장하면 이 화면으로 돌아와 보이게 한다. */}
            <input
              name="content"
              defaultValue={draft?.content ?? todo.content}
              maxLength={200}
              required
              autoFocus
              data-autofocus
              aria-label={t("editLabel")}
              onInvalid={() => setView("main")}
              className="h-12 w-full rounded-xl bg-surface-hover px-4 text-[15px] outline-none focus:ring-2 focus:ring-brand"
            />
            {categories && todo.category?.id && categories.some((option) => option.id === todo.category?.id) && (
              <div className="flex items-center gap-3 text-sm">
                <span className="shrink-0 text-muted">{t("categoryLabel")}</span>
                <div className="min-w-0 flex-1">
                  <ChoicePicker
                    label={t("categoryPicker")}
                    name="categoryId"
                    defaultValue={todo.category.id}
                    options={categories.map((option) => ({ value: option.id, label: option.name, color: option.color }))}
                  />
                </div>
              </div>
            )}
            {/* 날짜 옮기기는 자주 누르므로 세부 할 일·메모보다 위에 둔다(사용자 요청). 세부 할 일은 큰 할 일과 같은 날이라 따로 옮기지 않는다. */}
            {!child && (
              <MoveToDay
                id={todo.id}
                date={date}
                quickMove={quickMove}
                done={todo.done}
                todo={todo}
                plan={plan}
                onPlan={setPlan}
                planMessage={planMessage}
                onMoved={() => setOpen(false)}
              />
            )}
            <DetailRows>
              {canAddSub && (
                <DetailRow
                  buttonRef={subRow}
                  label={t("subTodoTitle")}
                  summary={subTodos.length > 0 ? t("subCount", { count: subTodos.length }) : t("detailNone")}
                  onOpen={() => setView("sub")}
                />
              )}
              <DetailRow buttonRef={memoRow} label={t("memoTitle")} summary={memoSummary(memoText, t("detailNone"))} onOpen={() => setView("memo")} />
            </DetailRows>
          </div>

          {/* 세부 할 일 화면: 지금 달린 세부 할 일과 적는 칸. 적으면 바로 저장된다(입력칸에서 Enter, 창은 열어 둔다). */}
          {canAddSub && (
            <section ref={subSection} hidden={view !== "sub"} aria-label={t("subTodoTitle")} className="flex flex-col gap-3">
              <DetailHeader title={t("subTodoTitle")} backLabel={t("backToTodo")} onBack={() => setView("main")} />
              {subTodos.length > 0 ? (
                <ul className="flex flex-col gap-1.5 text-sm">
                  {subTodos.map((sub) => (
                    <li key={sub.id} className={`truncate rounded-lg bg-surface-hover px-3 py-2 ${sub.done ? "text-muted line-through" : ""}`}>
                      {sub.content}
                      {sub.done && <span className="sr-only"> ({t("subDoneMark")})</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t("subEmpty")}</p>
              )}
              <SubTodoAdder parent={todo} date={date} />
              {subTodos.length > 0 && <p className="text-xs text-muted">{t("subMoveHint")}</p>}
            </section>
          )}

          {/* 메모 화면: 메모와 친구에게 숨길지. 메모 칸의 Enter는 줄바꿈이다. */}
          <section hidden={view !== "memo"} aria-label={t("memoTitle")} className="flex flex-col gap-2">
            <DetailHeader title={t("memoTitle")} backLabel={t("backToTodo")} onBack={() => setView("main")} />
            <textarea
              ref={memoInput}
              name="memo"
              value={memoText}
              onChange={(event) => setMemoText(event.target.value)}
              maxLength={MAX_MEMO_LENGTH}
              rows={6}
              placeholder={t("memoPlaceholder")}
              aria-label={t("memoLabel")}
              className="w-full resize-none rounded-xl bg-surface-hover px-4 py-3 text-sm outline-none placeholder:text-muted focus:ring-2 focus:ring-brand"
            />
            {/* 메모를 친구에게 숨길지(기본은 보인다, 2026-10-18). 할 일 자체는 카테고리 공개 여부를 따른다. 표시 칸은 이 스위치가 있는 화면이라는 표시다. */}
            <input type="hidden" name="memoPublicField" value="1" />
            <MemoPrivateToggle defaultChecked={!(todo.memoPublic ?? true)} />
          </section>

          {/* 지우기는 첫 화면에만 둔다(세부 할 일·메모 화면에서 누르면 큰 할 일이 지워지는 줄 모를 수 있다). 저장은 어느 화면에서나 된다. */}
          <div className="flex items-center justify-between gap-2">
            {view === "main" ? (
              <UndoableDeleteButton
                id={todo.id}
                remove={(id) => {
                  // 홈에서는 누르는 즉시 목록에서 뺀다(서버 응답 전).
                  store?.({ type: "remove", id });
                  return deleteTodo(id);
                }}
                restore={restoreTodo}
                message={t("deleted")}
                onDone={() => setOpen(false)}
                className="h-10 rounded-xl px-3 text-sm font-medium text-danger"
              />
            ) : (
              <span />
            )}
            <SubmitButton
              // 홈에서는 저장이 뒤에서 돌아 창이 이미 닫혀 있다. 이어서 다시 열어 고칠 때 버튼을 막지 않는다.
              pending={!store && pending}
              pendingLabel={tc("saving")}
              className="h-10 rounded-xl bg-brand px-5 text-sm font-semibold text-brand-contrast"
            >
              {tc("save")}
            </SubmitButton>
          </div>
        </form>

      </Modal>
    </div>
  );
}

/**
 * 큰 할 일 밑에 세부 할 일을 적는 입력칸. 큰 할 일의 날짜·카테고리는 서버가 따라 붙이므로(app/(tabs)/actions.ts addTodo) parentId만 보낸다.
 * 보내는 순간 칸을 비우고 목록에 흐리게 먼저 보인다(빠른 입력과 같다). 거절되거나 실패하면 글자를 되돌리고 이유를 알린다.
 * 할 일 창 안에만 있다. 세부 할 일 밑에 따로 붙던 "+ 세부 할 일" 단추는 운영자 요청(2026-11-20)으로 없앴다.
 */
function SubTodoAdder({ parent, date }: { parent: Todo; date: string }) {
  const t = useT(todoMessages);
  const inputRef = useRef<HTMLInputElement>(null);
  const [, startTransition] = useTransition();
  const saveFailed = useSaveFailure();
  const toast = useToast();
  const store = useTodoStore();

  function submit() {
    const input = inputRef.current;
    const text = input?.value.trim() ?? "";
    if (!input || !text) return;
    input.value = "";
    // 실패하면 적었던 글자를 되돌린다. 그사이 다음 것을 적고 있었으면 덮지 않는다.
    const restore = () => {
      if (input.value === "") input.value = text;
    };
    const formData = new FormData();
    formData.set("content", text);
    formData.set("parentId", parent.id);
    startTransition(async () => {
      if (store) {
        store({
          type: "add",
          todo: {
            id: `${PENDING_PREFIX}${crypto.randomUUID()}`,
            date,
            content: text,
            done: false,
            color: null,
            memo: null,
            doneAt: null,
            parentId: parent.id,
            category: parent.category?.id ? { id: parent.category.id, name: parent.category.name, color: parent.category.color } : null,
            received: [],
          },
        });
      }
      try {
        const result = await addTodo(formData);
        if (!result.ok) {
          restore();
          toast({ message: result.message });
        }
      } catch (error) {
        restore();
        saveFailed(error);
      }
    });
  }

  return (
    <div className="flex items-center gap-2 py-1">
      <input
        ref={inputRef}
        maxLength={200}
        placeholder={t("subTodoPlaceholder")}
        aria-label={t("subTodoInputLabel", { name: parent.content })}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          // 할 일 창 안의 입력칸이라 Enter가 창의 저장을 누르지 않게 막는다.
          event.preventDefault();
          submit();
        }}
        className="h-9 min-w-0 flex-1 rounded-lg bg-surface-hover px-3 text-sm outline-none placeholder:text-muted focus:ring-2 focus:ring-brand"
      />
      <button type="button" onClick={submit} className="h-9 shrink-0 rounded-lg px-3 text-sm font-semibold text-brand hover:bg-surface-hover">
        {t("subTodoSubmit")}
      </button>
    </div>
  );
}

type TodoStore = NonNullable<ReturnType<typeof useTodoStore>>;

/**
 * 옮기는(또 하는) 결과를 서버 응답 전에 화면에 먼저 그린다. 끝낸 일은 그 날에 베껴 더하고, 안 끝낸 일은 날짜만 바꾼다.
 * 서버 액션을 부르는 전환 안에서, await 전에 불러야 한다.
 */
function previewMove(store: TodoStore, todo: Todo, target: string) {
  if (todo.done) {
    store({
      type: "add",
      todo: {
        id: `${PENDING_PREFIX}${crypto.randomUUID()}`,
        date: target,
        content: todo.content,
        done: false,
        color: todo.color,
        memo: todo.memo,
        doneAt: null,
        category: todo.category?.id ? { id: todo.category.id, name: todo.category.name, color: todo.category.color } : null,
        received: [],
      },
    });
  } else {
    store({ type: "patch", id: todo.id, patch: { date: target } });
  }
}

/**
 * 할 일을 다음 날이나 고른 날로 옮긴다. 할 일 폼 안에 들어가므로(폼 안에 폼을 둘 수 없다) 버튼으로 보낸다.
 * "오늘/내일 하기"는 누르는 즉시 옮기고, "다른 날에 하기"는 달력 창에서 날을 고르면 그 날을 쥐고 있다가
 * 창의 저장을 눌렀을 때 함께 옮긴다(옮기기 버튼을 따로 누르지 않으면 안 옮겨져서 헷갈린다는 요청, 2026-11-01).
 *
 * 안 끝낸 할 일은 다른 날로 "옮기고", 이미 끝낸 할 일은 끝낸 기록을 그 날에 두고 다른 날에 "또 하기"(베끼기)를 더한다.
 * 끝낸 일을 옮겨 버리면 그날 한 일의 기록이 사라진다.
 */
function MoveToDay({
  id,
  date,
  quickMove,
  done,
  todo,
  plan,
  onPlan,
  planMessage,
  onMoved,
}: {
  id: string;
  date: string;
  quickMove: { kind: "today" | "tomorrow"; target: string };
  done: boolean;
  todo: Todo;
  // 골라 둔 날(없으면 null). 저장할 때 옮겨진다.
  plan: string | null;
  onPlan: (day: string | null) => void;
  // 저장할 때 옮기지 못한 이유.
  planMessage: string | null;
  onMoved: () => void;
}) {
  const t = useT(todoMessages);
  const tc = useT(common);
  const nextDay = formatKST(addDays(parseKSTDate(date), 1));
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const saveFailed = useSaveFailure();
  const store = useTodoStore();

  function move(target: string) {
    setMessage(null);
    startTransition(async () => {
      // 홈에서는 누르는 즉시 그 날로 옮겨(또 하기는 그 날에 더해) 보여 준다. 거절 이유는 알림으로 띄운다.
      if (store) previewMove(store, todo, target);
      try {
        const result = await (done ? repeatTodo(id, target) : moveTodo(id, target));
        if (!result.ok) {
          if (store) toast({ message: result.message });
          else setMessage(result.message);
          return;
        }
        onMoved();
        toast({ message: result.message });
      } catch (error) {
        saveFailed(error);
      }
    });
  }

  // 누르는 즉시 목록에서 빼고(서버 응답 전) 알림에 되돌리기를 띄운다. 되돌리면 원래 날·순서로 돌아온다.
  function stash() {
    setMessage(null);
    startTransition(async () => {
      store?.({ type: "remove", id });
      try {
        const result = await stashTodoAction(id);
        if (!result.ok) {
          if (store) toast({ message: result.message });
          else setMessage(result.message);
          return;
        }
        onMoved();
        const undo = result.undo;
        toast({ message: result.message, action: { label: tc("undo"), run: () => undoStashAction(undo) } });
      } catch (error) {
        saveFailed(error);
      }
    });
  }

  const button = "h-10 flex-1 rounded-xl border border-border text-sm font-medium disabled:opacity-50";
  const quickLabel =
    quickMove.kind === "today" ? t(done ? "moveTodayAgain" : "moveToday") : t(done ? "moveTomorrowAgain" : "moveTomorrow");
  const picking = plan !== null;
  const shownMessage = planMessage ?? message;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <button type="button" disabled={pending} onClick={() => move(quickMove.target)} className={button}>
          {quickLabel}
        </button>
        <button
          type="button"
          aria-expanded={picking}
          onClick={() => onPlan(picking ? null : nextDay)}
          className={`${button} ${picking ? "border-brand text-brand" : ""}`}
        >
          {done ? t("moveOtherAgain") : t("moveOther")}
        </button>
      </div>

      {/* 날짜를 아직 못 정했으면 보관함에 넣는다(2026-12-14 요청). 끝낸 일은 그 날의 기록이라 넣지 않는다. */}
      {!done && (
        <button type="button" disabled={pending} onClick={stash} className="h-10 rounded-xl border border-dashed border-border text-sm font-medium text-muted hover:text-foreground disabled:opacity-50">
          {t("stashIt")}
        </button>
      )}

      {picking && (
        <div className="flex animate-rise flex-col gap-2 rounded-xl border border-border p-3">
          <p className="text-xs text-muted">{done ? t("whichDayAgain") : t("whichDayMove")}</p>
          <DatePicker label={done ? t("againDate") : t("moveDate")} value={plan} onChange={onPlan} compact confirm />
          <p className="text-xs text-muted">{done ? t("againOnSave") : t("moveOnSave")}</p>
        </div>
      )}

      {shownMessage && (
        <p role="alert" className="text-sm text-danger">
          {shownMessage}
        </p>
      )}
    </div>
  );
}
