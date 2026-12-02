# RetailPOS – Product Requirements Document

**Version:** 1.0  
**Status:** Proposed – Ready for technical review  
**Product type:** Multi-tenant retail POS SaaS  
**Target market:** Myanmar  
**Platform:** Web  
**Currency:** MMK  
**Offline support:** Future release

---

## 1. Product Vision

Build a modern, scalable, web-based retail Point of Sale system that enables businesses to manage multiple branches, sales, products, inventory, customers, employees, payments and business performance through one centralized platform.

The system must support multiple independent organizations (tenants), with each organization able to operate multiple stores and registers.

### Target businesses

- Mini-marts and convenience stores
- Clothing and fashion shops
- Electronics shops
- Cosmetics shops
- General merchandise retailers

### Primary objectives

1. Simplify retail checkout.
2. Maintain accurate inventory across multiple branches.
3. Centralize business management.
4. Provide reliable sales and financial reporting.
5. Control employee access and permissions.
6. Provide a foundation for a future commercial SaaS product.

## 2. Technology Stack

### Frontend
- Next.js
- React
- TypeScript
- Tailwind CSS
- shadcn/ui
- TanStack Query
- React Hook Form
- Zod

### Backend
- NestJS
- TypeScript
- REST API
- JWT authentication
- Role-based access control
- DTO validation

### Database
- PostgreSQL
- Prisma ORM

### Infrastructure
- Docker
- AWS (future or production deployment)
- S3 for uploaded files
- CloudWatch for monitoring

### Engineering principles

- Strict TypeScript. Avoid `any`.
- Modular architecture.
- Reusable components.
- Separation of business logic and presentation.
- Database transactions for critical operations.
- Consistent API conventions.
- Proper error handling.
- Automated testing.
- Secure multi-tenant architecture.

## 3. Product Architecture

The system must support the following hierarchy:

Organization
- Users
- Roles
- Permissions
- Stores
  - Registers
  - Register Sessions
  - Products
  - Inventory
  - Sales
  - Payments
  - Customers

An organization represents an independent business.

A store represents a branch within that business.

A register represents an individual checkout terminal.

A user represents an employee or business owner.

Every tenant-owned record must be scoped to the correct organization.

## 4. User Roles

Implement configurable RBAC.

Default roles:

1. Organization Owner
2. Organization Admin
3. Store Manager
4. Cashier
5. Inventory Staff
6. Accountant

Permission groups:

- dashboard.view
- organization.view
- organization.update
- store.create
- store.view
- store.update
- store.delete
- user.create
- user.update
- user.assign_role
- product.create
- product.view
- product.update
- product.delete
- inventory.view
- inventory.adjust
- inventory.receive
- inventory.transfer
- pos.access
- sale.create
- sale.view
- sale.void
- refund.create
- refund.approve
- report.view
- settings.update

All authorization must be enforced by the backend.

## 5. Functional Requirements

### 5.1 Authentication and onboarding

- User registration.
- User login and logout.
- Password reset.
- Organization creation.
- First store creation.
- Employee invitation.
- Employee management.
- Role and permission assignment.
- Account activation and deactivation.

Acceptance criteria:
- Owner can create an organization.
- Owner receives organization owner permissions.
- An organization can create multiple stores.
- Users cannot access unauthorized organizations.
- Deactivated users cannot authenticate.

### 5.2 Dashboard

- Today's total sales.
- Transaction count.
- Low-stock products.
- Sales by store.
- Sales by payment method.
- Daily, weekly and monthly sales charts.

Acceptance criteria:
- Display data only for authorized organizations and stores.
- Allow filtering by store and date.
- Exclude voided transactions from normal sales totals.
- Handle refunds consistently in net-sales calculations.

### 5.3 Product Management

Product attributes:
- Name
- SKU
- Barcode
- Description
- Category
- Brand
- Unit
- Cost price
- Selling price
- Tax configuration
- Image
- Active status

Features:
- Create, update and archive products.
- Category management.
- Product variants.
- Barcode management.
- Product search and filtering.
- Product image upload.

Acceptance criteria:
- SKU is unique within an organization.
- Barcode is unique within an organization when supplied.
- Products can be sold across multiple stores.
- Stock is maintained separately per store.
- Archived products cannot be added to new transactions.

### 5.4 POS Checkout

Features:
- Product search.
- Barcode scanning.
- Shopping cart.
- Quantity management.
- Item removal.
- Discounts.
- Customer selection.
- Subtotal calculation.
- Tax calculation.
- Payment selection.
- Split payments.
- Checkout confirmation.
- Receipt generation.
- Recent sales.

Acceptance criteria:
- Cashier must have access to the selected store.
- Cashier must have an active register session.
- Product can be added through barcode, SKU or name.
- The backend calculates the authoritative transaction total.
- Inventory availability is checked during checkout.
- Payment allocations must equal the total due.
- Checkout must be idempotent.
- Sale, payment and inventory updates must be atomic.
- A completed sale cannot be edited directly.
- Receipt is generated only after successful checkout.

