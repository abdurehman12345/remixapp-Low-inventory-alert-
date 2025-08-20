-- CreateTable
CREATE TABLE "Alert" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantTitle" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "Alert_shop_inventoryItemId_key" ON "Alert"("shop", "inventoryItemId");
