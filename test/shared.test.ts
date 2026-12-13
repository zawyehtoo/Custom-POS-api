import { PERMISSION_GRID, PERMISSIONS, createStoreSchema, isZawgyi, normalizeMyanmarPhone, phone, zawgyiProbability } from '@zawyehtoo/shared';

describe('Zawgyi detection', () => {
  it.each([
    ['ျမန္မာ', true],
    ['ေက်ာင္း', true],
    ['သူ႔ကို ေတြ႕ခဲ့တယ္', true],
    ['မြန်မာ', false],
    ['ကျောင်း', false],
    ['သူ့ကို တွေ့ခဲ့တယ်', false],
    ['Shampoo 400ml', false],
  ])('%s → %s', (text, expected) => {
    expect(isZawgyi(text)).toBe(expected);
  });

  it('returns -Infinity without Myanmar text', () => {
    expect(zawgyiProbability('hello')).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('Myanmar phone numbers', () => {
  it.each([
    ['09 7812 34567', '+959781234567'],
    ['959781234567', '+959781234567'],
    ['+959781234567', '+959781234567'],
  ])('%s → %s', (raw, e164) => {
    expect(normalizeMyanmarPhone(raw)).toBe(e164);
    expect(phone.parse(raw)).toBe(e164);
  });

  it('rejects non-mobile numbers', () => {
    expect(phone.safeParse('01 234567').success).toBe(false);
  });
});

describe('permission grid', () => {
  it('shows every permission exactly once', () => {
    const keys = PERMISSION_GRID.flatMap((row) => [...Object.values(row.cells), ...row.other.map((o) => o.key)]);
    expect([...keys].sort()).toEqual([...PERMISSIONS].sort());
  });
});

describe('store time zone', () => {
  it.each([
    ['Asia/Yangon', true],
    ['Asia/Bangkok', true],
    ['UTC', true],
    ['Mars/Base', false],
    ['+06:30', false],
  ])('%s → %s', (timezone, ok) => {
    expect(createStoreSchema.safeParse({ code: 'A1', name: 'A', timezone }).success).toBe(ok);
  });
});
