import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantRepository } from '../../common/repository';
import type {
  InventorySqlRow,
  LowStockRow,
  ReportRange,
  SalesGroupRow,
  SalesReportGroup,
  SalesTotalsRow,
  SessionSqlRow,
  StoreScope,
} from './reports.dto';

/** `AND <column> = ANY(stores)`, or nothing for every store. */
const inStores = (column: string, stores: StoreScope) =>
  stores === 'ALL' ? Prisma.empty : Prisma.sql`AND ${Prisma.raw(column)} = ANY(${stores}::uuid[])`;

/**
 * Raw SQL for the dashboard and reports. Raw queries bypass the tenant extension, so every query
 * filters organizationId explicitly.
 *
 * A sale belongs to its business day: its date in its store's timezone (PRD §5.10). The coarse
 * createdAt bounds (a day either side) let Postgres use the (organizationId, storeId, createdAt)
 * index before the exact per-timezone date check.
 */
@Injectable()
export class ReportsRepository extends TenantRepository {
  private salesIn({ orgId, stores, from, to }: ReportRange) {
    return Prisma.sql`
      SELECT sa.*, (sa."createdAt" AT TIME ZONE st.timezone)::date AS day, st.name AS "storeLabel"
      FROM "Sale" sa
      JOIN "Store" st ON st.id = sa."storeId" AND st."organizationId" = sa."organizationId"
      WHERE sa."organizationId" = ${orgId}::uuid
        AND sa."createdAt" >= ${from}::date - 1 AND sa."createdAt" < ${to}::date + 2
        AND (sa."createdAt" AT TIME ZONE st.timezone)::date BETWEEN ${from}::date AND ${to}::date
        ${inStores('sa."storeId"', stores)}`;
  }

  salesGrouped(range: ReportRange, groupBy: SalesReportGroup): Promise<SalesGroupRow[]> {
    const s = this.salesIn(range);
    switch (groupBy) {
      case 'day':
      case 'store':
      case 'cashier': {
        const [key, label, order] = {
          day: ['day::text', 'day::text', 'key'],
          store: ['"storeId"::text', 'max("storeLabel")', 'sum(subtotal - "discountTotal") DESC, label'],
          cashier: ['"cashierId"::text', 'max("cashierName")', 'sum(subtotal - "discountTotal") DESC, label'],
        }[groupBy];
        return this.db.$queryRaw<SalesGroupRow[]>`
          WITH s AS (${s})
          SELECT ${Prisma.raw(key)} AS key, ${Prisma.raw(label)} AS label, NULL AS detail, count(*)::int AS transactions,
                 NULL::numeric AS quantity, sum(subtotal) AS gross, sum("discountTotal") AS discounts, NULL::numeric AS collected
          FROM s GROUP BY 1 ORDER BY ${Prisma.raw(order)}`;
      }
      case 'product':
        return this.db.$queryRaw<SalesGroupRow[]>`
          WITH s AS (${s})
          SELECT si."variantId"::text AS key, max(si."productName" || COALESCE(' · ' || si."variantName", '')) AS label,
                 max(si.sku) AS detail, count(DISTINCT si."saleId")::int AS transactions, sum(si.quantity) AS quantity,
                 round(sum(si.quantity * si."unitPrice"), 2) AS gross, sum(si."lineDiscount" + si."cartDiscountAlloc") AS discounts,
                 NULL::numeric AS collected
          FROM s JOIN "SaleItem" si ON si."saleId" = s.id AND si."organizationId" = s."organizationId"
          GROUP BY si."variantId"
          ORDER BY sum(si.quantity * si."unitPrice" - si."lineDiscount" - si."cartDiscountAlloc") DESC, label`;
      case 'paymentMethod':
        return this.db.$queryRaw<SalesGroupRow[]>`
          WITH s AS (${s})
          SELECT p.method::text AS key, p.method::text AS label, NULL AS detail, count(DISTINCT p."saleId")::int AS transactions,
                 NULL::numeric AS quantity, NULL::numeric AS gross, NULL::numeric AS discounts, sum(p.amount) AS collected
          FROM s JOIN "Payment" p ON p."saleId" = s.id AND p."organizationId" = s."organizationId"
          GROUP BY p.method ORDER BY collected DESC`;
    }
  }

  async salesTotals(range: ReportRange): Promise<SalesTotalsRow> {
    const [row] = await this.db.$queryRaw<SalesTotalsRow[]>`
      WITH s AS (${this.salesIn(range)})
      SELECT count(*)::int AS transactions, sum(subtotal) AS gross, sum("discountTotal") AS discounts,
             sum("roundingAdjustment") AS rounding, sum(total) AS collected,
             (SELECT sum(si.quantity) FROM "SaleItem" si JOIN s ON s.id = si."saleId" AND si."organizationId" = s."organizationId") AS quantity
      FROM s`;
    return row;
  }

