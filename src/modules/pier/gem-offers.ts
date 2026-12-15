import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

type Owner = { playerId: string } | { installation: string };
const outcomes = ['caught', 'escaped', 'empty'];
export const todayUtc = (date = new Date()) => new Date(date.toISOString().slice(0, 10));
export const gemReward = 2;
export const dailyLimit = 4;

// Call with the account save or guest wallet locked before reserving.
export async function gemOffer(
  tx: Prisma.TransactionClient,
  owner: Owner,
  automatic = false,
  timed = false,
) {
  const day = todayUtc();
  let plays: number;
  let today: number;
  if ('playerId' in owner) {
    const where = { ...owner, version: 2, outcome: { in: outcomes } };
    plays = await tx.pierAttempt.count({ where });
    today = await tx.pierAttempt.count({ where: { ...where, closedAt: { gte: day } } });
  } else {
    plays =
      (await tx.pierGuestWallet.findUnique({ where: owner, select: { plays: true } }))?.plays ?? 0;
    today = await tx.pierGuestPlay.count({ where: { ...owner, completedAt: { gte: day } } });
  }
  let milestone = plays - (plays % 5);
  const kind = 'playerId' in owner ? 'ad' : 'guest';
  const reservations = await tx.baitOperation.count({ where: { ...owner, day, kind } });
  // Only the HUD schedules invitations. The server still owns reservations and SSV grants.
  // Timed keys never overlap the multiples of five used by older builds.
  if (timed) {
    const first = Math.floor(day.getTime() / 86400000) * 10 + 1;
    const last = await tx.baitOperation.findFirst({
      where: { ...owner, kind, version: 2, milestone: { gte: first, lt: first + dailyLimit } },
      orderBy: { milestone: 'desc' },
      select: { milestone: true },
    });
    milestone = (last?.milestone ?? first - 1) + 1;
    if (milestone >= first + dailyLimit) milestone = 0;
  }
  const reserved = milestone
    ? await tx.baitOperation.findFirst({
        where: { ...owner, milestone, kind, version: 2 },
      })
    : null;
  const pending = await tx.baitOperation.findFirst({
    where: { ...owner, day, kind, version: 2, transactionId: null },
    orderBy: { milestone: 'asc' },
  });
  const slots = Math.max(0, dailyLimit - reservations + (pending ? 1 : 0));
  const automaticAllowed =
    plays % 5 === 0 && milestone / 5 - Math.floor((plays - today) / 5) <= dailyLimit;
  return {
    plays,
    slots,
    milestone:
      slots && (!automatic || automaticAllowed)
        ? (pending?.milestone ?? (!reserved ? milestone : 0))
        : 0,
    ticket: pending?.id,
  };
}

export async function reserveGemAd(
  tx: Prisma.TransactionClient,
  owner: Owner,
  key: string,
  milestone: number,
  session?: string,
  timed = false,
) {
  const prior = await tx.baitOperation.findUnique({ where: { id: key } });
  if (prior) {
    const matchesOwner =
      'playerId' in owner
        ? prior.playerId === owner.playerId
        : prior.installation === owner.installation;
    if (!matchesOwner || prior.version !== 2 || prior.milestone !== milestone)
      throw new ConflictException('Ticket belongs to another offer');
    if (prior.day.getTime() !== todayUtc().getTime() || prior.transactionId)
      throw new ConflictException('Offer already closed');
    return { ticket: key };
  }
  const available = await gemOffer(tx, owner, false, timed);
  if (!available.milestone || available.milestone !== milestone)
    throw new ConflictException('No offer available');
  if (available.ticket) return { ticket: available.ticket };
  await tx.baitOperation.create({
    data: {
      id: key,
      ...owner,
      session,
      kind: 'playerId' in owner ? 'ad' : 'guest',
      version: 2,
      day: todayUtc(),
      milestone,
    },
  });
  return { ticket: key };
}
