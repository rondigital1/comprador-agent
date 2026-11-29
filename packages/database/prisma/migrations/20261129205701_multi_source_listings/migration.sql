-- Multi-source product listings: source ids for price refresh, seller trust,
-- price verification and expiry, other-seller offers, and the price-refresh job.

-- CreateEnum
CREATE TYPE "ListingTrust" AS ENUM ('TRUSTED', 'STANDARD', 'UNVERIFIED');

-- CreateEnum
CREATE TYPE "PriceVerification" AS ENUM ('SOURCE_API', 'MERCHANT_PAGE', 'INDICATIVE', 'MODEL_READ');

-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'SHOPPING_PRICE_REFRESH';

-- AlterTable
ALTER TABLE "ShopperProfile" ADD COLUMN     "postalCode" TEXT;

-- AlterTable
ALTER TABLE "ShoppingDeal" ADD COLUMN     "condition" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "otherOffers" JSONB,
ADD COLUMN     "priceCheckedAt" TIMESTAMP(3),
ADD COLUMN     "priceExpiresAt" TIMESTAMP(3),
ADD COLUMN     "priceVerification" "PriceVerification" NOT NULL DEFAULT 'MODEL_READ',
ADD COLUMN     "ratingCount" INTEGER,
ADD COLUMN     "ratingValue" DOUBLE PRECISION,
ADD COLUMN     "sellerDomain" TEXT,
ADD COLUMN     "sellerKind" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'web_search',
ADD COLUMN     "sourceListingId" TEXT,
ADD COLUMN     "trust" "ListingTrust" NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "trustReasons" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ShoppingIntent" ADD COLUMN     "lastPriceRefreshAt" TIMESTAMP(3),
ADD COLUMN     "sourceReport" JSONB;

-- CreateIndex
CREATE INDEX "ShoppingDeal_active_priceExpiresAt_idx" ON "ShoppingDeal"("active", "priceExpiresAt");