  /** Today's sales, each store using its own timezone's today. */
  async today(orgId: string, stores: StoreScope): Promise<{ transactions: number; net: Prisma.Decimal | null }> {
    const [row] = await this.db.$queryRaw<{ transactions: number; net: Prisma.Decimal | null }[]>`
      SELECT count(*)::int AS transactions, sum(sa.subtotal - sa."discountTotal") AS net
      FROM "Sale" sa
      JOIN "Store" st ON st.id = sa."storeId" AND st."organizationId" = sa."organizationId"
      WHERE sa."organizationId" = ${orgId}::uuid
        AND sa."createdAt" > now() - interval '2 days'
        AND (sa."createdAt" AT TIME ZONE st.timezone)::date = (now() AT TIME ZONE st.timezone)::date
        ${inStores('sa."storeId"', stores)}`;
    return row;
  }

  /** Active, tracked variants at or below their store's threshold, lowest first; `total` is the full count. */
  lowStock(orgId: string, stores: StoreScope, limit: number): Promise<LowStockRow[]> {
    return this.db.$queryRaw<LowStockRow[]>`
      SELECT v.id AS "variantId", p.name || COALESCE(' · ' || v.name, '') AS name, v.sku, st.id AS "storeId", st.name AS "storeName",
             i.quantity, i."lowStockThreshold" AS threshold, count(*) OVER () AS total
      FROM "Inventory" i
      JOIN "ProductVariant" v ON v.id = i."variantId" AND v."organizationId" = i."organizationId"
      JOIN "Product" p ON p.id = v."productId" AND p."organizationId" = v."organizationId"
      JOIN "Store" st ON st.id = i."storeId" AND st."organizationId" = i."organizationId"
      WHERE i."organizationId" = ${orgId}::uuid
        AND p."trackInventory" AND p.status = 'ACTIVE' AND v.status = 'ACTIVE' AND st.status = 'ACTIVE'
        AND i."lowStockThreshold" IS NOT NULL AND i.quantity <= i."lowStockThreshold"
        ${inStores('i."storeId"', stores)}
      ORDER BY i.quantity - i."lowStockThreshold", p.name, v.sku
      LIMIT ${limit}`;
  }

  /**
   * Every tracked variant in every store in scope, including ones that never had stock (quantity 0),
   * with the same rules as the inventory list (archived items only while they still hold stock).
   */
  // ponytail: returns every row (stores × variants) unpaginated; page it if a business outgrows ~50k rows.
  inventory(orgId: string, stores: StoreScope, lowOnly: boolean): Promise<InventorySqlRow[]> {
    return this.db.$queryRaw<InventorySqlRow[]>`
      SELECT st.id AS "storeId", st.name AS "storeName", v.id AS "variantId", v.sku, p.name || COALESCE(' · ' || v.name, '') AS name,
             p.unit, v.cost, COALESCE(i.quantity, 0) AS quantity, i."lowStockThreshold" AS threshold
      FROM "Store" st
      JOIN "ProductVariant" v ON v."organizationId" = st."organizationId"
      JOIN "Product" p ON p.id = v."productId" AND p."organizationId" = v."organizationId"
      LEFT JOIN "Inventory" i ON i."variantId" = v.id AND i."storeId" = st.id AND i."organizationId" = st."organizationId"
      WHERE st."organizationId" = ${orgId}::uuid AND st.status = 'ACTIVE' AND p."trackInventory"
        AND ((v.status = 'ACTIVE' AND p.status = 'ACTIVE') OR COALESCE(i.quantity, 0) <> 0)
        ${inStores('st.id', stores)}
        ${lowOnly ? Prisma.sql`AND i."lowStockThreshold" IS NOT NULL AND i.quantity <= i."lowStockThreshold"` : Prisma.empty}
      ORDER BY st.code, p.name, v."createdAt", v.id`;
  }

  /** Sessions opened on a business day in the range, newest first. */
  sessions({ orgId, stores, from, to }: ReportRange): Promise<SessionSqlRow[]> {
    return this.db.$queryRaw<SessionSqlRow[]>`
      SELECT rs.id, st.name AS "storeName", st.timezone, r.name AS "registerName", u.name AS "openedBy", rs."openedAt", rs."closedAt",
             rs.status::text AS status, rs."forceClosed", rs."openingCash", rs."expectedCash", rs."countedCash", rs.difference
      FROM "RegisterSession" rs
      JOIN "Store" st ON st.id = rs."storeId" AND st."organizationId" = rs."organizationId"
      JOIN "Register" r ON r.id = rs."registerId" AND r."organizationId" = rs."organizationId"
      JOIN "User" u ON u.id = rs."openedById"
      WHERE rs."organizationId" = ${orgId}::uuid
        AND rs."openedAt" >= ${from}::date - 1 AND rs."openedAt" < ${to}::date + 2
        AND (rs."openedAt" AT TIME ZONE st.timezone)::date BETWEEN ${from}::date AND ${to}::date
        ${inStores('rs."storeId"', stores)}
      ORDER BY rs."openedAt" DESC, rs.id`;
  }

  storeExists(id: string): Promise<boolean> {
    return this.db.store.count({ where: { id } }).then((n) => n > 0);
  }
}
