-- 우선순위(2026-12-07): 할 일의 순위와 "우선순위로 보기" 스위치. 칸만 더한다.
ALTER TABLE "Todo" ADD COLUMN "priority" INTEGER;

ALTER TABLE "User" ADD COLUMN "priorityMode" BOOLEAN NOT NULL DEFAULT false;
