"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/components/locale-provider";
import { todos as todoMessages } from "@/lib/i18n/messages/todos";

/**
 * 카테고리·루틴으로 가는 메뉴(2026-10-19 요청). 버튼 하나를 누르면 항목이 튀어나온다. 예전에는 알약 버튼이 따로 늘어서 있었다.
 * 일정과 목표 항목은 뺐다(2026-11-19 요청): 홈의 일정·목표 영역에서 바로 "+ 추가"로 만들 수 있어서 메뉴에 둘 이유가 없다.
 * 우선순위는 홈 위쪽 줄에 있다가 이 메뉴로 왔다(2026-12-14 요청, 그 자리는 보관함). 버튼 글자 색으로 보이던 "켜져 있음"은 항목의 "켜짐" 표시로 옮겼다.
 */
export function ManageMenu({ priorityMode = false }: { priorityMode?: boolean }) {
  const t = useT(todoMessages);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // 바깥을 누르거나 Esc를 누르면 닫는다.
  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // role="menu"를 쓰는 만큼 방향키로 항목을 옮긴다(ARIA 메뉴 규칙). 여는 단추에서 아래 화살표를 누르면 첫 항목으로 간다.
  function moveFocus(event: React.KeyboardEvent<HTMLElement>) {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next].focus();
  }

  const item =
    "flex h-12 w-full animate-menu-item items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium hover:bg-surface-hover focus-visible:bg-surface-hover";

  return (
    <div ref={box} data-tour="manage" className="relative">
      <button
        type="button"
        aria-label={t("manageMenu")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          } else if (event.key === "ArrowDown" && open) moveFocus(event);
        }}
        className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-sm transition-colors ${
          open ? "bg-foreground text-background" : "bg-surface text-muted hover:text-foreground"
        }`}
      >
        <MenuIcon open={open} />
        {t("manage")}
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("manageMenu")}
          onKeyDown={moveFocus}
          // 버튼 아래에서 버튼 쪽(오른쪽 위)을 축으로 커지며 나온다. 0.14초는 너무 빨라 무엇이 열렸는지 몰랐다(2026-10-21 요청).
          // 상자가 0.26초에 걸쳐 자리 잡고, 항목은 그 뒤를 따라 하나씩(60ms 간격) 떠오른다.
          className="absolute right-0 top-10 z-30 flex w-48 origin-top-right animate-menu flex-col gap-0.5 rounded-2xl border border-border bg-surface p-1.5 shadow-xl"
        >
          <Link prefetch={false} href="/categories" role="menuitem" className={item} style={{ animationDelay: "60ms" }} onClick={() => setOpen(false)}>
            <Glyph>🏷️</Glyph>
            {t("categories")}
          </Link>
          <Link
            prefetch={false}
            href="/routines"
            role="menuitem"
            className={item}
            style={{ animationDelay: "120ms" }}
            onClick={() => setOpen(false)}
          >
            <Glyph>🔁</Glyph>
            {t("routines")}
          </Link>
          <Link prefetch={false} href="/priority" role="menuitem" className={item} style={{ animationDelay: "180ms" }} onClick={() => setOpen(false)}>
            <Glyph>🥇</Glyph>
            {t("priority")}
            {priorityMode && <span className="ml-auto rounded-full bg-brand-subtle px-2 py-0.5 text-xs font-semibold text-brand">{t("priorityOn")}</span>}
          </Link>
        </div>
      )}
    </div>
  );
}

function Glyph({ children }: { children: string }) {
  return (
    <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-hover text-base">
      {children}
    </span>
  );
}

/** 세 줄(햄버거). 열리면 X로 바뀐다. */
function MenuIcon({ open }: { open: boolean }) {
  const line = "absolute left-0 h-0.5 w-3.5 rounded-full bg-current transition-transform duration-200";
  return (
    <span aria-hidden className="relative block h-3 w-3.5">
      <span className={`${line} top-0 ${open ? "translate-y-[5px] rotate-45" : ""}`} />
      <span className={`${line} top-[5px] ${open ? "scale-x-0" : ""}`} />
      <span className={`${line} top-[10px] ${open ? "-translate-y-[5px] -rotate-45" : ""}`} />
    </span>
  );
}
