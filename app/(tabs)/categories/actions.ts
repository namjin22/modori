"use server";

import { revalidatePath } from "next/cache";

import { isHexColor } from "@/lib/colors";
import { isId, readIdList } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { categories as categoryMessages } from "@/lib/i18n/messages/categories";
import { getT } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";

const MAX_NAME_LENGTH = 20;
// 되돌리기 스냅숏의 id 목록 상한. 한 카테고리에 몇 년치를 적어도 이만큼은 안 된다.
const MAX_SNAPSHOT_IDS = 20_000;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function readText(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}

function readColor(formData: FormData): string | null {
  const color = readText(formData, "color");
  return HEX_COLOR.test(color) ? color.toLowerCase() : null;
}

export async function createCategory(formData: FormData) {
  const user = await requireUser();
  const name = readText(formData, "name").slice(0, MAX_NAME_LENGTH);
  const color = readColor(formData);
  // "#rrggbb" 꼴의 색이면 받는다(2026-10-19부터 100색·직접 찍기·색상 코드). 밝은 색은 칩 글씨가 어두운 색으로 바뀐다(lib/colors.ts).
  if (!name || !color || !isHexColor(color)) return;

  // 이 폼은 결과를 받지 않는다. 30개는 화면으로 닿을 일이 없어 기록만 남긴다.
  const count = await prisma.category.count({ where: { userId: user.id, archivedAt: null } });
  if (count >= LIMITS.categories) {
    console.warn("[category] 상한에 닿아 만들지 않았다.", user.id, count);
    return;
  }

  const last = await prisma.category.findFirst({
    where: { userId: user.id },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await prisma.category.create({
    data: {
      userId: user.id,
      name,
      color,
      // 만들 때 공개 여부를 정한다. 만든 뒤 창을 열어 끄기 전까지 친구에게 보이는 틈이 없게.
      isPublic: formData.get("isPrivate") !== "on",
      order: (last?.order ?? -1) + 1,
    },
  });

  revalidatePath("/categories");
  revalidatePath("/");
}

export type CategoryUpdate = { ok: true } | { ok: false; message: string };

/**
 * 고치는 창이 고를 때마다 부른다. 저장하지 못했으면 이유를 돌려준다.
 * 그러지 않으면 이름을 비운 채 색을 바꿨을 때 화면은 "저장했어요"라고 하는데
 * 실제로는 아무것도 바뀌지 않는다.
 */
export async function updateCategory(formData: FormData): Promise<CategoryUpdate> {
  const user = await requireUser();
  const t = await getT(categoryMessages);
  const id = readText(formData, "id");
  const name = readText(formData, "name").slice(0, MAX_NAME_LENGTH);
  const color = readColor(formData);
  if (!name) return { ok: false, message: t("nameRequired") };
  if (!color) return { ok: false, message: t("colorRequired") };

  const current = await prisma.category.findFirst({
    where: { id, userId: user.id },
    select: { color: true },
  });
  if (!current) return { ok: false, message: t("notFound") };

  if (!isHexColor(color)) {
    return { ok: false, message: t("colorRequired") };
  }

  await prisma.category.updateMany({
    where: { id, userId: user.id },
    data: { name, color, isPublic: formData.get("isPrivate") !== "on" },
  });

  revalidatePath("/categories");
  revalidatePath("/");
  return { ok: true };
}

export type DeletedCategory = {
  id: string;
  name: string;
  color: string;
  isPublic: boolean;
  order: number;
  todoIds: string[];
  routineIds: string[];
  // 지울 때 멈춘 루틴. 되돌릴 때 이것만 다시 켠다. 원래 멈춰 있던 루틴은 그대로 둔다.
  pausedRoutineIds: string[];
};

/**
 * 카테고리만 지운다. 그 안의 할 일은 "카테고리 없음"으로 남는다. 지난 기록과
 * 받은 반응, 통계가 카테고리 하나 지웠다고 사라지면 안 된다.
 * 그 카테고리의 루틴은 멈춘다. 카테고리 없이 계속 돌면 적을 수 없는 칸에 쌓인다.
 * 되돌리기에 쓸 수 있게 무엇이 이어져 있었는지 돌려준다.
 */
export async function deleteCategory(id: string): Promise<DeletedCategory | null> {
  const user = await requireUser();
  if (!isId(id)) return null;

  const category = await prisma.category.findFirst({
    where: { id, userId: user.id },
    include: {
      todos: { select: { id: true } },
      routines: { select: { id: true, pausedAt: true } },
    },
  });
  if (!category) return null;

  const toPause = category.routines.filter((routine) => !routine.pausedAt);
  await prisma.$transaction([
    prisma.routine.updateMany({
      where: { id: { in: toPause.map((routine) => routine.id) }, userId: user.id },
      data: { pausedAt: new Date() },
    }),
    // 할 일과 루틴의 연결은 onDelete: SetNull이 끊는다.
    prisma.category.delete({ where: { id: category.id } }),
  ]);

  revalidatePath("/categories");
  revalidatePath("/routines");
  revalidatePath("/");

  return {
    id: category.id,
    name: category.name,
    color: category.color,
    isPublic: category.isPublic,
    order: category.order,
    todoIds: category.todos.map((todo) => todo.id),
    routineIds: category.routines.map((routine) => routine.id),
    pausedRoutineIds: toPause.map((routine) => routine.id),
  };
}

/** 방금 지운 카테고리를 되살리고, 남겨 둔 할 일과 루틴을 다시 잇는다. */
export async function undoDeleteCategory(snapshot: DeletedCategory): Promise<string | void> {
  const user = await requireUser();

  // 브라우저에서 돌아온 값이라 그대로 믿지 않는다.
  if (!isId(snapshot.id) || typeof snapshot.name !== "string") return;
  const name = snapshot.name.trim().slice(0, MAX_NAME_LENGTH);
  if (!name || typeof snapshot.color !== "string" || !HEX_COLOR.test(snapshot.color)) return;
  const todoIds = readIdList(snapshot.todoIds, MAX_SNAPSHOT_IDS);
  const routineIds = readIdList(snapshot.routineIds, MAX_SNAPSHOT_IDS);
  const pausedRoutineIds = readIdList(snapshot.pausedRoutineIds, MAX_SNAPSHOT_IDS);
  if (!todoIds || !routineIds || !pausedRoutineIds) return;

  const exists = await prisma.category.findUnique({
    where: { id: snapshot.id },
    select: { id: true },
  });
  if (exists) return;

  // 되돌리기도 새로 만드는 것과 같은 상한을 지킨다. 없으면 이 함수로 카테고리를 끝없이 만든다.
  const count = await prisma.category.count({ where: { userId: user.id, archivedAt: null } });
  if (count >= LIMITS.categories) {
    return (await getT(categoryMessages))("tooMany", { max: LIMITS.categories });
  }

  await prisma.$transaction([
    prisma.category.create({
      data: {
        id: snapshot.id,
        userId: user.id,
        name,
        color: snapshot.color.toLowerCase(),
        isPublic: snapshot.isPublic !== false,
        order: Math.trunc(snapshot.order) || 0,
      },
    }),
    // 그 사이 다른 카테고리로 옮긴 것은 건드리지 않는다.
    prisma.todo.updateMany({
      where: { id: { in: todoIds }, userId: user.id, categoryId: null },
      data: { categoryId: snapshot.id },
    }),
    prisma.routine.updateMany({
      where: { id: { in: routineIds }, userId: user.id, categoryId: null },
      data: { categoryId: snapshot.id },
    }),
    prisma.routine.updateMany({
      where: { id: { in: pausedRoutineIds }, userId: user.id },
      data: { pausedAt: null },
    }),
  ]);

  revalidatePath("/categories");
  revalidatePath("/routines");
  revalidatePath("/");
}

// 삭제가 생기기 전에 보관한 카테고리를 되살린다. 새로 보관하는 길은 없다.
export async function restoreCategory(formData: FormData) {
  const user = await requireUser();

  await prisma.category.updateMany({
    where: { id: readText(formData, "id"), userId: user.id },
    data: { archivedAt: null },
  });

  revalidatePath("/categories");
  revalidatePath("/");
}

/**
 * 카테고리 화면에서 끌어 바꾼 순서를 그대로 저장한다. 피드의 카테고리 묶음도 이 순서를 따른다.
 * 내 카테고리가 빠짐없이, 겹치지 않게 와야 한다. 남의 id나 모자란 목록은 통째로 무시한다.
 */
export async function reorderCategories(ids: string[]) {
  const user = await requireUser();
  const orderedIds = readIdList(ids, LIMITS.categories);
  if (!orderedIds || new Set(orderedIds).size !== orderedIds.length) return;

  const owned = await prisma.category.findMany({
    where: { userId: user.id, archivedAt: null },
    select: { id: true },
  });
  const ownedIds = new Set(owned.map((category) => category.id));
  if (owned.length !== orderedIds.length || !orderedIds.every((id) => ownedIds.has(id))) return;

  await prisma.$transaction(
    orderedIds.map((id, index) =>
      prisma.category.updateMany({ where: { id, userId: user.id }, data: { order: index } }),
    ),
  );

  revalidatePath("/categories");
  revalidatePath("/");
}
