-- 카테고리를 지울 때 FK(ON DELETE SET NULL)와 그 카테고리의 할 일 찾기가 전체 표를 훑지 않게 한다. 데이터는 건드리지 않는다.
CREATE INDEX "Todo_categoryId_idx" ON "Todo"("categoryId");
