import { gemOffer, reserveGemAd } from './gem-offers';
import {
  BadRequestException,
  HttpException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  type CastDto,
  type NoticeDto,
  type FinishDto,
  type ActionDto,
  type WardrobeDto,
  wardrobePrices,
  gearSlot,
} from './pier.dto';

import {
  FishingProgress,
  nightAt,
  skyAt,
  specimen,
  type Specimen,
  type Outcome,
} from './fishing-progress';
import { randomInt } from 'node:crypto';
type Attempt = Omit<Specimen, 'id'> & {
  id: string;
  fishId: string | null;
  canLand: boolean;
  aimX: number | null;
  aimZ: number | null;
  fishStation: number | null;
  noticedAt: Date | null;
  outcome: Outcome | null;
  finishKey: string | null;
  passAvailable: boolean;
  newRecord: boolean;
};
const publicFields = { id: true, name: true, avatar: true } as const;

@Injectable()
export class PierService {
  constructor(private readonly db: PrismaService) {}

  private async load(tx: Prisma.TransactionClient, id: string, v2: boolean) {
    await tx.$executeRaw`INSERT INTO pier_saves ("playerId") VALUES (${id}::uuid) ON CONFLICT DO NOTHING`;
    const [locked] = await tx.$queryRaw<
      { economyVersion: number; bonusBait: number }[]
    >`SELECT "economyVersion", "bonusBait" FROM pier_saves WHERE "playerId"=${id}::uuid FOR UPDATE`;
    if (locked.economyVersion === 2 && !v2)
      throw new HttpException('Update My Little Pier to continue this save', 426);
    if (v2 && locked.economyVersion === 1) {
      const refund = Math.ceil(locked.bonusBait / 3);
      if (refund) await tx.user.update({ where: { id }, data: { gems: { increment: refund } } });
      await tx.pierSave.update({
        where: { playerId: id },
        data: { economyVersion: 2, bonusBait: 0, bait: 0 },
      });
    }
    await tx.$executeRaw`UPDATE pier_saves SET bait=CASE WHEN "economyVersion"=1 THEN 12 ELSE 0 END, day=(statement_timestamp() AT TIME ZONE 'UTC')::date
      WHERE "playerId"=${id}::uuid AND day < (statement_timestamp() AT TIME ZONE 'UTC')::date`;
    await tx.$executeRaw`INSERT INTO pier_activity_days ("playerId",day)
      VALUES (${id}::uuid,(statement_timestamp() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING`;
    return tx.pierSave.findUniqueOrThrow({ where: { playerId: id } });
  }

  async state(id: string, v2 = false) {
    return this.db.$transaction(async (tx) => {
      const save = await this.load(tx, id, v2);
      const profile = await tx.user.findUniqueOrThrow({
        where: { id },
        select: { ...publicFields, coins: true, gems: true },
      });
      const used = await tx.baitOperation.count({
        where: { playerId: id, kind: 'ad', day: save.day },
      });
      return {
        ...save,
        ...profile,
        bait: save.bait + save.bonusBait,
        adSlots: Math.max(0, (v2 ? 4 : 3) - used),
        day: save.day.toISOString().slice(0, 10),
      };
    });
  }

  private async putFish(tx: Prisma.TransactionClient, player: string, fish: Specimen[]) {
    const values = fish.map(
      (f) =>
        Prisma.sql`(${player}::uuid,${f.id}::uuid,${f.station},${f.species},${f.slot},${f.rare},${f.percentile},${f.length},${f.grams})`,
    );
    await tx.$executeRaw`INSERT INTO pier_schools ("playerId",id,station,species,slot,rare,percentile,length,grams)
      VALUES ${Prisma.join(values)}`;
  }

  private async expire(tx: Prisma.TransactionClient, id: string) {
    await tx.$executeRaw`UPDATE pier_attempts SET outcome='expired',"closedAt"=now()
      WHERE "playerId"=${id}::uuid AND outcome IS NULL AND GREATEST("openedAt","noticedAt") <= now()-interval '3 minutes'`;
  }

