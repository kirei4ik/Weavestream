-- ws-2ah.15: optional per-line destination location on act lines.
-- Null on every historical line: an old act keeps reading unchanged and
-- falls back to the act's global destination. ON DELETE RESTRICT keeps the
-- referenced location while a line still points at it.

ALTER TABLE "act_items" ADD COLUMN "destination_id" UUID;

ALTER TABLE "act_items"
    ADD CONSTRAINT "act_items_destination_id_fkey"
        FOREIGN KEY ("destination_id") REFERENCES "assets"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE;

-- Also enforce that a line destination belongs to the line's company.
CREATE OR REPLACE FUNCTION "act_items_same_company"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent_company uuid;
    asset_company uuid;
    destination_company uuid;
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
    IF NEW.destination_id IS NOT NULL THEN
        SELECT company_id INTO destination_company FROM assets WHERE id = NEW.destination_id;
        IF destination_company IS DISTINCT FROM NEW.company_id THEN
            RAISE EXCEPTION 'act item destination is outside the act company'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
