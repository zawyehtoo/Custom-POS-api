-- D16: custom roles. Generated parts from `prisma migrate diff` (drops of the hand-written
-- init constraints removed), plus hand-written constraints at the end.

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "roleSequence" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "code" TEXT,
ADD COLUMN     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "organizationId" UUID,
ADD COLUMN     "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "key" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Role_organizationId_code_key" ON "Role"("organizationId", "code");

-- AddForeignKey
ALTER TABLE "Role" ADD CONSTRAINT "Role_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Hand-written ──────────────────────────────────────

-- A role is either a default role (key, no organization) or a custom role (organization + code).
ALTER TABLE "Role" ADD CONSTRAINT role_default_or_custom CHECK (
  ("organizationId" IS NULL) = ("key" IS NOT NULL) AND ("organizationId" IS NULL) = ("code" IS NULL)
);

-- Custom role names are unique per organization, ignoring case.
CREATE UNIQUE INDEX role_name_unique ON "Role" ("organizationId", lower(name)) WHERE "organizationId" IS NOT NULL;

-- Tenant guard (D10): a role assignment may only use a default role or a role of the same organization.
-- A composite FK can't express "or NULL organization", so a trigger does it.
CREATE FUNCTION user_role_same_org() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "Role" r
    WHERE r.id = NEW."roleId" AND (r."organizationId" IS NULL OR r."organizationId" = NEW."organizationId")
  ) THEN
    RAISE EXCEPTION 'Role % does not belong to organization %', NEW."roleId", NEW."organizationId"
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER user_role_same_org BEFORE INSERT OR UPDATE OF "roleId", "organizationId" ON "UserRole"
  FOR EACH ROW EXECUTE FUNCTION user_role_same_org();
