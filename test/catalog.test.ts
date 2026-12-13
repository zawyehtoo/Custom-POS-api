import type { INestApplication } from '@nestjs/common';
import type { ProductDto } from '@zawyehtoo/shared';
import { PrismaService } from '../src/common/prisma';
import { ean13CheckDigit } from '../src/modules/catalog/catalog.dto';
import { bearer, createStore, createUser, http, loginStaff, R, registerOrg, startApp, type Org } from './helpers';

let app: INestApplication;
let prisma: PrismaService;
beforeAll(async () => {
  app = await startApp();
  prisma = app.get(PrismaService);
});
afterAll(() => app.close());

const api = (p: string) => `/api/v1${p}`;
const post = (token: string, p: string, body: object) => http().post(api(p)).set(bearer(token)).send(body);
const patch = (token: string, p: string, body: object) => http().patch(api(p)).set(bearer(token)).send(body);
const get = (token: string, p: string) => http().get(api(p)).set(bearer(token));
const createProduct = async (token: string, body: object): Promise<ProductDto> =>
  (await post(token, '/products', body).expect(201)).body;

async function staff(org: Org, roleId: string, storeId?: string) {
  const user = await createUser(org.token, { roles: [{ roleId, storeId }] });
  return loginStaff(user.loginId);
}

