import { Controller, Get, Header } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

type Entry = {
  board: string;
  name: string;
  place: number;
  score: number;
  day: string;
  avatar: string | null;
};

@Controller('pier/rankings')
export class PierRankingsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=60')
  async rankings() {
    const items = await this.db.$queryRaw<Entry[]>`
      WITH photos AS (
        SELECT "playerId", species, rare, MIN("caughtAt")::date AS first_day
        FROM pier_catches GROUP BY "playerId", species, rare
        UNION ALL
        SELECT s."playerId", k/2, k%2=1,
          CASE WHEN f[27+k] ~ '^[0-9]{8}$' THEN to_date(f[27+k], 'YYYYMMDD') END
        FROM pier_saves s
        CROSS JOIN LATERAL (SELECT string_to_array(s.snapshot, '|') AS f) save
        CROSS JOIN generate_series(0,11) k
        WHERE ((CASE WHEN k%2=0 THEN NULLIF(f[16],'') ELSE NULLIF(f[19],'') END)::integer
          & (1 << (k/2))) <> 0
      ), discoveries AS (
        SELECT "playerId", species, rare, MIN(first_day) AS first_day FROM photos
        GROUP BY "playerId", species, rare
      ), records AS (
        SELECT DISTINCT ON ("playerId") "playerId", length, "caughtAt" FROM pier_catches
        ORDER BY "playerId", length DESC, "caughtAt", revision
      ), scores AS (
        SELECT 'catches' AS board, "playerId", COUNT(*)::int AS score, MAX("caughtAt") AS achieved
        FROM pier_catches GROUP BY "playerId"
        UNION ALL SELECT 'album', "playerId", COUNT(*)::int, MAX(first_day)::timestamp
        FROM discoveries GROUP BY "playerId"
        UNION ALL SELECT 'length', "playerId", length, "caughtAt" FROM records
      ), positions AS (
        SELECT *, (row_number() OVER (PARTITION BY board ORDER BY score DESC, achieved ASC NULLS LAST, "playerId"))::int AS place
        FROM scores
      )
      SELECT board, name, avatar, place, score, COALESCE(to_char(achieved,'YYYY-MM-DD'),'') AS day
      FROM positions JOIN players ON players.id=positions."playerId"
      WHERE place<=20 ORDER BY board, place`;
    return { items: items.map((row) => ({ ...row, avatar: publicPortrait(row.avatar) })) };
  }
}

function publicPortrait(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)(googleusercontent\.com|ggpht\.com)$/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}