### 5.5 Register Management

- Open register.
- Record opening cash.
- View register session.
- Record cash paid in/out.
- Close register.
- Record closing cash.
- Calculate cash difference.
- View register history.

Acceptance criteria:
- One active session per register.
- Opening and closing cash must be recorded.
- Expected cash must be calculated from opening cash, cash sales and approved cash movements.
- Closing cash difference must be calculated.
- Closed sessions cannot be edited directly.

### 5.6 Inventory Management

- Stock overview by store.
- Automatic stock deduction.
- Manual stock adjustment.
- Stock movement history.
- Low-stock thresholds.
- Stock receiving.
- Future stock transfers.
- Future physical stock counts.

Acceptance criteria:
- Stock is tracked per store and product variant.
- Every stock change creates a movement record.
- Negative stock is prohibited by default.
- Completed sales decrease stock.
- Refund restocking occurs only when explicitly approved.
- Inventory updates are atomic.

### 5.7 Sales Management

- Sales history.
- Transaction search.
- Sale details.
- Receipt reprint.
- Sale voiding.
- Partial refunds.
- Full refunds.
- Refund reason.

Acceptance criteria:
- Every sale has a unique transaction number.
- Sale items preserve historical product and pricing information.
- Refunds reference original sales.
- Refund amount cannot exceed the remaining refundable amount.
- Every void and refund is audited.

### 5.8 Customer Management

- Create customer.
- Update customer.
- Search customer.
- View purchase history.
- View lifetime spending.

Guest checkout must be supported.

### 5.9 Payments

MVP payment methods:

- Cash
- KBZPay
- WavePay
- AYA Pay
- MMQR
- Bank Transfer
- MPU
- Card
- Other

MVP implementation records payment methods and payment references.

Do not assume a successful digital payment just because a customer displays a screenshot.

Automatic payment provider integrations are future enhancements.

### 5.10 Reports

- Daily sales report.
- Sales by store.
- Sales by cashier.
- Sales by product.
- Sales by payment method.
- Inventory report.
- CSV export.

Reports must respect organization and store permissions.

### 5.11 Audit Logs

Record:
- Authentication events.
- Product changes.
- Price changes.
- Stock adjustments.
- Sales voids.
- Refunds.
- Permission changes.
- Register opening and closing.
- Organization settings changes.

Record actor, organization, store when applicable, action, resource, timestamp and relevant before/after information.

## 6. Myanmar Localization

Default settings:
- Currency: MMK
- Currency code: MMK
- Timezone: Asia/Yangon
- Language: English
- Future language: Myanmar (Burmese)
- Date format: DD/MM/YYYY
- Currency formatting: 25,000 MMK

Payment methods should include local cash and digital payment options.

Tax configuration must be flexible and must not hardcode a universal commercial tax rate.

Tax rates, exemptions, effective dates and tax-inclusive/exclusive pricing must be configurable.

Verify current tax rules with a Myanmar tax professional before production deployment.

## 7. Business Rules

BR-001: Every tenant-owned record must belong to an organization.

BR-002: Every store must belong to one organization.

BR-003: Every register must belong to one store.

BR-004: Users can only access authorized stores and organizations.

BR-005: SKU must be unique within an organization.

BR-006: Inventory must be tracked per store and product variant.

BR-007: Stock is deducted only after successful checkout.

BR-008: Checkout must use a database transaction.

BR-009: Completed sales cannot be directly edited.

BR-010: Refunds must reference original sales.

BR-011: Refunds cannot exceed the remaining refundable amount.

BR-012: Every inventory change creates a stock movement.

BR-013: Sensitive actions must be audited.

BR-014: Payment allocations must equal the transaction amount.

BR-015: Cashiers must have active register sessions.

BR-016: Historical sales must preserve their original prices and taxes.

BR-017: Archived products cannot be added to new sales.

BR-018: Store timezone and organization currency must be respected.

BR-019: Checkout requests must be idempotent.

BR-020: Cross-tenant data access must be prevented.

## 8. Checkout Calculation

Subtotal = Sum of item quantity multiplied by unit price.

Taxable amount = Subtotal minus applicable discounts.

Tax = Taxable amount multiplied by the applicable configured tax rate, subject to tax policy.

Total = Taxable amount plus tax.

Use decimal-safe calculations and PostgreSQL NUMERIC columns.

Centralize rounding rules.

Never use frontend-calculated totals as authoritative financial values.

## 9. Database Entities

Required entities:

- Organization
- User
- Role
- Permission
- UserRole
- Store
- Register
- RegisterSession
- Category
- Brand
- Product
- ProductVariant
- ProductBarcode
- StoreProduct
- Inventory
- StockMovement
- Customer
- Supplier
- Sale
- SaleItem
- Payment
- Refund
- RefundItem
- Discount
- TaxRate
- AuditLog

