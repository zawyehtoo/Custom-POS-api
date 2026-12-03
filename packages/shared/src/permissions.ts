// Permission keys and default role matrix: PRD §4.2 and §4.3.

export const PERMISSIONS = [
  'dashboard.view',
  'organization.view',
  'organization.update',
  'settings.update',
  'store.create',
  'store.view',
  'store.update',
  'store.archive',
  'user.view',
  'user.create',
  'user.update',
  'user.deactivate',
  'user.assign_role',
  'role.manage',
  'product.view',
  'product.create',
  'product.update',
  'product.archive',
  'product.view_cost',
  'product.import',
  'inventory.view',
  'inventory.adjust',
  'inventory.receive',
  'register.manage',
  'register.open',
  'register.close',
  'register.force_close',
  'register.view_history',
  'cash.movement',
  'pos.access',
  'sale.create',
  'sale.view',
  'discount.apply',
  'customer.view',
  'customer.create',
  'customer.update',
  'report.view',
  'report.export',
  'audit.view',
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export const ROLE_KEYS = [
  'OWNER',
  'ADMIN',
  'STORE_MANAGER',
  'CASHIER',
  'INVENTORY_STAFF',
  'ACCOUNTANT',
] as const;

export type RoleKey = (typeof ROLE_KEYS)[number];

export interface RoleDefinition {
  key: RoleKey;
  name: string;
  description: string;
  /** true = assigned per store; false = organization-wide */
  storeScoped: boolean;
  permissions: readonly PermissionKey[];
}

const PRODUCT_EDIT: PermissionKey[] = [
  'product.view',
  'product.create',
  'product.update',
  'product.archive',
  'product.import',
  'product.view_cost',
];

export const ROLES: readonly RoleDefinition[] = [
  { key: 'OWNER', name: 'Organization Owner', description: 'Full access, including other Owners', storeScoped: false, permissions: PERMISSIONS },
  { key: 'ADMIN', name: 'Organization Admin', description: 'Full access except changing Owners', storeScoped: false, permissions: PERMISSIONS },
  {
    key: 'STORE_MANAGER',
    name: 'Store Manager',
    description: 'Runs their stores: staff, stock, registers, sales',
    storeScoped: true,
    permissions: [
      'dashboard.view',
      'store.view',
      'store.update',
      'user.view',
      'user.create',
      'user.update',
      'user.deactivate',
      ...PRODUCT_EDIT,
      'inventory.view',
      'inventory.adjust',
      'inventory.receive',
      'register.manage',
      'register.open',
      'register.close',
      'register.force_close',
      'register.view_history',
      'cash.movement',
      'pos.access',
      'sale.create',
      'sale.view',
      'discount.apply',
      'customer.view',
      'customer.create',
      'customer.update',
      'report.view',
      'report.export',
    ],
  },
  {
    key: 'CASHIER',
    name: 'Cashier',
    description: 'Sells at the POS and handles their register',
    storeScoped: true,
    permissions: [
      'store.view',
      'product.view',
      'inventory.view',
      'pos.access',
      'sale.create',
      'sale.view',
      'discount.apply',
      'register.open',
      'register.close',
      'cash.movement',
      'customer.view',
      'customer.create',
      'customer.update',
    ],
  },
  {
    key: 'INVENTORY_STAFF',
    name: 'Inventory Staff',
    description: 'Manages products and stock',
    storeScoped: true,
    permissions: [
      'dashboard.view',
      'store.view',
      ...PRODUCT_EDIT,
      'inventory.view',
      'inventory.adjust',
      'inventory.receive',
    ],
  },
  {
    key: 'ACCOUNTANT',
    name: 'Accountant',
    description: 'Read-only sales, cost and reports',
    storeScoped: false,
    permissions: [
      'dashboard.view',
      'organization.view',
      'store.view',
      'product.view',
      'product.view_cost',
      'inventory.view',
      'register.view_history',
      'sale.view',
      'customer.view',
      'report.view',
      'report.export',
      'audit.view',
    ],
  },
];

/** Roles a user without `user.assign_role` (e.g. a Store Manager) may grant when creating staff. */
export const ROLES_GRANTABLE_BY_STORE_MANAGERS: readonly RoleKey[] = ['CASHIER', 'INVENTORY_STAFF'];

/** Effective permissions: permission → "ALL" stores or the list of store ids. */
export type PermissionMap = Partial<Record<PermissionKey, 'ALL' | string[]>>;

// ─── Permission grid (custom role editor, D16) ──────────

export const GRID_COLUMNS = ['view', 'create', 'edit', 'delete'] as const;
export type GridColumn = (typeof GRID_COLUMNS)[number];

export interface PermissionGridRow {
  label: string;
  /** Permission per standard column; missing = not applicable. */
  cells: Partial<Record<GridColumn, PermissionKey>>;
  /** Actions that don't fit View/Create/Edit/Delete. */
  other: { key: PermissionKey; label: string }[];
}

/** Every permission appears exactly once (checked in tests). */
export const PERMISSION_GRID: readonly PermissionGridRow[] = [
  { label: 'Dashboard', cells: { view: 'dashboard.view' }, other: [] },
  {
    label: 'Business settings',
    cells: { view: 'organization.view', edit: 'organization.update' },
    other: [{ key: 'settings.update', label: 'Settings and payments' }],
  },
  {
    label: 'Stores',
    cells: { view: 'store.view', create: 'store.create', edit: 'store.update', delete: 'store.archive' },
    other: [],
  },
  {
    label: 'Employees',
    cells: { view: 'user.view', create: 'user.create', edit: 'user.update', delete: 'user.deactivate' },
    other: [{ key: 'user.assign_role', label: 'Assign any role' }],
  },
  { label: 'Roles', cells: { edit: 'role.manage' }, other: [] },
  {
    label: 'Products',
    cells: { view: 'product.view', create: 'product.create', edit: 'product.update', delete: 'product.archive' },
    other: [
      { key: 'product.view_cost', label: 'See cost and margin' },
      { key: 'product.import', label: 'Import CSV' },
    ],
  },
  {
    label: 'Inventory',
    cells: { view: 'inventory.view' },
    other: [
      { key: 'inventory.adjust', label: 'Adjust stock' },
      { key: 'inventory.receive', label: 'Receive stock' },
    ],
  },
  {
    label: 'Registers',
    cells: { view: 'register.view_history', edit: 'register.manage' },
    other: [
      { key: 'register.open', label: 'Open' },
      { key: 'register.close', label: 'Close' },
      { key: 'register.force_close', label: 'Force close' },
      { key: 'cash.movement', label: 'Cash in/out' },
    ],
  },
  {
    label: 'POS and sales',
    cells: { view: 'sale.view', create: 'sale.create' },
    other: [
      { key: 'pos.access', label: 'Open the POS' },
      { key: 'discount.apply', label: 'Give discounts' },
    ],
  },
  {
    label: 'Customers',
    cells: { view: 'customer.view', create: 'customer.create', edit: 'customer.update' },
    other: [],
  },
  { label: 'Reports', cells: { view: 'report.view' }, other: [{ key: 'report.export', label: 'Export CSV' }] },
  { label: 'Audit log', cells: { view: 'audit.view' }, other: [] },
];
