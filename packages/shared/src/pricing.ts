// Checkout calculation (PRD §8). The one place money is computed: the API's result is authoritative
// and the POS runs the same code for display (BR-025). Amounts are exact: decimal strings are
// converted to whole cents (bigint), so there is no floating point anywhere.

export type DiscountType = 'PERCENT' | 'FIXED';
export interface DiscountInput {
  type: DiscountType;
  /** Percent 0–100, or an amount. Decimal string with up to 2 places. */
  value: string;
}

export interface PricingLineInput {
  unitPrice: string;
  /** Whole units in the MVP. */
  quantity: string;
  discount?: DiscountInput | null;
}

export interface PricingInput {
  lines: PricingLineInput[];
  cartDiscount?: DiscountInput | null;
  /** Currency decimal places that discounts round to: 0 = whole kyat (default). */
  precision?: number;
  /** Cash rounding increment in currency units (0, 50, 100). Applied only when allCash. */
  cashRounding?: number;
  allCash?: boolean;
}

export interface PricedLine {
  gross: string;
  lineDiscount: string;
  afterLine: string;
  cartDiscountAlloc: string;
  lineTotal: string;
}

export interface PricedCart {
  lines: PricedLine[];
  subtotal: string;
  lineDiscountTotal: string;
  cartDiscount: string;
  /** Line discounts + cart discount. */
  discountTotal: string;
  roundingAdjustment: string;
  total: string;
}

/** Bad input, with the path of the field that caused it (e.g. ["lines", 2, "discount", "value"]). */
export class PricingError extends Error {
  constructor(
    message: string,
    readonly path: (string | number)[],
  ) {
    super(message);
  }
}

const MONEY = /^\d{1,16}(\.\d{1,2})?$/;

/** "1200.5" → 120050n (cents). */
export function toCents(value: string, path: (string | number)[] = []): bigint {
  if (!MONEY.test(value)) throw new PricingError('Enter an amount, e.g. 25000', path);
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

/** 120050n → "1200.5", 120000n → "1200", -5000n → "-50". */
export function fromCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  const frac = (abs % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${sign}${abs / 100n}${frac ? `.${frac}` : ''}`;
}

/** n / d rounded half-up, for n ≥ 0 and d > 0. */
const divHalfUp = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);

function discountOf(d: DiscountInput, base: bigint, unit: bigint, path: (string | number)[]): bigint {
  const value = toCents(d.value, [...path, 'value']);
  if (d.type === 'PERCENT') {
    if (value > 10000n) throw new PricingError('A percentage can’t be more than 100', [...path, 'value']);
    // base × (value / 100) / 100 percent, rounded to the currency unit.
    return divHalfUp(base * value, 10000n * unit) * unit;
  }
  if (value > base) throw new PricingError('The discount is more than the amount', [...path, 'value']);
  return value;
}

export function priceCart(input: PricingInput): PricedCart {
  const unit = 10n ** BigInt(2 - (input.precision ?? 0)); // cents per rounding unit

  const lines = input.lines.map((line, i) => {
    if (!/^[1-9]\d{0,8}$/.test(line.quantity)) {
      throw new PricingError('Enter a whole number above 0', ['lines', i, 'quantity']);
    }
    const gross = toCents(line.unitPrice, ['lines', i, 'unitPrice']) * BigInt(line.quantity);
    const lineDiscount = line.discount ? discountOf(line.discount, gross, unit, ['lines', i, 'discount']) : 0n;
    return { gross, lineDiscount, afterLine: gross - lineDiscount, alloc: 0n };
  });

  const sumAfter = lines.reduce((s, l) => s + l.afterLine, 0n);
  const cartDiscount = input.cartDiscount ? discountOf(input.cartDiscount, sumAfter, unit, ['cartDiscount']) : 0n;

  if (cartDiscount > 0n) {
    for (const l of lines) {
      const share = divHalfUp(cartDiscount * l.afterLine, sumAfter * unit) * unit;
      l.alloc = share < l.afterLine ? share : l.afterLine; // rounding up can't take a line below zero
    }
    // The rounding residual goes to the line with the largest afterLine (PRD §8.2). If that line
    // can't absorb all of it without going below zero, the rest goes to the next largest, and so on.
    let residual = cartDiscount - lines.reduce((s, l) => s + l.alloc, 0n);
    const largestFirst = lines.map((l, i) => ({ l, i })).sort((a, b) => (b.l.afterLine > a.l.afterLine ? 1 : b.l.afterLine < a.l.afterLine ? -1 : a.i - b.i));
    for (const { l } of largestFirst) {
      if (residual === 0n) break;
      const room = residual > 0n ? l.afterLine - l.alloc : -l.alloc; // ≥ 0, or ≤ 0 when taking back
      const step = residual > 0n ? (residual < room ? residual : room) : residual > room ? residual : room;
      l.alloc += step;
      residual -= step;
    }
  }

  const net = lines.reduce((s, l) => s + l.afterLine - l.alloc, 0n);
  const increment = BigInt(input.cashRounding ?? 0) * 100n;
  // Nearest increment, half-up (PRD §8.3), but a positive total never rounds down to 0: a 20 Ks
  // all-cash sale becomes 50 Ks, since a sale needs a positive payment.
  const nearest = input.allCash && increment > 0n ? divHalfUp(net, increment) * increment : net;
  const rounded = nearest === 0n && net > 0n ? increment : nearest;
  const lineDiscountTotal = lines.reduce((s, l) => s + l.lineDiscount, 0n);

  return {
    lines: lines.map((l) => ({
      gross: fromCents(l.gross),
      lineDiscount: fromCents(l.lineDiscount),
      afterLine: fromCents(l.afterLine),
      cartDiscountAlloc: fromCents(l.alloc),
      lineTotal: fromCents(l.afterLine - l.alloc),
    })),
    subtotal: fromCents(lines.reduce((s, l) => s + l.gross, 0n)),
    lineDiscountTotal: fromCents(lineDiscountTotal),
    cartDiscount: fromCents(cartDiscount),
    discountTotal: fromCents(lineDiscountTotal + cartDiscount),
    roundingAdjustment: fromCents(rounded - net),
    total: fromCents(rounded),
  };
}
