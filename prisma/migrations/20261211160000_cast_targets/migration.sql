ALTER TABLE pier_attempts
  ADD COLUMN "aimX" double precision,
  ADD COLUMN "aimZ" double precision,
  ADD COLUMN "fishStation" integer,
  ADD COLUMN "noticedAt" timestamptz;
