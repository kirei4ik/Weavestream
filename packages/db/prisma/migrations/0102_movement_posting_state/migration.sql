-- Movement journal posting state.
--
-- draft: saved, not applied to the equipment.
-- posted: applied; the row is immutable.
-- cancelled: reserved for a later explicit cancel; immutable like posted.
-- legacy: a movement that existed before this column. Not posted automatically.
--
-- Every other asset keeps NULL. expected_asset_version is the equipment
-- version the draft was checked against.

CREATE TYPE "MovementPostingState" AS ENUM ('draft', 'posted', 'cancelled', 'legacy');

ALTER TABLE "assets"
  ADD COLUMN "posting_state" "MovementPostingState",
  ADD COLUMN "expected_asset_version" INTEGER;

UPDATE "assets" a
   SET "posting_state" = 'legacy'
  FROM "asset_layouts" l
 WHERE l."id" = a."asset_layout_id"
   AND l."slug" = 'movement';

CREATE INDEX "assets_company_id_posting_state_idx"
  ON "assets" ("company_id", "posting_state");
