// PRD §8 pricing module. Imported from source so `npm run test:pricing` can enforce 100% branch coverage.
import { fromCents, priceCart, PricingError, toCents, type PricingInput } from '../packages/shared/src/pricing';

const line = (unitPrice: string, quantity = '1', discount?: { type: 'PERCENT' | 'FIXED'; value: string }) => ({ unitPrice, quantity, discount });
const totals = (input: PricingInput) => {
  const r = priceCart(input);
  return { subtotal: r.subtotal, discount: r.discountTotal, rounding: r.roundingAdjustment, total: r.total };
};
const errorPath = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PricingError);
    return (e as PricingError).path.join('.');
  }
  throw new Error('expected a PricingError');
};

describe('money conversion', () => {
  it.each([
    ['0', 0n],
    ['25000', 2500000n],
    ['1200.5', 120050n],
    ['0.05', 5n],
  ])('%s ↔ %s cents', (s, cents) => {
    expect(toCents(s)).toBe(cents);
    expect(fromCents(cents)).toBe(s);
  });

  it('formats negative amounts', () => {
    expect(fromCents(-2000n)).toBe('-20');
    expect(fromCents(-150n)).toBe('-1.5');
  });

  it.each(['', '-1', '1.234', 'abc', '1e5'])('rejects %j', (s) => {
    expect(() => toCents(s)).toThrow(PricingError);
  });
});

describe('per line (§8.1)', () => {
  it.each<[string, PricingInput, ReturnType<typeof totals>]>([
    ['one line', { lines: [line('1200', '3')] }, { subtotal: '3600', discount: '0', rounding: '0', total: '3600' }],
    ['10% off', { lines: [line('4500', '2', { type: 'PERCENT', value: '10' })] }, { subtotal: '9000', discount: '900', rounding: '0', total: '8100' }],
    ['% rounds half-up to whole kyat', { lines: [line('333', '1', { type: 'PERCENT', value: '15' })] }, { subtotal: '333', discount: '50', rounding: '0', total: '283' }],
    ['% just below half rounds down', { lines: [line('329', '1', { type: 'PERCENT', value: '15' })] }, { subtotal: '329', discount: '49', rounding: '0', total: '280' }],
    ['fractional percent', { lines: [line('1000', '1', { type: 'PERCENT', value: '12.5' })] }, { subtotal: '1000', discount: '125', rounding: '0', total: '875' }],
    ['fixed amount', { lines: [line('1500', '2', { type: 'FIXED', value: '500' })] }, { subtotal: '3000', discount: '500', rounding: '0', total: '2500' }],
    ['fixed = whole line', { lines: [line('1500', '1', { type: 'FIXED', value: '1500' })] }, { subtotal: '1500', discount: '1500', rounding: '0', total: '0' }],
    ['100%', { lines: [line('999', '3', { type: 'PERCENT', value: '100' })] }, { subtotal: '2997', discount: '2997', rounding: '0', total: '0' }],
    ['0%', { lines: [line('999', '1', { type: 'PERCENT', value: '0' })] }, { subtotal: '999', discount: '0', rounding: '0', total: '999' }],
    ['free item', { lines: [line('0', '4')] }, { subtotal: '0', discount: '0', rounding: '0', total: '0' }],
    ['precision 2 rounds to cents', { lines: [line('10.99', '1', { type: 'PERCENT', value: '15' })], precision: 2 }, { subtotal: '10.99', discount: '1.65', rounding: '0', total: '9.34' }],
  ])('%s', (_name, input, expected) => {
    expect(totals(input)).toEqual(expected);
  });

  it('rejects bad lines with the field path', () => {
    expect(errorPath(() => priceCart({ lines: [line('1000', '1', { type: 'FIXED', value: '1001' })] }))).toBe('lines.0.discount.value');
    expect(errorPath(() => priceCart({ lines: [line('1', '1'), line('1000', '1', { type: 'PERCENT', value: '100.01' })] }))).toBe('lines.1.discount.value');
    expect(errorPath(() => priceCart({ lines: [line('abc')] }))).toBe('lines.0.unitPrice');
    for (const q of ['0', '00', '1.5', '-1', '']) expect(errorPath(() => priceCart({ lines: [line('1', q)] }))).toBe('lines.0.quantity');
  });
});