describe('products and variants', () => {
  it('creates a product with a default variant and a generated SKU', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Cola 330ml', unit: 'can', variants: [{ price: '1200', cost: '900' }] });
    expect(p).toMatchObject({ name: 'Cola 330ml', unit: 'can', trackInventory: true, status: 'ACTIVE' });
    expect(p.variants).toHaveLength(1);
    expect(p.variants[0]).toMatchObject({ name: null, isDefault: true, price: '1200', cost: '900', barcodes: [] });
    expect(p.variants[0].sku).toMatch(/^[A-Z2-9]{8}$/);
  });

  it('keeps variants in the order entered and upper-cases SKUs', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, {
      name: 'T-shirt',
      variants: ['Small', 'Medium', 'Large'].map((name, i) => ({ name, sku: `tee-${i}`, price: '15000' })),
    });
    expect(p.variants.map((v) => [v.name, v.sku, v.isDefault])).toEqual([
      ['Small', 'TEE-0', false],
      ['Medium', 'TEE-1', false],
      ['Large', 'TEE-2', false],
    ]);
  });

  it('validates variants within the request', async () => {
    const org = await registerOrg();
    const res = await post(org.token, '/products', {
      name: 'Shoes',
      variants: [
        { name: '40', sku: 'S1', price: '1', barcodes: ['111111'] },
        { sku: 'S1', price: '1', barcodes: ['111111'] },
        { name: '40', price: 'abc' },
      ],
    }).expect(400);
    const paths = res.body.error.details.map((d: { path: string }) => d.path).sort();
    expect(paths).toEqual(['variants.1.barcodes', 'variants.1.name', 'variants.1.sku', 'variants.2.name', 'variants.2.price']);
  });

  it('rejects SKUs and barcodes already used in the business, but not in another business', async () => {
    const org = await registerOrg();
    await createProduct(org.token, { name: 'Cola', variants: [{ sku: 'COLA', price: '1', barcodes: ['8850999000017'] }] });
    const sku = await post(org.token, '/products', { name: 'X', variants: [{ sku: 'cola', price: '1' }] }).expect(409);
    expect(sku.body.error).toMatchObject({ code: 'DUPLICATE', message: 'SKU COLA is already used by Cola', details: { field: 'variants.0.sku' } });
    const code = await post(org.token, '/products', { name: 'X', variants: [{ price: '1', barcodes: ['8850999000017'] }] }).expect(409);
    expect(code.body.error.details).toEqual({ field: 'variants.0.barcodes' });

    const other = await registerOrg();
    await createProduct(other.token, { name: 'Cola', variants: [{ sku: 'COLA', price: '1', barcodes: ['8850999000017'] }] });
  });

  it('rejects Zawgyi names', async () => {
    const org = await registerOrg();
    const res = await post(org.token, '/products', { name: 'မ္း', variants: [{ price: '1' }] }).expect(400);
    expect(res.body.error.details[0]).toMatchObject({ path: 'name', message: expect.stringContaining('Zawgyi') });
  });

  it('adds variants once the default variant is named, and keeps names required', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Rice', variants: [{ price: '5000' }] });
    const def = p.variants[0];
    const blocked = await post(org.token, `/products/${p.id}/variants`, { name: '5 kg', price: '24000' }).expect(400);
    expect(blocked.body.error.message).toBe('Name the existing variant first');

    await patch(org.token, `/variants/${def.id}`, { name: '1 kg' }).expect(200);
    const after = (await post(org.token, `/products/${p.id}/variants`, { name: '5 kg', price: '24000' }).expect(201)).body as ProductDto;
    expect(after.variants.map((v) => [v.name, v.isDefault])).toEqual([['1 kg', false], ['5 kg', false]]);

    await post(org.token, `/products/${p.id}/variants`, { name: '1 KG', price: '1' }).expect(409);
    await patch(org.token, `/variants/${def.id}`, { name: '' }).expect(400);
  });

  it('archives products and variants, but never the last active variant on its own', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Soap', variants: [{ name: 'Rose', price: '1' }, { name: 'Lime', price: '1' }] });
    await patch(org.token, `/variants/${p.variants[0].id}`, { status: 'ARCHIVED' }).expect(200);
    const last = await patch(org.token, `/variants/${p.variants[1].id}`, { status: 'ARCHIVED' }).expect(400);
    expect(last.body.error.message).toContain('Archive the product instead');
    await patch(org.token, `/products/${p.id}`, { status: 'ARCHIVED' }).expect(200);

    const list = (await get(org.token, '/products?status=ACTIVE').expect(200)).body;
    expect(list.total).toBe(0);
    await get(org.token, `/variants/lookup?code=${p.variants[1].sku}`).expect(404);
  });

  it('needs product.archive to archive and product.view_cost to see or set cost', async () => {
    const org = await registerOrg();
    const role = await post(org.token, '/roles', { name: 'Editor', storeScoped: false, permissions: ['product.view', 'product.update', 'product.create'] }).expect(201);
    const editor = await staff(org, role.body.id);
    const p = await createProduct(org.token, { name: 'Tea', variants: [{ price: '500', cost: '300' }] });

    expect((await get(editor, `/products/${p.id}`).expect(200)).body.variants[0].cost).toBeNull();
    await patch(editor, `/variants/${p.variants[0].id}`, { cost: '100' }).expect(403);
    await post(editor, '/products', { name: 'Coffee', variants: [{ price: '1', cost: '1' }] }).expect(403);
    await patch(editor, `/products/${p.id}`, { status: 'ARCHIVED' }).expect(403);
    await patch(editor, `/variants/${p.variants[0].id}`, { price: '600' }).expect(200);

    const cashier = await staff(org, R.CASHIER, org.storeId);
    await post(cashier, '/products', { name: 'Coffee', variants: [{ price: '1' }] }).expect(403);
  });

  it('searches by name, SKU and barcode, and audits changes', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Green Tea', variants: [{ sku: 'GT-01', price: '1', barcodes: ['4800016644504'] }] });
    for (const search of ['green', 'gt-0', '4800016644504']) {
      expect((await get(org.token, `/products?search=${search}`).expect(200)).body.data.map((x: ProductDto) => x.id)).toEqual([p.id]);
    }
    await patch(org.token, `/products/${p.id}`, { name: 'Jasmine Tea' }).expect(200);
    const log = await prisma.auditLog.findMany({ where: { organizationId: org.orgId, resourceId: p.id }, orderBy: { createdAt: 'asc' } });
    expect(log.map((l) => l.action)).toEqual(['product.created', 'product.updated']);
    expect(log[1].before).toMatchObject({ name: 'Green Tea' });
    expect(log[1].after).toMatchObject({ name: 'Jasmine Tea' });
  });
});

