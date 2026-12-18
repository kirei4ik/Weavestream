CREATE TABLE inventory_rounds (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE ON UPDATE CASCADE,
  operator_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  location_name TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  started_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP(3)
);
CREATE INDEX inventory_rounds_owner_idx ON inventory_rounds(company_id, operator_id, started_at);
CREATE UNIQUE INDEX inventory_rounds_active_idx ON inventory_rounds(company_id, operator_id)
  WHERE finished_at IS NULL;
