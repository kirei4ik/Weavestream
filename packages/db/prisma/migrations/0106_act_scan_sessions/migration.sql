-- ws-af2: phone scan sessions against a draft act. The session id is an
-- opaque locator, never a credential; authorization is re-derived from the
-- signed-in user on every endpoint. Only one active session per act:
-- the partial unique index below. An expired-but-active row is flipped to
-- 'revoked' under the parent act lock before the next session is created,
-- so TTL can never wedge an act with a ghost 'active' row.

CREATE TYPE "act_scan_session_status" AS ENUM ('active', 'revoked');

CREATE TABLE "act_scan_sessions" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "act_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "status" "act_scan_session_status" NOT NULL DEFAULT 'active',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "act_scan_sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "act_scan_sessions_company_act_idx" ON "act_scan_sessions"("company_id", "act_id");
CREATE INDEX "act_scan_sessions_company_creator_idx" ON "act_scan_sessions"("company_id", "created_by_user_id");

-- One active session per act. Expiry is a column check, not a status:
-- an expired row stays 'active' here until the next create (or a revoke)
-- flips it under the act lock.
CREATE UNIQUE INDEX "act_scan_sessions_one_active_uniq" ON "act_scan_sessions"("act_id") WHERE "status" = 'active';

ALTER TABLE "act_scan_sessions"
    ADD CONSTRAINT "act_scan_sessions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "act_scan_sessions_act_id_fkey" FOREIGN KEY ("act_id") REFERENCES "acts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "act_scan_sessions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