describe('barcodes', () => {
  it('generates internal EAN-13 codes in the 20 range, up to 5 per variant', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Bread', variants: [{ price: '1' }] });
    const vid = p.variants[0].id;
    const b = (await post(org.token, `/variants/${vid}/barcodes`, {}).expect(201)).body;
    expect(b.isInternal).toBe(true);
    expect(b.code).toMatch(/^20\d{11}$/);
    expect(Number(b.code[12])).toBe(ean13CheckDigit(b.code.slice(0, 12)));

    for (let i = 0; i < 4; i++) await post(org.token, `/variants/${vid}/barcodes`, { code: `CODE${i}` }).expect(201);
    await post(org.token, `/variants/${vid}/barcodes`, {}).expect(400);

    await http().delete(api(`/variants/${vid}/barcodes/${b.id}`)).set(bearer(org.token)).expect(204);
    const after = (await get(org.token, `/products/${p.id}`).expect(200)).body as ProductDto;
    expect(after.variants[0].barcodes.map((x) => x.code)).toEqual(['CODE0', 'CODE1', 'CODE2', 'CODE3']);
  });

  it('computes EAN-13 check digits', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(ean13CheckDigit('501234567890')).toBe(0); // 5012345678900
  });
});

describe('POS search and lookup', () => {
  it('finds active variants with stock for the store, by barcode or SKU', async () => {
    const org = await registerOrg();
    const p = await createProduct(org.token, { name: 'Milk', variants: [{ name: '1L', sku: 'MILK1', price: '3000', barcodes: ['9556001000017'] }] });
    const cashier = await staff(org, R.CASHIER, org.storeId);

    const found = (await get(cashier, `/variants/search?q=mil&storeId=${org.storeId}`).expect(200)).body.data;
    expect(found).toEqual([
      expect.objectContaining({ variantId: p.variants[0].id, productName: 'Milk', variantName: '1L', price: '3000', quantity: '0', barcodes: ['9556001000017'] }),
    ]);
    expect((await get(cashier, '/variants/lookup?code=9556001000017').expect(200)).body.sku).toBe('MILK1');
    expect((await get(cashier, '/variants/lookup?code=milk1').expect(200)).body.variantId).toBe(p.variants[0].id);
    expect((await get(cashier, '/variants/lookup?code=nothing').expect(404)).body.error.code).toBe('NOT_FOUND');

    // Another store of the same business: stock not visible to this cashier.
    const store2 = await createStore(org.token);
    expect((await get(cashier, `/variants/search?q=mil&storeId=${store2}`).expect(403)).body.error.code).toBe('STORE_ACCESS_DENIED');
  });

  it('browses by category without a search term, a page at a time', async () => {
    const org = await registerOrg();
    const drinks = (await post(org.token, '/categories', { name: 'Drinks' }).expect(201)).body.id;
    for (const name of ['Cola', 'Lime soda', 'Water']) await createProduct(org.token, { name, categoryId: drinks, variants: [{ price: '1000' }] });
    await createProduct(org.token, { name: 'Rice', variants: [{ price: '3500' }] });
    const names = (r: { body: { data: { productName: string }[] } }) => r.body.data.map((i) => i.productName);

    const page1 = await get(org.token, `/variants/search?categoryId=${drinks}&limit=2`).expect(200);
    expect([names(page1), page1.body.hasMore]).toEqual([['Cola', 'Lime soda'], true]);
    const page2 = await get(org.token, `/variants/search?categoryId=${drinks}&limit=2&page=2`).expect(200);
    expect([names(page2), page2.body.hasMore]).toEqual([['Water'], false]);
    expect(names(await get(org.token, `/variants/search?categoryId=${drinks}&q=so`).expect(200))).toEqual(['Lime soda']);
    expect(names(await get(org.token, '/variants/search').expect(200))).toEqual(['Cola', 'Lime soda', 'Rice', 'Water']);
  });
});

