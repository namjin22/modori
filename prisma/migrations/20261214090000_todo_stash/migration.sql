-- 할 일 보관함(2026-12-14): 새 표만 더한다. 기존 데이터는 건드리지 않는다.
-- CreateTable
CREATE TABLE "StashedTodo" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "categoryId" TEXT,
    "content" TEXT NOT NULL,
    "color" TEXT,
    "memo" TEXT,
    "memoPublic" BOOLEAN NOT NULL DEFAULT true,
    "parentId" TEXT,
    "returnOn" DATE,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StashedTodo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StashedTodo_userId_order_idx" ON "StashedTodo"("userId", "order");

-- CreateIndex
CREATE INDEX "StashedTodo_parentId_idx" ON "StashedTodo"("parentId");

-- CreateIndex
CREATE INDEX "StashedTodo_categoryId_idx" ON "StashedTodo"("categoryId");

-- CreateIndex
CREATE INDEX "StashedTodo_returnOn_idx" ON "StashedTodo"("returnOn");

-- AddForeignKey
ALTER TABLE "StashedTodo" ADD CONSTRAINT "StashedTodo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StashedTodo" ADD CONSTRAINT "StashedTodo_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StashedTodo" ADD CONSTRAINT "StashedTodo_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "StashedTodo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

