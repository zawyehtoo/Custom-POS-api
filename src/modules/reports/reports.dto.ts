import type { Prisma } from '@prisma/client';
import {
  dashboardQuery,
  inventoryReportQuery,
  salesReportQuery,
  sessionsReportQuery,
  type DashboardDto,
  type InventoryReportDto,
  type InventoryReportRow,
  type SalesReportDto,
  type SalesReportFigures,
  type SalesReportGroup,
  type SalesReportRow,
  type SessionsReportDto,
  type SessionsReportRow,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { dashboardQuery, inventoryReportQuery, salesReportQuery, sessionsReportQuery };
export type DashboardQueryDto = z.output<typeof dashboardQuery>;
export type SalesReportQueryDto = z.output<typeof salesReportQuery>;
export type InventoryReportQueryDto = z.output<typeof inventoryReportQuery>;
export type SessionsReportQueryDto = z.output<typeof sessionsReportQuery>;
export type {
  DashboardDto,
  InventoryReportDto,
  InventoryReportRow,
  SalesReportDto,
  SalesReportFigures,
  SalesReportGroup,
  SalesReportRow,
  SessionsReportDto,
  SessionsReportRow,
};

/** Stores a report covers: every store, or these (possibly none). */
export type StoreScope = 'ALL' | string[];

export interface ReportRange {
  orgId: string;
  stores: StoreScope;
  from: string;
  to: string;
}

type Dec = Prisma.Decimal;

/** One grouped row as it comes from SQL; money columns are null when they don't apply. */
export interface SalesGroupRow {
  key: string;
  label: string;
  detail: string | null;
  transactions: number;
  quantity: Dec | null;
  gross: Dec | null;
  discounts: Dec | null;
  collected: Dec | null;
}

export interface SalesTotalsRow {
  transactions: number;
  gross: Dec | null;
  discounts: Dec | null;
  rounding: Dec | null;
  collected: Dec | null;
  quantity: Dec | null;
}

export interface LowStockRow {
  variantId: string;
  name: string;
  sku: string;
  storeId: string;
  storeName: string;
  quantity: Dec;
  threshold: Dec;
  total: bigint;
}

export interface InventorySqlRow {
  storeId: string;
  storeName: string;
  variantId: string;
  sku: string;
  name: string;
  unit: string;
  cost: Dec | null;
  quantity: Dec;
  threshold: Dec | null;
}

export interface SessionSqlRow {
  id: string;
  storeName: string;
  timezone: string;
  registerName: string;
  openedBy: string;
  openedAt: Date;
  closedAt: Date | null;
  status: 'OPEN' | 'CLOSED';
  forceClosed: boolean;
  openingCash: Dec;
  expectedCash: Dec | null;
  countedCash: Dec | null;
  difference: Dec | null;
}
