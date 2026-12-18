-- ws-2ah.2: server-side act numbering (ACT-YYYY-NNNNNN).
-- One counter row per company and calendar year. The year is the API
-- server's UTC year at assignment time (a fixed, documented timezone),
-- NOT the act's eventAt: changing eventAt never renumbers. Allocation
-- is a single row-locked upsert inside the act create transaction (see
-- ActsService), never read-then-written, so parallel creates in one
-- series get distinct numbers. Gaps may appear when a numbered create
-- rolls back; that is accepted by design.
--
-- Preflight FIRST, outside the wrapped section, on two grounds: a
-- refused check is the FIRST statement of the migration, so the run
-- stops before any DDL is applied AND the check's own message reaches
-- the operator (inside a wrapped transaction a raised exception is
-- masked as "current transaction is aborted"). The check itself is
-- read-only. If it refuses the upgrade: fix or rename the offending
-- legacy numbers, then recover with `prisma migrate resolve
-- --rolled-back 0105_act_numbering` and re-run `prisma migrate deploy`.
-- No act number is ever changed by this migration.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "acts"
        WHERE "number" ~ '^ACT-[0-9]{4}-[0-9]{6}$'
          AND CAST(substring("number" FROM 5 FOR 4) AS INTEGER) NOT BETWEEN 1000 AND 9999
    ) THEN
        RAISE EXCEPTION
            'act numbering preflight: existing ACT-YYYY-NNNNNN numbers have a year outside 1000..9999; fix or rename those legacy numbers before upgrading'
            USING ERRCODE = '23514';
    END IF;
END
$$;

-- The DDL and the seed run in one explicit transaction, so a failing
-- statement leaves no partial schema behind. There is no CREATE INDEX
-- CONCURRENTLY here, so wrapping is safe.
BEGIN;

CREATE TABLE "act_number_counters" (
    "company_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "last_value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "act_number_counters_pkey" PRIMARY KEY ("company_id", "year"),
    CONSTRAINT "act_number_counters_year_check" CHECK ("year" BETWEEN 1000 AND 9999),
    CONSTRAINT "act_number_counters_last_value_nonneg" CHECK ("last_value" >= 0)
);

ALTER TABLE "act_number_counters"
    ADD CONSTRAINT "act_number_counters_company_id_fkey"
    FOREIGN KEY ("company_id") REFERENCES "companies"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Preflight: seed each series from existing ACT-YYYY-NNNNNN numbers so a
-- newly assigned number can never collide with a legacy one in the same
-- company and year. Numbers in any other shape (A-16, 2026/07, ...) do
-- not belong to a seeded series and are left alone; they keep their
-- manual-number semantics. A seeded MAX of 999999 is legal: the next
-- allocation attempt is refused by the API (series exhausted), never
-- a padded 7-digit number.
INSERT INTO "act_number_counters" ("company_id", "year", "last_value")
SELECT "company_id",
       CAST(substring("number" FROM 5 FOR 4) AS INTEGER) AS "year",
       MAX(CAST(substring("number" FROM 10 FOR 6) AS INTEGER)) AS "last_value"
FROM "acts"
WHERE "number" ~ '^ACT-[0-9]{4}-[0-9]{6}$'
GROUP BY "company_id", "year";

ALTER TABLE "acts"
    ADD COLUMN "number_auto" BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN "create_key" UUID,
    ADD COLUMN "create_payload_hash" TEXT;

ALTER TABLE "acts"
    ADD CONSTRAINT "acts_create_payload_hash_len"
    CHECK ("create_payload_hash" IS NULL OR char_length("create_payload_hash") = 64),
    ADD CONSTRAINT "acts_create_key_pair"
    CHECK (
        ("create_key" IS NULL AND "create_payload_hash" IS NULL)
        OR ("create_key" IS NOT NULL AND "create_payload_hash" IS NOT NULL)
    );

-- Idempotent create: at most one act per company and client key. Legacy
-- rows keep NULL (Postgres unique indexes treat NULLs as distinct, so
-- multiple un-keyed rows stay legal).
CREATE UNIQUE INDEX "acts_company_create_key_uniq" ON "acts"("company_id", "create_key");

COMMIT;
