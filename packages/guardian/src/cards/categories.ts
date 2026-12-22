import { z } from "zod";

/**
 * Spend categories as card issuers think about them. These are deliberately
 * separate from `StoreCategory` in @casero/core: issuers reward by merchant
 * category code (MCC), and their buckets ("drugstores", "streaming",
 * "warehouse clubs") do not line up with how a shopper describes a store.
 */
export const SPEND_CATEGORIES = [
  "DINING",
  "GROCERY",
  "GAS",
  "EV_CHARGING",
  "TRAVEL",
  "AIRLINE",
  "HOTEL",
  "CAR_RENTAL",
  "TRANSIT",
  "RIDESHARE",
  "STREAMING",
  "ENTERTAINMENT",
  "DRUGSTORE",
  "ONLINE_RETAIL",
  "WAREHOUSE_CLUB",
  "DEPARTMENT_STORE",
  "HOME_IMPROVEMENT",
  "ELECTRONICS",
  "PHONE_AND_INTERNET",
  "FITNESS",
  "OTHER",
] as const;

export const SpendCategorySchema = z.enum(SPEND_CATEGORIES);
export type SpendCategory = z.infer<typeof SpendCategorySchema>;

export const CARD_NETWORKS = [
  "visa",
  "mastercard",
  "amex",
  "discover",
] as const;

export const CardNetworkSchema = z.enum(CARD_NETWORKS);
export type CardNetwork = z.infer<typeof CardNetworkSchema>;

export const PURCHASE_CHANNELS = ["online", "in_store"] as const;
export const PurchaseChannelSchema = z.enum(PURCHASE_CHANNELS);
export type PurchaseChannel = z.infer<typeof PurchaseChannelSchema>;
