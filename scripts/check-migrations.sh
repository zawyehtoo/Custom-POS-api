#!/bin/sh
# Prisma can't express the hand-written constraints in the init migration
# (Technical Plan Part 1 §3.3), so every generated migration tries to drop them.
# Fail if any later migration does.
set -e
PROTECTED='(Product_(brand|category)Id|Sale_customerId|StockMovement_(sale|receipt)Id|UserRole_storeId)_organizationId_fkey|product_name_trgm|variant_sku_trgm|user_role_unique|role_name_unique|role_default_or_custom|register_session_one_open|payment_one_cash_per_sale'
if grep -lE "DROP (CONSTRAINT|INDEX).*($PROTECTED)" prisma/migrations/*/migration.sql | grep -v '_init/'; then
  echo "A migration drops a hand-written constraint. Delete those DROP statements." >&2
  exit 1
fi
echo "Migrations OK"