Database requirements:

- Use UUID or equivalent stable identifiers.
- Include createdAt and updatedAt where applicable.
- Use organization-scoped unique constraints.
- Use foreign keys.
- Add indexes for common searches.
- Preserve historical sale snapshots.
- Use appropriate transaction isolation and row locking for inventory operations.
- Avoid hard deletes for important business and financial records.
- Use composite organization-scoped relationships to prevent cross-tenant references.

## 10. API Design

Base URL: /api/v1

Authentication:
- POST /auth/register
- POST /auth/login
- POST /auth/logout
- POST /auth/refresh

Organizations:
- GET /organizations/me
- PATCH /organizations/:id

Stores:
- GET /stores
- POST /stores
- GET /stores/:id
- PATCH /stores/:id

Users:
- GET /users
- POST /users
- PATCH /users/:id

Products:
- GET /products
- POST /products
- GET /products/:id
- PATCH /products/:id

Categories:
- GET /categories
- POST /categories

Inventory:
- GET /inventory
- POST /inventory/adjustments
- GET /inventory/movements

Registers:
- POST /registers/:id/sessions/open
- POST /registers/:id/sessions/close

Sales:
- POST /sales
- GET /sales
- GET /sales/:id
- POST /sales/:id/void

Refunds:
- POST /sales/:id/refunds

Customers:
- GET /customers
- POST /customers

Reports:
- GET /reports/sales
- GET /reports/inventory

Audit:
- GET /audit-logs

All APIs must have DTO validation, authorization, pagination where applicable and consistent error responses.

## 11. Non-functional Requirements

- Normal read API requests should target under 500ms at the 95th percentile under expected load.
- Product search should target under 500ms under normal load.
- Checkout must preserve financial and inventory integrity.
- Authentication must use secure password hashing.
- Sensitive cookies must use secure configuration.
- Protect against unauthorized access and common web vulnerabilities.
- Maintain organization isolation.
- Maintain audit trails.
- Implement automated backups.
- Support future horizontal scaling.
- Maintain modular and testable code.

## 12. UI/UX Requirements

Two main application areas:

### Admin Dashboard

- Dashboard
- Stores
- Employees
- Roles and Permissions
- Products
- Categories
- Inventory
- Stock Movements
- Customers
- Suppliers
- Sales
- Refunds
- Reports
- Audit Logs
- Settings

### Cashier POS

- POS Checkout
- Product Search
- Cart
- Payment
- Receipt
- Register Sessions
- Recent Sales

Design principles:
- Professional SaaS interface.
- Responsive desktop and tablet support.
- Touch-friendly checkout.
- Clear navigation.
- Consistent components.
- Accessible forms.
- Loading, empty, error and success states.
- Confirmation dialogs for sensitive actions.

## 13. MVP Development Milestones

Milestone 1: Project foundation, authentication and organization onboarding.

Milestone 2: Multi-store, employee and permission management.

Milestone 3: Product and category management.

Milestone 4: Inventory and stock movement management.

Milestone 5: Register and POS checkout.

Milestone 6: Sales, customers, voids and refunds.

Milestone 7: Dashboard and reporting.

Milestone 8: Testing, security review and deployment.

Target duration: 8–10 weeks, subject to implementation complexity.

## 14. Future Features

Do not include these in the initial MVP:

- Offline checkout and synchronization.
- Mobile applications.
- Advanced purchase order workflows.
- Advanced supplier management.
- Loyalty programs.
- Automated MMQR payment integration.
- Advanced accounting.
- Advanced analytics.
- SaaS subscription billing.
- Multi-currency accounting.

## 15. Definition of Done

Every feature must have:

- Completed UI.
- Completed API.
- Completed database migration.
- Request validation.
- Backend authorization.
- Business rule enforcement.
- Error handling.
- Unit tests where applicable.
- Integration tests for critical workflows.
- No TypeScript errors.
- Successful frontend/backend integration.
- Verified acceptance criteria.

## 16. Instructions to Claude

Act as a senior product engineer and software architect.

Treat this PRD as the primary product specification.

Do not implement the entire application in one step.

First analyze the specification and identify contradictions, missing business decisions and architectural risks.

Then prepare:

1. System architecture.
2. Database ERD.
3. Prisma schema.
4. NestJS module structure.
5. API contracts.
6. Frontend application structure.
7. UI/UX screen specifications.
8. Implementation roadmap.
9. Testing strategy.

Present the technical plan for approval before implementation.

Once approved, implement one milestone at a time.

Do not silently change business rules or introduce unapproved features.

Maintain this PRD as the source of truth throughout development.

For every completed milestone, provide:
- Implemented features.
- Files created or modified.
- Database changes.
- API changes.
- Tests executed.
- Outstanding issues.
- Acceptance criteria status.

Prioritize correctness, data integrity, security, maintainability and usability over implementation speed.