describe('categories and brands', () => {
  it.each(['categories', 'brands'])('%s: create, rename, archive, unique names ignoring case', async (path) => {
    const org = await registerOrg();
    const c = (await post(org.token, `/${path}`, { name: 'Drinks' }).expect(201)).body;
    expect((await post(org.token, `/${path}`, { name: 'DRINKS' }).expect(409)).body.error.details).toEqual({ field: 'name' });
    await patch(org.token, `/${path}/${c.id}`, { name: 'Beverages' }).expect(200);
    await patch(org.token, `/${path}/${c.id}`, { status: 'ARCHIVED' }).expect(200);
    const field = path === 'categories' ? 'categoryId' : 'brandId';
    await createProduct(org.token, { name: 'Juice', [field]: c.id, variants: [{ price: '1' }] });
    expect((await get(org.token, `/${path}`).expect(200)).body).toEqual([
      { id: c.id, name: 'Beverages', status: 'ARCHIVED', productCount: 1 },
    ]);
    expect((await get(org.token, `/${path}?status=ACTIVE`).expect(200)).body).toEqual([]);
  });
});

describe('product images', () => {
  it('hands out a presigned upload URL for this business only', async () => {
    const org = await registerOrg();
    const up = (await post(org.token, '/uploads/product-image', { contentType: 'image/png', size: 1000 }).expect(201)).body;
    expect(up.imageKey).toMatch(new RegExp(`^products/${org.orgId}/[0-9a-f-]{36}\\.png$`));
    expect(up.uploadUrl).toContain(up.imageKey);
    expect(up.uploadUrl).toContain('X-Amz-Signature=');
    const signed = new URL(up.uploadUrl).searchParams;
    expect(signed.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(signed.has('x-amz-checksum-crc32')).toBe(false);
    expect(up.imageUrl).toBe(`https://images.example.test/${up.imageKey}`);
    await post(org.token, '/uploads/product-image', { contentType: 'image/png', size: 3 * 1024 * 1024 }).expect(400);
    await post(org.token, '/uploads/product-image', { contentType: 'image/gif', size: 10 }).expect(400);

    const p = await createProduct(org.token, { name: 'Pic', imageKey: up.imageKey, variants: [{ price: '1' }] });
    expect(p.imageUrl).toBe(up.imageUrl);
    const other = await registerOrg();
    await post(other.token, '/products', { name: 'Stolen', imageKey: up.imageKey, variants: [{ price: '1' }] }).expect(400);
  });
});

describe('CSV import', () => {
  const csv = (...lines: string[]) =>
    Buffer.from(['product_name,variant_name,sku,barcode,price,cost,category,brand,unit,opening_qty', ...lines].join('\n'));
  const upload = (token: string, mode: string, file: Buffer, storeId?: string) =>
    http()
      .post(api(`/products/import?mode=${mode}${storeId ? `&storeId=${storeId}` : ''}`))
      .set(bearer(token))
      .attach('file', file, 'products.csv');

  it('round-trips the template', async () => {
    const org = await registerOrg();
    const template = await get(org.token, '/products/import/template').expect(200);
    expect(template.headers['content-type']).toContain('text/csv');
    const file = Buffer.from(template.text);
    const noStore = (await upload(org.token, 'validate', file).expect(200)).body;
    expect(noStore.errors).toEqual([{ row: 1, column: 'opening_qty', message: 'Choose a store to import opening stock' }]);
    const ok = (await upload(org.token, 'validate', file, org.storeId).expect(200)).body;
    expect(ok).toMatchObject({ rows: 2, validRows: 2, products: 2, errors: [] });
  });

  it('groups rows into variants, creates categories, and records opening stock', async () => {
    const org = await registerOrg();
    await post(org.token, '/categories', { name: 'Drinks' }).expect(201);
    const file = csv(
      'Cola,,COLA,8850999000017,1200,900,drinks,Fizz,can,24',
      'Shirt,Red / M,,,15000,9000,Clothing,,,',
      'Shirt,Blue / M,,,15000,9000,,,,5',
    );
    const res = (await upload(org.token, 'commit', file, org.storeId).expect(200)).body;
    expect(res).toEqual({ productsCreated: 2, variantsCreated: 3, categoriesCreated: 1, brandsCreated: 1, openingStockLines: 2 });

    const list = (await get(org.token, '/products').expect(200)).body.data as ProductDto[];
    const shirt = list.find((p) => p.name === 'Shirt')!;
    expect(shirt).toMatchObject({ categoryName: 'Clothing', unit: 'pcs' });
    expect(shirt.variants.map((v) => v.name)).toEqual(['Red / M', 'Blue / M']);
    expect(list.find((p) => p.name === 'Cola')).toMatchObject({ categoryName: 'Drinks', brandName: 'Fizz', unit: 'can' });

    const cola = list.find((p) => p.name === 'Cola')!.variants[0];
    const stock = await prisma.inventory.findFirst({ where: { variantId: cola.id, storeId: org.storeId } });
    expect(stock?.quantity.toString()).toBe('24');
    const moves = await prisma.stockMovement.findMany({ where: { organizationId: org.orgId } });
    expect(moves.map((m) => [m.type, m.quantity.toString(), m.balanceAfter.toString()]).sort()).toEqual([
      ['OPENING', '24', '24'],
      ['OPENING', '5', '5'],
    ]);
  });

  it('reports every row error and commits nothing while there are any', async () => {
    const org = await registerOrg();
    await createProduct(org.token, { name: 'Existing', variants: [{ sku: 'TAKEN', price: '1', barcodes: ['TAKENCODE'] }] });
    const file = csv(
      'A,,A1,,100,,,,,',
      'B,,A1,,abc,,,,,',
      'C,,TAKEN,TAKENCODE,1,,,,,',
      'D,Red,,,1,,,,,',
      'D,,,,1,,,,,',
      'မ္း,,,,1,,,,,',
      'existing,,,,1,,,,,',
    );
    const v = (await upload(org.token, 'validate', file).expect(200)).body;
    expect(v.errors.map((e: { row: number; column: string }) => `${e.row}:${e.column}`)).toEqual([
      '2:price',
      '3:sku',
      '3:barcode',
      '5:variant_name',
      '6:product_name',
      '7:product_name',
    ]);
    expect(v.validRows).toBe(2);
    await upload(org.token, 'commit', file).expect(400);
    expect(await prisma.product.count({ where: { organizationId: org.orgId } })).toBe(1);
  });

  it('rejects unknown columns, empty files, and needs product.import', async () => {
    const org = await registerOrg();
    const bad = (await upload(org.token, 'validate', Buffer.from('name,price\nX,1')).expect(200)).body;
    expect(bad.errors[0].message).toContain('Unknown column(s): name');
    expect((await upload(org.token, 'validate', csv()).expect(200)).body.errors[0].message).toBe('The file has no product rows');
    await http().post(api('/products/import?mode=validate')).set(bearer(org.token)).expect(400);
    const cashier = await staff(org, R.CASHIER, org.storeId);
    await upload(cashier, 'validate', csv('A,,,,1,,,,,')).expect(403);
  });

  it('imports 5,000 rows in under 30 seconds', async () => {
    const org = await registerOrg();
    const rows = Array.from({ length: 5000 }, (_, i) => `Product ${i},,SKU${i},BC${String(i).padStart(5, '0')},${1000 + i},500,Cat ${i % 20},Brand ${i % 7},,${i % 3}`);
    const file = csv(...rows);
    const start = Date.now();
    const v = (await upload(org.token, 'validate', file, org.storeId).expect(200)).body;
    expect(v).toMatchObject({ rows: 5000, validRows: 5000, errors: [] });
    const c = (await upload(org.token, 'commit', file, org.storeId).expect(200)).body;
    expect(c).toMatchObject({ productsCreated: 5000, variantsCreated: 5000, categoriesCreated: 20, brandsCreated: 7 });
    expect(Date.now() - start).toBeLessThan(30_000);
  }, 60_000);
});
