import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { daysInRange, PAYMENT_METHOD_LABELS, type PaymentMethod, type PermissionKey } from '@zawyehtoo/shared';
import { assertCan, auth, holdsAnywhere, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { toCsv, type CsvColumn, type CsvFile } from './csv';
import type {
  DashboardDto,
  DashboardQueryDto,
  InventoryReportDto,
  InventoryReportQueryDto,
  InventoryReportRow,
  ReportRange,
  SalesGroupRow,
  SalesReportDto,
  SalesReportQueryDto,
  SalesReportRow,
  SessionsReportDto,
  SessionsReportQueryDto,
  SessionsReportRow,
  StoreScope,
} from './reports.dto';
import { ReportsRepository } from './reports.repository';

const D = (v: Prisma.Decimal | string | number | null | undefined) => new Prisma.Decimal(v ?? 0);
const money = (v: Prisma.Decimal | null | undefined) => D(v).toString();
const orNull = (v: Prisma.Decimal | null) => (v === null ? null : v.toString());

const GROUP_TITLES = { day: 'day', store: 'store', cashier: 'cashier', product: 'product', paymentMethod: 'payment-method' } as const;

/** Dashboard and reports (PRD §5.2, §5.10). Metrics follow the PRD definitions; see SalesReportFigures. */
@Injectable()
export class ReportsService {
  constructor(private readonly reports: ReportsRepository) {}

  async dashboard(q: DashboardQueryDto): Promise<DashboardDto> {
    const stores = await this.scope(q.storeId, ['dashboard.view']);
    const range: ReportRange = { orgId: auth().orgId, stores, from: q.from, to: q.to };
    const [today, days, byStore, byMethod, low] = await Promise.all([
      this.reports.today(range.orgId, stores),
      this.reports.salesGrouped(range, 'day'),
      this.reports.salesGrouped(range, 'store'),
      this.reports.salesGrouped(range, 'paymentMethod'),
      this.reports.lowStock(range.orgId, stores, 10),
    ]);
    const byDay = new Map(days.map((d) => [d.key, d]));
    const series = Array.from({ length: daysInRange(q.from, q.to) }, (_, i) => {
      const date = new Date(Date.parse(q.from) + i * 86_400_000).toISOString().slice(0, 10);
      const d = byDay.get(date);
      return { date, netSales: d ? net(d) : '0', transactions: d?.transactions ?? 0 };
    });
    return {
      today: { netSales: money(today.net), transactions: today.transactions },
      series,
      byStore: byStore.map((r) => ({ storeId: r.key, storeName: r.label, netSales: net(r), transactions: r.transactions })),
      byPaymentMethod: byMethod.map((r) => ({ method: r.key as PaymentMethod, amount: money(r.collected), count: r.transactions })),
      lowStock: {
        count: Number(low[0]?.total ?? 0),
        top: low.map((r) => ({
          variantId: r.variantId,
          name: r.name,
          sku: r.sku,
          storeId: r.storeId,
          storeName: r.storeName,
          quantity: r.quantity.toString(),
          threshold: r.threshold.toString(),
        })),
      },
    };
  }

  async sales(q: SalesReportQueryDto): Promise<SalesReportDto> {
    const range: ReportRange = { orgId: auth().orgId, stores: await this.scope(q.storeId, this.perms(q.format)), from: q.from, to: q.to };
    const [groups, t] = await Promise.all([this.reports.salesGrouped(range, q.groupBy), this.reports.salesTotals(range)]);
    const byMethod = q.groupBy === 'paymentMethod';
    return {
      groupBy: q.groupBy,
      rows: groups.map((g) => ({
        key: g.key,
        label: byMethod ? PAYMENT_METHOD_LABELS[g.key as PaymentMethod] : g.label,
        detail: g.detail,
        transactions: g.transactions,
        quantity: orNull(g.quantity),
        grossSales: orNull(g.gross),
        discounts: orNull(g.discounts),
        netSales: g.gross === null ? null : net(g),
        collected: orNull(g.collected),
      })),
      totals: {
        transactions: t.transactions,
        quantity: q.groupBy === 'product' ? money(t.quantity) : null,
        grossSales: money(t.gross),
        discounts: money(t.discounts),
        netSales: D(t.gross).sub(D(t.discounts)).toString(),
        collected: money(t.collected),
        roundingAdjustment: money(t.rounding),
      },
    };
  }

  async salesCsv(q: SalesReportQueryDto): Promise<CsvFile> {
    const report = await this.sales(q);
    const first: CsvColumn<SalesReportRow>[] =
      q.groupBy === 'product'
        ? [
            { header: 'Product', value: (r) => r.label, text: true },
            { header: 'SKU', value: (r) => r.detail, text: true },
          ]
        : [{ header: { day: 'Date', store: 'Store', cashier: 'Cashier', paymentMethod: 'Payment method', product: '' }[q.groupBy], value: (r) => r.label, text: true }];
    const figures: CsvColumn<SalesReportRow>[] =
      q.groupBy === 'paymentMethod'
        ? [
            { header: 'Sales', value: (r) => r.transactions },
            { header: 'Collected', value: (r) => r.collected },
          ]
        : [
            { header: 'Sales', value: (r) => r.transactions },
            ...(q.groupBy === 'product' ? [{ header: 'Quantity', value: (r: SalesReportRow) => r.quantity }] : []),
            { header: 'Gross sales', value: (r) => r.grossSales },
            { header: 'Discounts', value: (r) => r.discounts },
            { header: 'Net sales', value: (r) => r.netSales },
          ];
    const totals: SalesReportRow = { key: '', label: 'Total', detail: null, ...report.totals };
    return {
      filename: `sales-by-${GROUP_TITLES[q.groupBy]}-${q.from}-to-${q.to}.csv`,
      body: toCsv([...first, ...figures], [...report.rows, totals]),
    };
  }

  async inventory(q: InventoryReportQueryDto): Promise<InventoryReportDto> {
    const stores = await this.scope(q.storeId, this.perms(q.format));
    const cost = holdsAnywhere('product.view_cost');
    const rows = await this.reports.inventory(auth().orgId, stores, q.lowOnly);
    let quantity = D(0);
    let value = D(0);
    let lowCount = 0;
    const out = rows.map((r): InventoryReportRow => {
      const low = r.threshold !== null && r.quantity.lte(r.threshold);
      if (low) lowCount++;
      quantity = quantity.add(r.quantity);
      const row: InventoryReportRow = {
        storeId: r.storeId,
        storeName: r.storeName,
        variantId: r.variantId,
        sku: r.sku,
        name: r.name,
        unit: r.unit,
        quantity: r.quantity.toString(),
        threshold: orNull(r.threshold),
        low,
      };
      if (cost) {
        const v = r.cost ? r.quantity.mul(r.cost).toDecimalPlaces(2) : D(0);
        value = value.add(v);
        Object.assign(row, { unitCost: r.cost?.toString() ?? '0', value: v.toString() });
      }
      return row;
    });
    return { rows: out, totals: { lines: out.length, lowCount, quantity: quantity.toString(), ...(cost && { value: value.toString() }) } };
  }

  async inventoryCsv(q: InventoryReportQueryDto): Promise<CsvFile> {
    const report = await this.inventory(q);
    const cost = report.totals.value !== undefined;
    const columns: CsvColumn<InventoryReportRow>[] = [
      { header: 'Store', value: (r) => r.storeName, text: true },
      { header: 'SKU', value: (r) => r.sku, text: true },
      { header: 'Item', value: (r) => r.name, text: true },
      { header: 'Unit', value: (r) => r.unit, text: true },
      { header: 'On hand', value: (r) => r.quantity },
      { header: 'Low-stock threshold', value: (r) => r.threshold },
      { header: 'Low', value: (r) => (r.sku ? (r.low ? 'Yes' : 'No') : '') },
      ...(cost
        ? [
            { header: 'Unit cost', value: (r: InventoryReportRow) => r.unitCost },
            { header: 'Value at cost', value: (r: InventoryReportRow) => r.value },
          ]
        : []),
    ];
    const totals = { storeName: 'Total', sku: '', name: '', unit: '', quantity: report.totals.quantity, threshold: null, low: false, value: report.totals.value } as InventoryReportRow;
    return { filename: `inventory-${new Date().toISOString().slice(0, 10)}.csv`, body: toCsv(columns, [...report.rows, totals]) };
  }

  async sessions(q: SessionsReportQueryDto): Promise<SessionsReportDto> {
    const rows = await this.reports.sessions({ orgId: auth().orgId, stores: await this.scope(q.storeId, this.perms(q.format)), from: q.from, to: q.to });
    const closed = rows.filter((r) => r.status === 'CLOSED');
    const sum = (f: (r: (typeof rows)[number]) => Prisma.Decimal | null) => closed.reduce((a, r) => a.add(D(f(r))), D(0)).toString();
    return {
      rows: rows.map(
        (r): SessionsReportRow => ({
          id: r.id,
          storeName: r.storeName,
          timezone: r.timezone,
          registerName: r.registerName,
          openedBy: r.openedBy,
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt?.toISOString() ?? null,
          status: r.status,
          forceClosed: r.forceClosed,
          openingCash: r.openingCash.toString(),
          expectedCash: orNull(r.expectedCash),
          countedCash: orNull(r.countedCash),
          difference: orNull(r.difference),
        }),
      ),
      totals: { sessions: closed.length, expectedCash: sum((r) => r.expectedCash), countedCash: sum((r) => r.countedCash), difference: sum((r) => r.difference) },
    };
  }

  async sessionsCsv(q: SessionsReportQueryDto): Promise<CsvFile> {
    const report = await this.sessions(q);
    const local = (iso: string | null, tz: string) => (iso ? localDateTime(new Date(iso), tz) : '');
    const columns: CsvColumn<SessionsReportRow>[] = [
      { header: 'Store', value: (r) => r.storeName, text: true },
      { header: 'Register', value: (r) => r.registerName, text: true },
      { header: 'Opened by', value: (r) => r.openedBy, text: true },
      { header: 'Opened', value: (r) => local(r.openedAt, r.timezone) },
      { header: 'Closed', value: (r) => local(r.closedAt, r.timezone) },
      { header: 'Status', value: (r) => (r.id ? (r.forceClosed ? 'Force closed' : r.status === 'OPEN' ? 'Open' : 'Closed') : '') },
      { header: 'Opening cash', value: (r) => r.openingCash },
      { header: 'Expected cash', value: (r) => r.expectedCash },
      { header: 'Counted cash', value: (r) => r.countedCash },
      { header: 'Difference', value: (r) => r.difference },
    ];
    const t = report.totals;
    const totals = { id: '', storeName: 'Total (closed sessions)', registerName: '', openedBy: '', openedAt: '', closedAt: null, timezone: 'UTC', openingCash: '', expectedCash: t.expectedCash, countedCash: t.countedCash, difference: t.difference } as unknown as SessionsReportRow;
    return { filename: `register-sessions-${q.from}-to-${q.to}.csv`, body: toCsv(columns, [...report.rows, totals]) };
  }

  /** CSV needs report.export as well as report.view, in every store it covers. */
  private perms(format: 'json' | 'csv'): PermissionKey[] {
    return format === 'csv' ? ['report.view', 'report.export'] : ['report.view'];
  }

  /**
   * The stores a request covers: the one asked for (404 before 403), or every store where the user
   * holds all the permissions. FORBIDDEN when that leaves none for a permission they don't hold at all.
   */
  private async scope(storeId: string | undefined, perms: PermissionKey[]): Promise<StoreScope> {
    if (storeId) {
      if (!(await this.reports.storeExists(storeId))) throw notFound('Store');
      for (const p of perms) assertCan(p, storeId);
      return [storeId];
    }
    for (const p of perms) if (!holdsAnywhere(p)) throw new AppError('FORBIDDEN', 'You do not have permission to do this');
    const lists = perms.map(storeScope).filter((s): s is string[] => s !== 'ALL');
    return lists.length ? lists.reduce((a, b) => a.filter((id) => b.includes(id))) : 'ALL';
  }
}

const net = (r: SalesGroupRow) => D(r.gross).sub(D(r.discounts)).toString();

/** "2026-12-07 20:54" in the store's timezone, a format Excel reads as a date and time. */
function localDateTime(d: Date, timeZone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
