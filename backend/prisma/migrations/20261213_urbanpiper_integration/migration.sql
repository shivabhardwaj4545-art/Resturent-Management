-- UrbanPiper POS-Partner Integration Migration
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "upOrderId" TEXT,
  ADD COLUMN IF NOT EXISTS "merchantRefId" TEXT,
  ADD COLUMN IF NOT EXISTS "nextStates" JSONB,
  ADD COLUMN IF NOT EXISTS "isTestOrder" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "modifiedFrom" TEXT,
  ADD COLUMN IF NOT EXISTS "modifiedTo" TEXT,
  ADD COLUMN IF NOT EXISTS "platformDeliveryType" TEXT,
  ADD COLUMN IF NOT EXISTS "riderName" TEXT,
  ADD COLUMN IF NOT EXISTS "riderPhone" TEXT,
  ADD COLUMN IF NOT EXISTS "riderStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "hasUnmappedItems" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "subtotalPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "gstAmountPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "totalPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "payableAmountPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "chargesPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "discountPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "cashToCollectPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "aggregatorTaxes" JSONB,
  ADD COLUMN IF NOT EXISTS "aggregatorCharges" JSONB,
  ADD COLUMN IF NOT EXISTS "aggregatorExtras" JSONB;

CREATE INDEX IF NOT EXISTS "orders_upOrderId_idx" ON "orders"("upOrderId");
CREATE INDEX IF NOT EXISTS "orders_restaurantId_channel_externalOrderId_idx" ON "orders"("restaurantId", "channel", "externalOrderId");

CREATE TABLE IF NOT EXISTS "urbanpiper_accounts" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT,
  "bizId" TEXT NOT NULL,
  "apiUsername" TEXT NOT NULL,
  "apiKeyEncrypted" TEXT NOT NULL,
  "webhookTokenHash" TEXT NOT NULL,
  "webhookTokenEncrypted" TEXT NOT NULL,
  "env" TEXT NOT NULL DEFAULT 'SANDBOX',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "webhookRegisteredAt" TIMESTAMP(3),
  "lastReconciledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "urbanpiper_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "urbanpiper_accounts_bizId_key" ON "urbanpiper_accounts"("bizId");
CREATE INDEX IF NOT EXISTS "urbanpiper_accounts_restaurantId_idx" ON "urbanpiper_accounts"("restaurantId");
CREATE INDEX IF NOT EXISTS "urbanpiper_accounts_bizId_idx" ON "urbanpiper_accounts"("bizId");

CREATE TABLE IF NOT EXISTS "urbanpiper_stores" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT NOT NULL,
  "outletId" TEXT,
  "accountId" TEXT,
  "bizId" TEXT NOT NULL,
  "refId" VARCHAR(128) NOT NULL,
  "upStoreId" TEXT,
  "name" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "geoLatitude" DOUBLE PRECISION,
  "geoLongitude" DOUBLE PRECISION,
  "contactPhone" TEXT NOT NULL,
  "notificationPhones" JSONB NOT NULL DEFAULT '[]',
  "notificationEmails" JSONB NOT NULL DEFAULT '[]',
  "minPickupTime" INTEGER NOT NULL DEFAULT 900,
  "minDeliveryTime" INTEGER NOT NULL DEFAULT 1800,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "orderingEnabled" BOOLEAN NOT NULL DEFAULT true,
  "timings" JSONB,
  "platformData" JSONB NOT NULL DEFAULT '[]',
  "liveStatusPerPlatform" JSONB NOT NULL DEFAULT '{}',
  "syncStatus" TEXT NOT NULL DEFAULT 'DRAFT',
  "lastSyncRef" TEXT,
  "lastSyncError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "urbanpiper_stores_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "urbanpiper_stores_refId_key" ON "urbanpiper_stores"("refId");
CREATE INDEX IF NOT EXISTS "urbanpiper_stores_restaurantId_idx" ON "urbanpiper_stores"("restaurantId");
CREATE INDEX IF NOT EXISTS "urbanpiper_stores_bizId_idx" ON "urbanpiper_stores"("bizId");

CREATE TABLE IF NOT EXISTS "urbanpiper_events" (
  "id" TEXT NOT NULL,
  "restaurantId" TEXT,
  "bizId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "headers" JSONB,
  "status" TEXT NOT NULL DEFAULT 'RECEIVED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "urbanpiper_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "urbanpiper_events_dedupeKey_key" ON "urbanpiper_events"("dedupeKey");
CREATE INDEX IF NOT EXISTS "urbanpiper_events_bizId_eventType_createdAt_idx" ON "urbanpiper_events"("bizId", "eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "urbanpiper_events_restaurantId_status_createdAt_idx" ON "urbanpiper_events"("restaurantId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "urbanpiper_jobs" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "restaurantId" TEXT,
  "bizId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "urbanpiper_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "urbanpiper_jobs_eventId_key" ON "urbanpiper_jobs"("eventId");
CREATE INDEX IF NOT EXISTS "urbanpiper_jobs_status_runAfter_idx" ON "urbanpiper_jobs"("status", "runAfter");
CREATE INDEX IF NOT EXISTS "urbanpiper_jobs_bizId_status_idx" ON "urbanpiper_jobs"("bizId", "status");
