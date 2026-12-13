-- AlterTable
ALTER TABLE "RefreshToken" ADD COLUMN     "graceUsedAt" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "InventoryRequest" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "resultIds" UUID[],
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryRequest_organizationId_idempotencyKey_key" ON "InventoryRequest"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryReceiptItem_receiptId_idx" ON "InventoryReceiptItem"("receiptId");

-- CreateIndex
CREATE INDEX "RegisterSession_organizationId_openedAt_idx" ON "RegisterSession"("organizationId", "openedAt");

-- CreateIndex
CREATE INDEX "Sale_organizationId_createdAt_id_idx" ON "Sale"("organizationId", "createdAt" DESC, "id" DESC);
