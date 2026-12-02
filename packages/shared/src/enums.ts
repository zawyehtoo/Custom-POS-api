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
