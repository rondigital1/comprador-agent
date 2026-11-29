-- Preference profile: stated shopper facts, learned traits, and the signal log
-- they are projected from. Deal options gain attributes, fit, and feedback.

-- CreateEnum
CREATE TYPE "CategoryGroup" AS ENUM ('HOME', 'PERSONAL');

-- CreateEnum
CREATE TYPE "PreferenceRule" AS ENUM ('PREFER', 'MUST', 'IGNORE');

-- CreateEnum
CREATE TYPE "PreferenceSource" AS ENUM ('STATED', 'INFERRED');

-- CreateEnum
CREATE TYPE "PreferenceSignalType" AS ENUM ('MORE_LIKE_THIS', 'NOT_FOR_ME', 'PURCHASED', 'PAIRWISE');

-- CreateEnum
CREATE TYPE "ShoppingDealFeedback" AS ENUM ('MORE_LIKE_THIS', 'NOT_FOR_ME', 'PURCHASED');

-- AlterTable
ALTER TABLE "ShoppingDeal" ADD COLUMN     "attributes" JSONB,
ADD COLUMN     "feedback" "ShoppingDealFeedback",
ADD COLUMN     "feedbackAt" TIMESTAMP(3),
ADD COLUMN     "preferenceFit" INTEGER,
ADD COLUMN     "preferenceReasons" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ShoppingIntent" ADD COLUMN     "preferenceSnapshot" JSONB;

-- CreateTable
CREATE TABLE "ShopperProfile" (
    "userId" TEXT NOT NULL,
    "sizes" JSONB NOT NULL DEFAULT '{}',
    "memberships" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "preferBrands" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "avoidBrands" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "country" TEXT NOT NULL DEFAULT 'US',
    "region" TEXT,
    "requiresFreeReturns" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopperProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "PreferenceTrait" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "group" "CategoryGroup" NOT NULL,
    "attribute" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "evidenceCount" INTEGER NOT NULL DEFAULT 0,
    "rule" "PreferenceRule" NOT NULL DEFAULT 'PREFER',
    "source" "PreferenceSource" NOT NULL DEFAULT 'INFERRED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PreferenceTrait_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PreferenceSignal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "PreferenceSignalType" NOT NULL,
    "group" "CategoryGroup" NOT NULL,
    "shoppingDealId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PreferenceSignal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PreferenceTrait_userId_group_idx" ON "PreferenceTrait"("userId", "group");

-- CreateIndex
CREATE UNIQUE INDEX "PreferenceTrait_userId_group_attribute_value_key" ON "PreferenceTrait"("userId", "group", "attribute", "value");

-- CreateIndex
CREATE INDEX "PreferenceSignal_userId_group_createdAt_idx" ON "PreferenceSignal"("userId", "group", "createdAt");

-- CreateIndex
CREATE INDEX "PreferenceSignal_shoppingDealId_idx" ON "PreferenceSignal"("shoppingDealId");

-- AddForeignKey
ALTER TABLE "ShopperProfile" ADD CONSTRAINT "ShopperProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreferenceTrait" ADD CONSTRAINT "PreferenceTrait_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreferenceSignal" ADD CONSTRAINT "PreferenceSignal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreferenceSignal" ADD CONSTRAINT "PreferenceSignal_shoppingDealId_fkey" FOREIGN KEY ("shoppingDealId") REFERENCES "ShoppingDeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;
