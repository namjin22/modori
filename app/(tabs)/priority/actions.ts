"use server";

import { revalidatePath } from "next/cache";

import { readIdList } from "@/lib/ids";
import { LIMITS } from "@/lib/limits";
import { writePriorityOrder } from "@/lib/priority-order";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";

/**
 * 우선순위 화면의 "순서"를 통째로 저장한다(누르기·빼기·끌기 모두 같은 길, lib/priority-order.ts).
 * 오늘의 할 일이 아닌 것이 섞이면 저장하지 않고 던진다.
 * 자정을 넘겨 화면의 "오늘"이 어제가 된 경우가 대부분이라, 화면이 오래됐다는 안내(새로고침)가 뜨는 것이 맞다.
 */
export async function savePriorityOrder(ids: string[]) {
  const user = await requireUser();
  const orderedIds = readIdList(ids, LIMITS.todosPerDay);
  if (!orderedIds) throw new Error("우선순위 목록이 잘못됐다.");

  const result = await writePriorityOrder(user.id, user.timezone, orderedIds);
  if (!result.ok) throw new Error(`우선순위를 저장하지 못했다(${result.reason}).`);

  revalidatePath("/priority");
  revalidatePath("/");
}

/** "우선순위로 보기" 스위치. 켜 두면 다음 날에도 켜져 있다. */
export async function setPriorityMode(on: boolean) {
  const user = await requireUser();
  await prisma.user.update({ where: { id: user.id }, data: { priorityMode: on === true } });
  revalidatePath("/priority");
  revalidatePath("/");
}
