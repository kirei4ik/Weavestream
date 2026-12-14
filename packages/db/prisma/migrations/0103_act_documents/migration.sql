-- Act documents and their equipment lines (task 22).
-- Posting is a later task. Existing migrations are not changed.
-- A referenced asset cannot be deleted (ON DELETE RESTRICT).
-- Every asset reference must belong to the act's company.

CREATE TYPE "act_status" AS ENUM ('draft', 'posted', 'cancelled');

CREATE TABLE "acts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "event_at" TIMESTAMPTZ NOT NULL,
    "kind" TEXT NOT NULL,
    "organization_id" UUID,
    "previous_user_id" UUID,
    "next_user_id" UUID,
    "origin_id" UUID,
    "destination_id" UUID,
    "author_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "act_status" NOT NULL DEFAULT 'draft',
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "acts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "acts_version_positive" CHECK ("version" >= 1),
    CONSTRAINT "acts_number_nonempty" CHECK (char_length(btrim("number")) > 0),
    CONSTRAINT "acts_posted_pair" CHECK (
        ("status" = 'posted' AND "posted_by" IS NOT NULL AND "posted_at" IS NOT NULL)
        OR ("status" <> 'posted' AND "posted_by" IS NULL AND "posted_at" IS NULL)
    )
);

CREATE UNIQUE INDEX "acts_company_number_uniq" ON "acts"("company_id", "number");
CREATE UNIQUE INDEX "acts_company_number_lower_uniq" ON "acts"("company_id", lower("number"));
CREATE INDEX "acts_company_event_idx" ON "acts"("company_id", "event_at");

ALTER TABLE "acts"
    ADD CONSTRAINT "acts_company_id_fkey"
        FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_organization_id_fkey"
        FOREIGN KEY ("organization_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_previous_user_id_fkey"
        FOREIGN KEY ("previous_user_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_next_user_id_fkey"
        FOREIGN KEY ("next_user_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_origin_id_fkey"
        FOREIGN KEY ("origin_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_destination_id_fkey"
        FOREIGN KEY ("destination_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_author_id_fkey"
        FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "acts_posted_by_fkey"
        FOREIGN KEY ("posted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "act_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "act_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "asset_id" UUID NOT NULL,
    "expected_version" INTEGER NOT NULL,

    CONSTRAINT "act_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "act_items_position_positive" CHECK ("position" >= 1),
    CONSTRAINT "act_items_expected_version_nonneg" CHECK ("expected_version" >= 0)
);

CREATE UNIQUE INDEX "act_items_act_asset_uniq" ON "act_items"("act_id", "asset_id");
CREATE UNIQUE INDEX "act_items_act_position_uniq" ON "act_items"("act_id", "position");
CREATE INDEX "act_items_company_asset_idx" ON "act_items"("company_id", "asset_id");

ALTER TABLE "act_items"
    ADD CONSTRAINT "act_items_company_id_fkey"
        FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "act_items_act_id_fkey"
        FOREIGN KEY ("act_id") REFERENCES "acts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "act_items_asset_id_fkey"
        FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION "acts_refs_same_company"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ref_company uuid;
BEGIN
    IF NEW.organization_id IS NOT NULL THEN
        SELECT company_id INTO ref_company FROM assets WHERE id = NEW.organization_id;
        IF ref_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act reference organization_id is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    IF NEW.previous_user_id IS NOT NULL THEN
        SELECT company_id INTO ref_company FROM assets WHERE id = NEW.previous_user_id;
        IF ref_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act reference previous_user_id is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    IF NEW.next_user_id IS NOT NULL THEN
        SELECT company_id INTO ref_company FROM assets WHERE id = NEW.next_user_id;
        IF ref_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act reference next_user_id is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    IF NEW.origin_id IS NOT NULL THEN
        SELECT company_id INTO ref_company FROM assets WHERE id = NEW.origin_id;
        IF ref_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act reference origin_id is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    IF NEW.destination_id IS NOT NULL THEN
        SELECT company_id INTO ref_company FROM assets WHERE id = NEW.destination_id;
        IF ref_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act reference destination_id is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "acts_refs_same_company"
    BEFORE INSERT OR UPDATE ON "acts"
    FOR EACH ROW EXECUTE FUNCTION "acts_refs_same_company"();

CREATE OR REPLACE FUNCTION "act_items_same_company"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent_company uuid;
    asset_company uuid;
BEGIN
    SELECT company_id INTO parent_company FROM acts WHERE id = NEW.act_id;
    IF parent_company IS DISTINCT FROM NEW.company_id THEN
        RAISE EXCEPTION 'act item company does not match the act company'
            USING ERRCODE = '23514';
    END IF;
    SELECT company_id INTO asset_company FROM assets WHERE id = NEW.asset_id;
    IF asset_company IS DISTINCT FROM NEW.company_id THEN
        RAISE EXCEPTION 'act item asset is outside the act company'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "act_items_same_company"
    BEFORE INSERT OR UPDATE ON "act_items"
    FOR EACH ROW EXECUTE FUNCTION "act_items_same_company"();
