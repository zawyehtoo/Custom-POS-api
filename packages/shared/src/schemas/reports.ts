import { z } from 'zod';
import type { PaymentMethod } from '../enums';
import { id } from './common';

// Dashboard and reports: PRD §5.2, §5.10; Technical Plan Part 2 §7.3.
// Dates are calendar days (YYYY-MM-DD), inclusive. A sale's day is its date in its store's timezone
// (the business day), so a multi-store business in different timezones still groups correctly.

export const MAX_REPORT_DAYS = 366;
export const SALES_REPORT_GROUPS = ['day', 'store', 'cashier', 'product', 'paymentMethod'] as const;
export type SalesReportGroup = (typeof SALES_REPORT_GROUPS)[number];
export const REPORT_FORMATS = ['json', 'csv'] as const;

const day = z.iso.date('Enter a date');
const format = z.enum(REPORT_FORMATS).default('json');

/** Day count of an inclusive range, e.g. 2026-12-01..2026-12-01 → 1. */
export const daysInRange = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

const range = { storeId: id.optional(), from: day, to: day };

function checkRange(r: { from: string; to: string }, ctx: z.RefinementCtx) {
  if (r.from > r.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'Must be on or after the start date' });
  else if (daysInRange(r.from, r.to) > MAX_REPORT_DAYS) ctx.addIssue({ code: 'custom', path: ['from'], message: `Choose at most ${MAX_REPORT_DAYS} days` });
}

export const dashboardQuery = z.object(range).superRefine(checkRange);
export const salesReportQuery = z.object({ ...range, groupBy: z.enum(SALES_REPORT_GROUPS).default('day'), format }).superRefine(checkRange);
export const sessionsReportQuery = z.object({ ...range, format }).superRefine(checkRange);
export const inventoryReportQuery = z.object({
  storeId: id.optional(),
  lowOnly: z.stringbool().default(false),
  format,
});

// ─── DTOs ───────────────────────────────────────────────

export interface DashboardDto {
  /** Today in each store's timezone. */
  today: { netSales: string; transactions: number };
  /** One point per day from `from` to `to`, zeros included. */
  series: { date: string; netSales: string; transactions: number }[];
  byStore: { storeId: string; storeName: string; netSales: string; transactions: number }[];
  /** Amounts collected, which include cash rounding. */
  byPaymentMethod: { method: PaymentMethod; amount: string; count: number }[];
  lowStock: {
    count: number;
    top: { variantId: string; name: string; sku: string; storeId: string; storeName: string; quantity: string; threshold: string }[];
  };
}

/**
 * Gross sales = Σ quantity × unit price; discounts = line + cart discounts; net = gross − discounts
 * (PRD §5.10). Cash rounding is not part of net sales. `collected` is only set when grouping by
 * payment method: the amounts taken per method, which include cash rounding.
 */
export interface SalesReportFigures {
  transactions: number;
  quantity: string | null;
  grossSales: string | null;
  discounts: string | null;
  netSales: string | null;
  collected: string | null;
}
export interface SalesReportRow extends SalesReportFigures {
  key: string;
  label: string;
  /** SKU, for product rows. */
  detail: string | null;
}
export interface SalesReportDto {
  groupBy: SalesReportGroup;
  rows: SalesReportRow[];
  /** Across every matching sale (not the sum of the rows' transactions when grouping by product or method). */
  totals: SalesReportFigures & { roundingAdjustment: string };
}

export interface InventoryReportRow {
  storeId: string;
  storeName: string;
  variantId: string;
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  threshold: string | null;
  low: boolean;
  /** Only with product.view_cost. */
  unitCost?: string;
  value?: string;
}
export interface InventoryReportDto {
  rows: InventoryReportRow[];
  totals: { lines: number; lowCount: number; quantity: string; value?: string };
}

export interface SessionsReportRow {
  id: string;
  storeName: string;
  /** For showing openedAt / closedAt in the store's local time. */
  timezone: string;
  registerName: string;
  openedBy: string;
  openedAt: string;
  closedAt: string | null;
  status: 'OPEN' | 'CLOSED';
  forceClosed: boolean;
  openingCash: string;
  expectedCash: string | null;
  countedCash: string | null;
  difference: string | null;
}
export interface SessionsReportDto {
  rows: SessionsReportRow[];
  /** Closed sessions only. */
  totals: { sessions: number; expectedCash: string; countedCash: string; difference: string };
}