describe('cart discount allocation (§8.2)', () => {
  const alloc = (input: PricingInput) => priceCart(input).lines.map((l) => l.cartDiscountAlloc);

  it('spreads a cart discount in proportion to each line', () => {
    const r = priceCart({ lines: [line('6000'), line('4000')], cartDiscount: { type: 'PERCENT', value: '10' } });
    expect(r.lines.map((l) => [l.cartDiscountAlloc, l.lineTotal])).toEqual([
      ['600', '5400'],
      ['400', '3600'],
    ]);
    expect(r).toMatchObject({ cartDiscount: '1000', discountTotal: '1000', total: '9000' });
  });

  it('allocates on amounts after line discounts', () => {
    const r = priceCart({ lines: [line('1000', '1', { type: 'FIXED', value: '500' }), line('500')], cartDiscount: { type: 'FIXED', value: '100' } });
    expect(r.lines.map((l) => l.cartDiscountAlloc)).toEqual(['50', '50']);
    expect(r).toMatchObject({ subtotal: '1500', discountTotal: '600', total: '900' });
  });

  it('adds a positive residual to the largest line (first on ties)', () => {
    expect(alloc({ lines: [line('100'), line('100'), line('100')], cartDiscount: { type: 'FIXED', value: '100' } })).toEqual(['34', '33', '33']);
    expect(alloc({ lines: [line('100'), line('200'), line('100')], cartDiscount: { type: 'FIXED', value: '1' } })).toEqual(['0', '1', '0']);
  });

  it('takes a negative residual back from the largest lines', () => {
    expect(alloc({ lines: [line('1'), line('1'), line('1')], cartDiscount: { type: 'FIXED', value: '2' } })).toEqual(['0', '1', '1']);
    expect(alloc({ lines: [line('1'), line('1'), line('1'), line('1')], cartDiscount: { type: 'FIXED', value: '2' } })).toEqual(['0', '0', '1', '1']);
  });

  it('never takes a line below zero, passing the rest to the next largest', () => {
    // 0.60 + 0.40 Ks, 100% off: the 0.60 line's rounded share (1 Ks) is capped at 0.60.
    const r = priceCart({ lines: [line('0.6'), line('0.4')], cartDiscount: { type: 'PERCENT', value: '100' } });
    expect(r.lines.map((l) => [l.cartDiscountAlloc, l.lineTotal])).toEqual([
      ['0.6', '0'],
      ['0.4', '0'],
    ]);
  });

  it('handles an empty-value cart', () => {
    expect(totals({ lines: [line('0')], cartDiscount: { type: 'PERCENT', value: '50' } })).toEqual({ subtotal: '0', discount: '0', rounding: '0', total: '0' });
    expect(totals({ lines: [line('0')], cartDiscount: { type: 'FIXED', value: '0' } })).toEqual({ subtotal: '0', discount: '0', rounding: '0', total: '0' });
  });

  it('rejects a fixed cart discount above the cart', () => {
    expect(errorPath(() => priceCart({ lines: [line('100')], cartDiscount: { type: 'FIXED', value: '101' } }))).toBe('cartDiscount.value');
  });
});

describe('cash rounding (§8.3)', () => {
  it.each([
    ['11630', 50, '11650', '20'],
    ['11620', 50, '11600', '-20'],
    ['11625', 50, '11650', '25'],
    ['11650', 100, '11700', '50'],
    ['11649', 100, '11600', '-49'],
    ['11600', 100, '11600', '0'],
    ['20', 50, '50', '30'], // a positive total never rounds to 0
    ['49', 100, '100', '51'],
  ])('%s to the nearest %i → %s', (price, increment, total, rounding) => {
    expect(totals({ lines: [line(price)], cashRounding: increment, allCash: true })).toMatchObject({ total, rounding });
  });

  it('applies only when every payment is cash, and only when turned on', () => {
    expect(totals({ lines: [line('11630')], cashRounding: 50, allCash: false }).total).toBe('11630');
    expect(totals({ lines: [line('11630')], cashRounding: 0, allCash: true }).total).toBe('11630');
  });
});

describe('random carts (Technical Plan §11.2)', () => {
  it('10,000 carts: allocations sum to the cart discount and no line goes negative', () => {
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const money = (max: number) => (rand(10) === 0 ? `${rand(max)}.${rand(100)}` : String(rand(max)));
    const discount = (base: bigint) =>
      rand(3) === 0
        ? undefined
        : rand(2)
          ? { type: 'PERCENT' as const, value: rand(4) === 0 ? `${rand(100)}.${rand(10)}` : String(rand(101)) }
          : { type: 'FIXED' as const, value: fromCents(BigInt(rand(Number(base) + 1))) };

    for (let n = 0; n < 10_000; n++) {
      const lines = Array.from({ length: 1 + rand(8) }, () => {
        const unitPrice = money(50_000);
        const quantity = String(1 + rand(12));
        return { unitPrice, quantity, discount: discount(toCents(unitPrice) * BigInt(quantity)) };
      });
      const pre = priceCart({ lines });
      const cartDiscount = discount(toCents(pre.total));
      const r = priceCart({ lines, cartDiscount, cashRounding: [0, 50, 100][rand(3)], allCash: rand(2) === 1 });

      const sum = (key: keyof (typeof r.lines)[number]) => r.lines.reduce((s, l) => s + toCents(l[key]), 0n);
      expect(sum('cartDiscountAlloc')).toBe(toCents(r.cartDiscount));
      for (const l of r.lines) {
        expect(toCents(l.lineTotal) >= 0n).toBe(true);
        expect(toCents(l.cartDiscountAlloc) <= toCents(l.afterLine)).toBe(true);
      }
      const rounding = r.roundingAdjustment.startsWith('-') ? -toCents(r.roundingAdjustment.slice(1)) : toCents(r.roundingAdjustment);
      expect(toCents(r.subtotal) - toCents(r.discountTotal) + rounding).toBe(toCents(r.total));
      expect(sum('lineTotal')).toBe(toCents(r.subtotal) - toCents(r.discountTotal));
    }
  });
});
