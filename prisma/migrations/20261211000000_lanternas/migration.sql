ALTER TABLE pier_saves ADD COLUMN "economyVersion" int NOT NULL DEFAULT 1, ADD COLUMN shoes text, ADD COLUMN "rodSkin" text, ADD COLUMN lure text;
ALTER TABLE pier_attempts ADD COLUMN version int NOT NULL DEFAULT 1;
CREATE INDEX pier_attempts_v2_plays ON pier_attempts ("playerId") WHERE version = 2 AND outcome IN ('caught','escaped','empty');
ALTER TABLE bait_operations ADD COLUMN version int NOT NULL DEFAULT 1,
  ADD COLUMN "gemsGranted" int NOT NULL DEFAULT 0;
ALTER TABLE bait_operations DROP CONSTRAINT "bait_operations_playerId_milestone_key",
  DROP CONSTRAINT bait_operations_installation_session_milestone_key;
ALTER TABLE bait_operations ADD UNIQUE ("playerId",milestone,version),
  ADD UNIQUE (installation,session,milestone,version);
CREATE UNIQUE INDEX guest_v2_milestone ON bait_operations (installation,milestone) WHERE version=2 AND kind='guest';
CREATE TABLE pier_guest_wallets (
  installation char(64) PRIMARY KEY, gems integer NOT NULL DEFAULT 0 CHECK (gems>=0),
  plays integer NOT NULL DEFAULT 0, owned text[] NOT NULL DEFAULT '{}',
  outfit text, hat text, shoes text, "rodSkin" text, lure text
);
CREATE TABLE pier_guest_plays (
  installation char(64) NOT NULL REFERENCES pier_guest_wallets(installation) ON DELETE CASCADE,
  "completedAt" timestamptz NOT NULL DEFAULT now(), session uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY(installation,id)
);
