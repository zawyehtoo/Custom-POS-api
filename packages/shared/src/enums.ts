export const PAYMENT_METHODS = [
  'CASH',
  'KBZPAY',
  'WAVEPAY',
  'AYAPAY',
  'MMQR',
  'BANK_TRANSFER',
  'MPU',
  'CARD',
  'OTHER',
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  KBZPAY: 'KBZPay',
  WAVEPAY: 'WavePay',
  AYAPAY: 'AYA Pay',
  MMQR: 'MMQR',
  BANK_TRANSFER: 'Bank Transfer',
  MPU: 'MPU',
  CARD: 'Card',
  OTHER: 'Other',
};

/** Payment methods that require a reference (PRD §5.9). */
export const REFERENCE_REQUIRED_METHODS: readonly PaymentMethod[] = [
  'KBZPAY',
  'WAVEPAY',
  'AYAPAY',
  'MMQR',
  'BANK_TRANSFER',
];

export const RECORD_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

export const MEMBER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const STOCK_MOVEMENT_TYPES = ['OPENING', 'RECEIVE', 'SALE', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT'] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  OPENING: 'Opening stock',
  RECEIVE: 'Received',
  SALE: 'Sale',
  ADJUSTMENT_IN: 'Adjustment in',
  ADJUSTMENT_OUT: 'Adjustment out',
};

export const ADJUSTMENT_REASONS = ['DAMAGED', 'EXPIRED', 'LOST_THEFT', 'COUNT_CORRECTION', 'OTHER'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const ADJUSTMENT_REASON_LABELS: Record<AdjustmentReason, string> = {
  DAMAGED: 'Damaged',
  EXPIRED: 'Expired',
  LOST_THEFT: 'Lost or stolen',
  COUNT_CORRECTION: 'Count correction',
  OTHER: 'Other',
};
