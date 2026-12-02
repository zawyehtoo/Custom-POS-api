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
  { key: 'OWNER', name: 'Organization Owner', storeScoped: false, permissions: PERMISSIONS },
  { key: 'ADMIN', name: 'Organization Admin', storeScoped: false, permissions: PERMISSIONS },
  {
    key: 'STORE_MANAGER',
    name: 'Store Manager',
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
