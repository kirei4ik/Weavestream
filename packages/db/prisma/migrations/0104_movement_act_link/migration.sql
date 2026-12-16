-- Task 11. One act line is the basis of at most one movement.
-- Unlinked lines stay NULL. The link is not copied from the text fields
-- `act` and `basis`. ON DELETE RESTRICT keeps the movement while a line
-- still points at it.

ALTER TABLE "act_items" ADD COLUMN "movement_id" UUID;

CREATE UNIQUE INDEX "act_items_movement_id_uniq" ON "act_items" ("movement_id");

ALTER TABLE "act_items"
    ADD CONSTRAINT "act_items_movement_id_fkey"
        FOREIGN KEY ("movement_id") REFERENCES "assets"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE;