  async school(id: string, v2 = false) {
    return this.db.$transaction(async (tx) => {
      const save = await this.load(tx, id, v2),
        progress = new FishingProgress(save.snapshot);
      await this.expire(tx, id);
      let rows = await tx.$queryRaw<
        Specimen[]
      >`SELECT * FROM pier_schools WHERE "playerId"=${id}::uuid ORDER BY station,species,slot`;
      const roster =
        progress.island === 1
          ? [
              [3, 6, 3, 0],
              [4, 7, 3, 0],
              [4, 8, 3, 0],
              [5, 9, 3, 0],
              [5, 10, 3, 0],
            ]
          : [
              [0, 0, 4, 0],
              [0, 2, 1, 2],
              [1, 1, 3, 2],
              [1, 3, 1, 0],
              [2, 4, 3, 2],
              [2, 5, 1, 0],
            ];
      const additions: Specimen[] = [];
      for (const [station, species, residents, visitors] of roster) {
        if (rows.some((f) => f.station === station && f.species === species)) continue;
        const count = residents + (visitors && randomInt(2) ? visitors : 0);
        for (let slot = 0; slot < count; slot++)
          additions.push(specimen(species, slot, station, save.lure));
      }
      if (additions.length) {
        await this.putFish(tx, id, additions);
        rows = rows.concat(additions);
      }
      const now = new Date(),
        night = nightAt(now);
      const active = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM pier_attempts WHERE "playerId"=${id}::uuid AND outcome IS NULL`;
      return {
        night,
        sky: skyAt(now),
        serverTime: now.toISOString(),
        revision: save.revision,
        active: active[0]?.id,
        items: rows.filter(
          (f) => progress.unlocked(f.station) && this.available(f, progress, night, skyAt(now)),
        ),
      };
    });
  }

  private available(
    fish: Pick<Specimen, 'species' | 'station'>,
    p: FishingProgress,
    night: boolean,
    sky: number,
  ) {
    if (fish.species === 8) return night || sky === 1;
    if (fish.species === 10) return !night && sky !== 1;
    if (fish.species === 3 || fish.species === 5)
      return (fish.species === 5) === night && p.pass(fish.station) >= 3;
    return true;
  }

  private async castTarget(
    tx: Prisma.TransactionClient,
    owner: string,
    progress: FishingProgress,
    station: number,
    fishId: string,
    aim: number[] | undefined,
    fishAt: number[] | undefined,
    now: Date,
  ) {
    const fish = await tx.pierSwimmer.findFirst({ where: { playerId: owner, id: fishId } });
    if (
      !fish ||
      !progress.unlocked(fish.station) ||
      !this.available(fish, progress, nightAt(now), skyAt(now))
    )
      throw new ConflictException('Reload school');
    if (aim && fishAt) {
      const tolerance = 0.001;
      if (
        Math.hypot(fishAt[0], fishAt[1]) > progress.rodRange + tolerance ||
        Math.hypot(fishAt[0] - aim[0], fishAt[1] - aim[1]) > 0.88 + tolerance
      )
        throw new ConflictException('Swimmer outside cast reach');
    } else if (aim || fishAt || fish.station !== station)
      throw new ConflictException('Missing cast position');
    if (!progress.hasRoom(fish.percentile)) throw new ConflictException('Basket full');
    return fish;
  }

  async notice(id: string, dto: NoticeDto, v2: boolean) {
    if (!v2) throw new ConflictException('Update required');
    return this.db.$transaction(async (tx) => {
      const save = await this.load(tx, id, true);
      const p = new FishingProgress(save.snapshot);
      await this.expire(tx, id);
      const where = { playerId_id: { playerId: id, id: dto.attempt } };
      const attempt = await tx.pierAttempt.findUnique({ where });
      if (
        !attempt ||
        attempt.outcome ||
        attempt.aimX === null ||
        attempt.aimZ === null ||
        attempt.station !== p.activeStation
      )
        throw new ConflictException('Cast unavailable');
      if (attempt.fishId) {
        if (attempt.fishId !== dto.fishId) throw new ConflictException('Fish already reserved');
        return { fishId: attempt.fishId };
      }
      const now = new Date();
      const fish = await this.castTarget(
        tx,
        id,
        p,
        attempt.station,
        dto.fishId,
        [attempt.aimX, attempt.aimZ],
        dto.fishAt,
        now,
      );
      await tx.pierAttempt.update({
        where,
        data: {
          fishId: fish.id,
          fishStation: fish.station,
          noticedAt: now,
          species: fish.species,
          rare: fish.rare,
          percentile: fish.percentile,
          length: fish.length,
          grams: fish.grams,
          passAvailable: attempt.station === 1 ? !nightAt(now) : nightAt(now),
        },
      });
      return { fishId: fish.id };
    });
  }

  async cast(id: string, dto: CastDto, v2 = false) {
    return this.db
      .$transaction(async (tx) => {
        const state = await this.load(tx, id, v2),
          p = new FishingProgress(state.snapshot);
        await this.expire(tx, id);
        const [prior] = await tx.$queryRaw<
          Attempt[]
        >`SELECT * FROM pier_attempts WHERE "playerId"=${id}::uuid AND id=${dto.key}::uuid`;
        if (prior) {
          if (
            prior.station !== dto.station ||
            (prior.noticedAt ? null : prior.fishId) !== (dto.fishId ?? null) ||
            prior.aimX !== (dto.aim?.[0] ?? null) ||
            prior.aimZ !== (dto.aim?.[1] ?? null)
          )
            throw new ConflictException('Cast key already used');
          Logger.log({ event: 'pier.cast.replay', player: id, attempt: prior.id });
          return { id: prior.id, outcome: prior.outcome, bait: state.bait + state.bonusBait };
        }
        const [open] = await tx.$queryRaw<
          Attempt[]
        >`SELECT id FROM pier_attempts WHERE "playerId"=${id}::uuid AND outcome IS NULL`;
        if (!v2 && !state.bait && !state.bonusBait)
          throw new ConflictException({ code: 'OUT_OF_BAIT', message: 'Out of bait' });
        if (open || !p.unlocked(dto.station) || (v2 && dto.station !== p.activeStation))
          throw new ConflictException('Cast unavailable');
        const now = new Date();
        const night = nightAt(now);
        if (dto.aim && (!v2 || Math.hypot(...dto.aim) > p.rodRange + 0.001))
          throw new ConflictException('Float outside rod reach');
        if (!dto.fishId && dto.fishAt) throw new ConflictException('Missing swimmer');
        const fish = dto.fishId
          ? await this.castTarget(tx, id, p, dto.station, dto.fishId, dto.aim, dto.fishAt, now)
          : null;
        if (!p.hasRoom(fish?.percentile ?? 0)) throw new ConflictException('Basket full');
        await tx.pierAttempt.create({
          data: {
            playerId: id,
            id: dto.key,
            station: dto.station,
            aimX: dto.aim?.[0],
            aimZ: dto.aim?.[1],
            fishId: fish?.id,
            fishStation: fish?.station,
            species: fish?.species,
            rare: fish?.rare,
            percentile: fish?.percentile,
            length: fish?.length,
            grams: fish?.grams,
            passAvailable: dto.station === 1 ? !night : night,
            version: v2 ? 2 : 1,
          },
        });
        if (!v2)
          await tx.pierSave.update({
            where: { playerId: id },
            data: state.bait ? { bait: { decrement: 1 } } : { bonusBait: { decrement: 1 } },
          });
        return {
          id: dto.key,
          outcome: null,
          bait: v2 ? 0 : state.bait + state.bonusBait - 1,
          opened: true,
        };
      })
      .then((result) => {
        if ('opened' in result)
          Logger.log({ event: 'pier.cast.opened', player: id, attempt: dto.key, fish: dto.fishId });
        return result;
      });
  }

  async finish(id: string, dto: FinishDto, v2 = false) {
    return this.db
      .$transaction(async (tx) => {
        const state = await this.load(tx, id, v2),
          p = new FishingProgress(state.snapshot);
        await this.expire(tx, id);
        const [a] = await tx.$queryRaw<
          Attempt[]
        >`SELECT *, clock_timestamp() >= GREATEST("openedAt","noticedAt") + interval '3.2 seconds' AS "canLand" FROM pier_attempts WHERE "playerId"=${id}::uuid AND id=${dto.attempt}::uuid`;
        if (!a) throw new NotFoundException();
        const outcome: Outcome = dto.outcome;
        let record = false;
        if (a.outcome) {
          if (a.outcome === 'expired') return { outcome: a.outcome, newRecord: false, offer: 0 };
          if (a.finishKey !== dto.key || a.outcome !== outcome) {
            Logger.warn({ event: 'pier.finish.duplicate_rejected', player: id, attempt: a.id });
            throw new ConflictException('Attempt already closed');
          }
          Logger.log({ event: 'pier.finish.replay', player: id, attempt: a.id });
          return {
            outcome: a.outcome,
            newRecord: a.newRecord,
            offer: !v2 && a.outcome === 'caught' ? await this.adOffer(tx, id, state.day) : 0,
          };
        }
        const now = new Date();
        if (outcome === 'caught') {
          if (!a.fishId || !a.canLand || !p.hasRoom(a.percentile))
            throw new ConflictException('Invalid catch');
          const [f] = await tx.$queryRaw<
            Specimen[]
          >`SELECT * FROM pier_schools WHERE "playerId"=${id}::uuid AND id=${a.fishId}::uuid`;
          if (!f) throw new ConflictException('Specimen gone');
          const best = await tx.pierCatch.aggregate({
            where: { playerId: id, species: f.species },
            _max: { length: true },
          });
          record = f.length > (best._max.length ?? 0);
          p.catch(f, now);
          await tx.pierCatch.create({
            data: {
              playerId: id,
              revision: state.revision + 1,
              species: f.species,
              rare: f.rare,
              length: f.length,
              grams: f.grams,
              size: ['S', 'M', 'L', 'XL'][Math.floor(f.percentile / 250)],
            },
          });
          await tx.$executeRaw`DELETE FROM pier_schools WHERE id=${f.id}::uuid`;
          await this.putFish(tx, id, [specimen(f.species, f.slot, f.station, state.lure)]);
        }
        const habitat = a.fishStation ?? a.station;
        const passingFish = a.species === 3 || a.species === 5;
        const caught = outcome === 'caught';
        p.advance(a.station, caught, passingFish && habitat === a.station, a.passAvailable);
        if (passingFish && habitat !== a.station) p.advance(habitat, caught, true, true);
        await tx.pierSave.update({
          where: { playerId: id },
          data: { snapshot: p.encode(), revision: { increment: 1 }, mutation: dto.key },
        });
        await tx.$executeRaw`UPDATE pier_attempts SET outcome=${outcome},"closedAt"=now(),"finishKey"=${dto.key}::uuid,"newRecord"=${record}
        WHERE "playerId"=${id}::uuid AND id=${a.id}::uuid`;
        return {
          outcome,
          newRecord: record,
          offer: v2
            ? outcome === 'abandoned'
              ? 0
              : (await gemOffer(tx, { playerId: id }, true)).milestone
            : outcome === 'caught'
              ? await this.adOffer(tx, id, state.day)
              : 0,
          closed: true,
        };
      })
      .then((result) => {
        if ('closed' in result)
          Logger.log({
            event: 'pier.finish',
            player: id,
            attempt: dto.attempt,
            outcome: result.outcome,
          });
        return result;
      });
  }

  async action(id: string, dto: ActionDto, v2 = false) {
    return this.db.$transaction(async (tx) => {
      const state = await this.load(tx, id, v2);
      if (state.mutation === dto.key) return { revision: state.revision };
      await this.expire(tx, id);
      const [active] = await tx.$queryRaw<
        Attempt[]
      >`SELECT id FROM pier_attempts WHERE "playerId"=${id}::uuid AND outcome IS NULL`;
      if (active || state.revision !== dto.revision) throw new ConflictException('Reload progress');
      const p = new FishingProgress(state.snapshot);
      if (!v2 && (dto.action.startsWith('sail') || dto.action.startsWith('lantern')))
        throw new ConflictException('Update required');
      p.act(dto.action, new Date());
      return tx.pierSave.update({
        where: { playerId: id },
        data: { snapshot: p.encode(), mutation: dto.key, revision: { increment: 1 } },
        select: { revision: true },
      });
    });
  }

  async baitReceipt(id: string, key: string, v2 = false) {
    const ticket = await this.db.baitOperation.findFirst({
      where: { id: key, playerId: id, kind: 'ad' },
      select: { baitGranted: true, gemsGranted: true, transactionId: true },
    });
    return v2
      ? {
          granted: !!(ticket?.baitGranted || ticket?.gemsGranted),
          closed: !!ticket?.transactionId,
          baitGranted: ticket?.baitGranted ?? 0,
          gemsGranted: ticket?.gemsGranted ?? 0,
        }
      : { granted: !!ticket?.baitGranted, baitGranted: ticket?.baitGranted ?? 0 };
  }

  async baitOffer(id: string, v2 = false, timed = false) {
    return this.db.$transaction(async (tx) => {
      const save = await this.load(tx, id, v2);
      const used = await tx.baitOperation.count({
        where: { playerId: id, kind: 'ad', day: save.day },
      });
      if (v2) return gemOffer(tx, { playerId: id }, false, timed);
      return {
        slots: Math.max(0, 3 - used),
        milestone: await this.adOffer(tx, id, save.day, true),
      };
    });
  }

  private async adOffer(
    tx: Prisma.TransactionClient,
    id: string,
    day: Date,
    includeSkipped = false,
  ) {
    const count = await tx.pierCatch.count({ where: { playerId: id } });
    const milestone = includeSkipped ? count - (count % 5) : count;
    if (!milestone || milestone % 5) return 0;
    const used = await tx.baitOperation.count({ where: { playerId: id, kind: 'ad', day } });
    if (used >= 3) return 0;
    const opened = await tx.baitOperation.findUnique({
      where: { playerId_milestone_version: { playerId: id, milestone, version: 1 } },
    });
    return opened ? 0 : milestone;
  }

  async baitOperation(
    id: string,
    key: string,
    kind: 'ad' | 'purchase',
    milestone?: number,
    v2 = false,
    timed = false,
  ) {
    return this.db.$transaction(async (tx) => {
      const state = await this.load(tx, id, v2);
      if (v2 && kind === 'ad')
        return reserveGemAd(tx, { playerId: id }, key, milestone!, undefined, timed);
      const prior = await tx.baitOperation.findUnique({ where: { id: key } });
      if (prior) {
        if (
          prior.playerId !== id ||
          prior.kind !== kind ||
          (kind === 'ad' && prior.milestone !== milestone)
        )
          throw new ConflictException('Operation already used');
        return { ticket: key };
      }
      if (v2) throw new ConflictException('Bait is permanent equipment');
      if (kind === 'ad') {
        const count = await tx.pierCatch.count({ where: { playerId: id } });
        if (!milestone || milestone % 5 !== 0 || milestone !== Math.floor(count / 5) * 5)
          throw new ConflictException('No offer available');
        const used = await tx.baitOperation.count({
          where: { playerId: id, kind, day: state.day },
        });
        if (
          used >= 3 ||
          (await tx.baitOperation.findUnique({
            where: { playerId_milestone_version: { playerId: id, milestone, version: 1 } },
          }))
        )
          throw new ConflictException('Offer already used');
      } else {
        const paid = await tx.user.updateMany({
          where: { id, gems: { gte: 1 } },
          data: { gems: { decrement: 1 } },
        });
        if (!paid.count) throw new ConflictException('Not enough gems');
        await tx.pierSave.update({
          where: { playerId: id },
          data: { bonusBait: { increment: 3 } },
        });
      }
      await tx.baitOperation.create({
        data: { id: key, playerId: id, day: state.day, kind, milestone },
      });
      return { ticket: key };
    });
  }

  async wardrobe(id: string, { item, action }: WardrobeDto, v2 = false) {
    return this.db.$transaction(async (tx) => {
      const save = await this.load(tx, id, v2);
      if (!v2 && !['hat', 'shirt', 'overalls'].includes(item))
        throw new ConflictException('Update required');
      const slot = gearSlot(item);
      if (action === 'buy' && !save.owned.includes(item)) {
        const gems = wardrobePrices[item];
        const paid = await tx.user.updateMany({
          where: { id, gems: { gte: gems } },
          data: { gems: { decrement: gems } },
        });
        if (!paid.count) throw new ConflictException('Not enough gems');
        await tx.pierSave.update({
          where: { playerId: id },
          data: { owned: { push: item } },
        });
      } else if (action !== 'buy') {
        if (!save.owned.includes(item)) throw new ConflictException('Item not owned');
        if (action === 'equip' || save[slot] === item)
          await tx.pierSave.update({
            where: { playerId: id },
            data: { [slot]: action === 'equip' ? item : null },
          });
      }
      const wardrobe = await tx.pierSave.findUniqueOrThrow({
        where: { playerId: id },
        select: { owned: true, outfit: true, hat: true, shoes: true, rodSkin: true, lure: true },
      });
      const wallet = await tx.user.findUniqueOrThrow({ where: { id }, select: { gems: true } });
      return { ...wardrobe, ...wallet };
    });
  }

  async refill() {
    const start = Date.now();
    try {
      return await this.db
        .$transaction(async (tx) => {
          const updated =
            await tx.$executeRaw`UPDATE pier_saves SET bait=12, day=(statement_timestamp() AT TIME ZONE 'UTC')::date
      WHERE "economyVersion"=1 AND day < (statement_timestamp() AT TIME ZONE 'UTC')::date`;
          const duration = Date.now() - start;
          await tx.$executeRaw`INSERT INTO pier_refills (accounts,duration_ms) VALUES (${updated},${duration})`;
          return { updated };
        })
        .then((result) => {
          Logger.log({
            event: 'bait.refill',
            utc: new Date().toISOString(),
            result: 'success',
            accounts: result.updated,
            durationMs: Date.now() - start,
          });
          return result;
        });
    } catch (error) {
      Logger.error({
        event: 'bait.refill',
        utc: new Date().toISOString(),
        result: 'failure',
        accounts: 0,
        durationMs: Date.now() - start,
      });
      throw error;
    }
  }

  async history(id: string, before: number) {
    return {
      items: await this.db.pierCatch.findMany({
        where: { playerId: id, revision: { lt: before } },
        orderBy: { revision: 'desc' },
        take: 50,
        select: {
          revision: true,
          species: true,
          rare: true,
          length: true,
          grams: true,
          size: true,
          caughtAt: true,
        },
      }),
    };
  }
  async stats(id: string) {
    const [total, variants, days, biggest] = await Promise.all([
      this.db.pierCatch.count({ where: { playerId: id } }),
      this.db.pierCatch.groupBy({ by: ['species', 'rare'], where: { playerId: id } }),
      this.db.pierActivityDay.count({ where: { playerId: id } }),
      this.db.pierCatch.findFirst({
        where: { playerId: id },
        orderBy: [{ length: 'desc' }, { grams: 'desc' }],
        select: { length: true, species: true },
      }),
    ]);
    return {
      total,
      species: new Set(variants.map((v) => v.species)).size,
      album: variants.length,
      days,
      largest: biggest?.length ?? 0,
      kind: biggest?.species ?? 0,
    };
  }
  async search(id: string, q: string) {
    const name = typeof q === 'string' ? q.trim().toLowerCase() : '';
    if (name.length < 2 || name.length > 32)
      throw new BadRequestException('Use 2 to 32 characters');
    const prefix = name.replace(/[\\%_]/g, '\\$&') + '%';
    return {
      items: await this.db
        .$queryRaw`SELECT id,name,avatar FROM players WHERE id <>${id}::uuid AND lower(name) LIKE ${prefix} ORDER BY lower(name),id LIMIT 30`,
    };
  }
  async friends(id: string) {
    const rows = await this.db.friendship.findMany({
      where: { OR: [{ low: id }, { high: id }] },
      include: { first: { select: publicFields }, second: { select: publicFields } },
      orderBy: [{ low: 'asc' }, { high: 'asc' }],
    });
    return {
      items: rows.map((row) => ({
        ...(row.low === id ? row.second : row.first),
        status: row.accepted ? 'friend' : row.sender === id ? 'sent' : 'received',
      })),
    };
  }
  async friend(id: string, other: string, action: string) {
    other = other.toLowerCase();
    if (id === other) throw new BadRequestException('Choose another player');
    const [low, high] = [id, other].sort();
    if (action === 'send') {
      try {
        await this.db.friendship.create({ data: { low, high, sender: id } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2002') throw new ConflictException('Request already exists');
          if (error.code === 'P2003') throw new NotFoundException();
        }
        throw error;
      }
    } else {
      const where = { low, high, sender: other, accepted: false };
      const result =
        action === 'accept'
          ? await this.db.friendship.updateMany({ where, data: { accepted: true } })
          : await this.db.friendship.deleteMany({ where });
      if (result.count !== 1) throw new NotFoundException('No incoming request');
    }
    return { ok: true };
  }
}
