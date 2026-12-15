import { dailyLimit, gemOffer, gemReward, reserveGemAd, todayUtc } from '../pier/gem-offers';
import { gearSlot, wardrobePrices, WardrobeDto } from '../pier/pier.dto';
import { ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdmobSsvVerifier } from './admob-ssv.verifier';

/** Coins credited per verified rewarded-ad view. Server-authoritative. */
export const REWARD_COINS = 5;

const guestFields = {
  gems: true,
  owned: true,
  outfit: true,
  hat: true,
  shoes: true,
  rodSkin: true,
  lure: true,
} as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GrantStatus =
  | 'granted'
  | 'duplicate'
  | 'unknown_user'
  | 'unknown_ad_unit'
  | 'unknown_ticket'
  | 'daily_limit';

export interface GrantResult {
  status: GrantStatus;
}

@Injectable()
export class RewardsService {
  private readonly logger = new Logger(RewardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly verifier: AdmobSsvVerifier,
    private readonly config: ConfigService,
  ) {}

  private installation(token?: string) {
    if (!token || !/^Installation [a-f0-9]{64}$/.test(token))
      throw new UnauthorizedException('Missing installation credential');
    return createHash('sha256').update(token).digest('hex');
  }

  private async lockGuest(tx: Prisma.TransactionClient, installation: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${installation},0))`;
    return tx.pierGuestWallet.upsert({
      where: { installation },
      create: { installation },
      update: {},
    });
  }

  async guestPlay(token: string, key: string, session: string) {
    const installation = this.installation(token);
    return this.prisma.$transaction(async (tx) => {
      const wallet = await this.lockGuest(tx, installation);
      const inserted = await tx.pierGuestPlay.createMany({
        data: [{ installation, id: key, session }],
        skipDuplicates: true,
      });
      if (inserted.count)
        await tx.pierGuestWallet.update({
          where: { installation },
          data: { plays: { increment: 1 } },
        });
      const offer = await gemOffer(tx, { installation }, true);
      return { ...offer, milestone: inserted.count ? offer.milestone : 0, gems: wallet.gems };
    });
  }

  async guestWardrobe(token: string, { item, action }: WardrobeDto) {
    const installation = this.installation(token);
    return this.prisma.$transaction(async (tx) => {
      const wallet = await this.lockGuest(tx, installation);
      const slot = gearSlot(item),
        cost = wardrobePrices[item];
      if (action === 'buy' && !wallet.owned.includes(item)) {
        if (wallet.gems < cost) throw new ConflictException('Not enough gems');
        await tx.pierGuestWallet.update({
          where: { installation },
          data: { gems: { decrement: cost }, owned: { push: item } },
        });
      } else if (action !== 'buy') {
        if (!wallet.owned.includes(item)) throw new ConflictException('Item not owned');
        if (action === 'equip' || wallet[slot] === item)
          await tx.pierGuestWallet.update({
            where: { installation },
            data: { [slot]: action === 'equip' ? item : null },
          });
      }
      return tx.pierGuestWallet.findUniqueOrThrow({ where: { installation }, select: guestFields });
    });
  }

  async guestAvailability(token?: string, v2 = false, timed = false) {
    const installation = this.installation(token);
    if (v2)
      return this.prisma.$transaction(async (tx) => {
        await this.lockGuest(tx, installation);
        const wallet = await tx.pierGuestWallet.findUniqueOrThrow({
          where: { installation },
          select: guestFields,
        });
        return { ...(await gemOffer(tx, { installation }, false, timed)), ...wallet };
      });
    const day = new Date(new Date().toISOString().slice(0, 10));
    const used = await this.prisma.baitOperation.count({ where: { installation, day } });
    return { slots: Math.max(0, 3 - used) };
  }

  async guestOffer(token: string, session: string, milestone: number, v2 = false, timed = false) {
    if (v2) return this.guestAvailability(token, true, timed);
    const { slots } = await this.guestAvailability(token);
    if (!slots || milestone < 5 || milestone > 2147483647 || milestone % 5)
      return { milestone: 0, slots };
    const used = await this.prisma.baitOperation.findFirst({
      where: { installation: this.installation(token), session, milestone },
    });
    return { milestone: used ? 0 : milestone, slots };
  }

  async guestTicket(
    token: string,
    key: string,
    session: string,
    milestone: number,
    v2 = false,
    timed = false,
  ) {
    const installation = this.installation(token);
    if (v2)
      return this.prisma.$transaction(async (tx) => {
        await this.lockGuest(tx, installation);
        return reserveGemAd(tx, { installation }, key, milestone, session, timed);
      });
    if (milestone % 5) throw new ConflictException('No offer available');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${installation},0))`;
      const day = new Date(new Date().toISOString().slice(0, 10));
      const prior = await tx.baitOperation.findUnique({ where: { id: key } });
      if (
        prior?.installation === installation &&
        prior.version === 1 &&
        prior.session === session &&
        prior.milestone === milestone
      )
        return { ticket: key };
      if (
        prior ||
        (await tx.baitOperation.count({ where: { installation, day } })) >= 3 ||
        (await tx.baitOperation.findFirst({ where: { installation, session, milestone } }))
      )
        throw new ConflictException('Offer already used');
      await tx.baitOperation.create({
        data: { id: key, kind: 'guest', installation, session, day, milestone },
      });
      return { ticket: key };
    });
  }

  async guestStatus(token: string, key: string, v2 = false) {
    const installation = this.installation(token);
    const ticket = await this.prisma.baitOperation.findFirst({ where: { id: key, installation } });
    if (v2) {
      const wallet = await this.prisma.pierGuestWallet.findUnique({
        where: { installation },
        select: { gems: true },
      });
      return {
        granted: !!(ticket?.gemsGranted || ticket?.baitGranted),
        closed: !!ticket?.transactionId,
        gemsGranted: ticket?.gemsGranted ?? 0,
        baitGranted: ticket?.baitGranted ?? 0,
        gems: wallet?.gems ?? 0,
      };
    }
    return { granted: !!ticket?.transactionId, baitGranted: ticket?.baitGranted ?? 0 };
  }

  /**
   * Verifies an AdMob rewarded SSV callback and, if valid, credits the player
   * with `REWARD_COINS`. Idempotent per AdMob `transaction_id`: a replayed or
   * retried callback is a no-op. `rawQuery` MUST be the callback's raw query
   * string (no leading `?`) so the signature is checked over the exact bytes
   * AdMob signed.
   *
   * Throws `UnauthorizedException` (via the verifier) when the signature is
   * invalid. Returns a status describing the outcome for logging.
   */
  async grantFromSsv(rawQuery: string): Promise<GrantResult> {
    await this.verifier.verify(rawQuery);

    const params = new URLSearchParams(rawQuery);
    const userId = params.get('user_id') ?? '';
    const transactionId = params.get('transaction_id') ?? '';

    if (!UUID_RE.test(userId) || !transactionId) {
      // Signed by AdMob but not addressable to a player — nothing to grant.
      this.logger.warn(
        `AdMob SSV callback has no usable user_id/transaction_id (txn=${transactionId || 'none'})`,
      );
      return { status: 'unknown_user' };
    }

    // This rewarded unit belongs to My Little Pier. AdMob signs both player and ticket.
    if (params.get('ad_unit') === '2697891384') {
      const custom = params.get('custom_data') ?? '';
      const guest = custom.startsWith('guest.');
      const ticket = guest ? custom.slice(6) : custom;
      if (guest && userId !== ticket) return { status: 'unknown_ticket' };
      if (!UUID_RE.test(ticket)) return { status: 'unknown_ticket' };
      try {
        return await this.prisma.$transaction(async (tx) => {
          const owner = guest
            ? { id: ticket, kind: 'guest' }
            : { id: ticket, kind: 'ad', playerId: userId };
          const prior = await tx.baitOperation.findFirst({ where: owner });
          if (!prior) return { status: 'unknown_ticket' };
          let paysGems = prior.version === 2;
          if (!guest) {
            const [save] = await tx.$queryRaw<
              { economyVersion: number }[]
            >`SELECT "economyVersion" FROM pier_saves WHERE "playerId"=${userId}::uuid FOR UPDATE`;
            paysGems ||= save?.economyVersion === 2;
          } else if (paysGems) {
            await this.lockGuest(tx, prior.installation!);
          }
          const viewDay = todayUtc(this.parseTimestamp(params.get('timestamp')));
          const identity = guest ? { installation: prior.installation! } : { playerId: userId };
          if (paysGems && viewDay < prior.day) return { status: 'unknown_ticket' };
          const used = paysGems
            ? await tx.baitOperation.count({
                where: { ...identity, day: viewDay, gemsGranted: { gt: 0 } },
              })
            : 0;
          const grantsGems = paysGems && used < dailyLimit;
          const reserved = await tx.baitOperation.updateMany({
            where: { ...owner, transactionId: null },
            data: {
              transactionId,
              gemsGranted: grantsGems ? gemReward : 0,
              day: grantsGems ? viewDay : prior.day,
              baitGranted: paysGems ? 0 : 5,
            },
          });
          if (!reserved.count) {
            const current = await tx.baitOperation.findUnique({ where: { id: ticket } });
            return {
              status: current?.transactionId === transactionId ? 'duplicate' : 'unknown_ticket',
            };
          }
          if (paysGems && !grantsGems) return { status: 'daily_limit' };
          if (paysGems && guest) {
            await tx.pierGuestWallet.update({
              where: { installation: prior.installation! },
              data: { gems: { increment: gemReward } },
            });
          } else if (paysGems) {
            await tx.user.update({
              where: { id: userId },
              data: { gems: { increment: gemReward } },
            });
          } else if (!guest) {
            await tx.pierSave.update({
              where: { playerId: userId },
              data: { bonusBait: { increment: 5 } },
            });
          }
          return { status: 'granted' };
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
          return { status: 'duplicate' };
        throw err;
      }
    }

    const units = this.config.getOrThrow<string[]>('ADMOB_REWARDED_AD_UNITS');
    if (!units.length) throw new ServiceUnavailableException('AdMob units are not configured');
    if (!units.includes(params.get('ad_unit') ?? '')) return { status: 'unknown_ad_unit' };

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) {
      this.logger.warn(`AdMob SSV callback for unknown user (txn=${transactionId})`);
      return { status: 'unknown_user' };
    }

    const data: Prisma.AdRewardGrantUncheckedCreateInput = {
      userId,
      transactionId,
      adUnit: params.get('ad_unit') ?? null,
      adNetwork: params.get('ad_network') ?? null,
      rewardItem: params.get('reward_item') ?? null,
      rewardAmount: this.parseInt(params.get('reward_amount')),
      coinsGranted: REWARD_COINS,
      rewardedAt: this.parseTimestamp(params.get('timestamp')),
    };

    try {
      await this.prisma.$transaction([
        this.prisma.adRewardGrant.create({ data }),
        this.prisma.user.update({
          where: { id: userId },
          data: { coins: { increment: REWARD_COINS } },
        }),
      ]);
      return { status: 'granted' };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Unique violation on transactionId: this reward was already granted.
        return { status: 'duplicate' };
      }
      throw err;
    }
  }

  private parseInt(value: string | null): number {
    const n = Number(value);
    return Number.isInteger(n) ? n : 0;
  }

  /** AdMob's `timestamp` is epoch time; some SDKs report microseconds. */
  private parseTimestamp(value: string | null): Date {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return new Date();
    return new Date(n > 1e14 ? Math.trunc(n / 1000) : n);
  }
}
