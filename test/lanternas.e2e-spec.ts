import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { FishingProgress } from '../src/modules/pier/fishing-progress';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { AdmobSsvVerifier } from '../src/modules/rewards/admob-ssv.verifier';

describe('My Little Pier 2.0 with PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaService;
  let id: string;
  let auth: string;
  const guest = 'Installation ' + randomBytes(32).toString('hex');
  const installation = createHash('sha256').update(guest).digest('hex');
  beforeAll(async () => {
    if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL');
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.JWT_SECRET = randomUUID();
    const { bootstrap } = await import('../src/main');
    app = (await bootstrap()).app;
    db = app.get(PrismaService);
    id = (
      await db.user.create({
        data: {
          name: 'Lantern test',
          provider: 'GOOGLE_PLAY',
          providerUserId: randomUUID(),
          gems: 20,
        },
      })
    ).id;
    auth = 'Bearer ' + app.get(JwtService).sign({ sub: id });
    await db.pierSave.create({ data: { playerId: id, bait: 0, bonusBait: 4 } });
    jest.spyOn(app.get(AdmobSsvVerifier), 'verify').mockResolvedValue(undefined);
  });
  afterAll(async () => {
    if (db) {
      await db.baitOperation.deleteMany({ where: { installation } });
      await db.pierGuestWallet.deleteMany({ where: { installation } });
      if (id) await db.user.delete({ where: { id } });
    }
    jest.restoreAllMocks();
    await app?.close();
  });
  const get = (path: string, token = auth) =>
    request(app.getHttpServer()).get(path).set('Authorization', token).set('X-Pier-Version', '2');
  const post = (path: string, data: object, token = auth) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', token)
      .set('X-Pier-Version', '2')
      .send(data);
  const reward = (ticket: string, asGuest = false) =>
    request(app.getHttpServer())
      .get('/rewards/admob/ssv')
      .query({
        ad_unit: '2697891384',
        custom_data: (asGuest ? 'guest.' : '') + ticket,
        user_id: asGuest ? ticket : id,
        transaction_id: 'verified.' + ticket,
      })
      .expect(200);
  const state = async () => (await get('/pier/state').expect(200)).body;
  const action = async (name: string) =>
    post('/pier/action', { action: name, key: randomUUID(), revision: (await state()).revision });

  it('converts bonus bait once, counts finished empty casts, and credits two gems once per verified view', async () => {
    expect((await Promise.all([state(), state()])).map((s) => s.gems)).toEqual([22, 22]);
    expect(await state()).toMatchObject({ bait: 0, bonusBait: 0, adSlots: 4 });
    await request(app.getHttpServer()).get('/pier/state').set('Authorization', auth).expect(426);
    await post('/pier/bait/purchase', { key: randomUUID() }).expect(409);
    for (let i = 1; i <= 6; i++) {
      const attempt = randomUUID();
      await post('/pier/cast', { key: attempt, station: 0 }).expect(201);
      const finish = { key: randomUUID(), attempt, outcome: i === 1 ? 'abandoned' : 'empty' };
      expect((await post('/pier/finish', finish).expect(201)).body.offer).toBe(i === 6 ? 5 : 0);
      expect((await post('/pier/finish', finish).expect(201)).body.offer).toBe(0);
    }
    expect((await get('/pier/bait/offer').expect(200)).body).toMatchObject({
      plays: 5,
      milestone: 5,
      slots: 4,
    });
    const ticket = randomUUID();
    await post('/pier/bait/ad', { key: ticket, milestone: 5 }).expect(201);
    expect(
      (await post('/pier/bait/ad', { key: randomUUID(), milestone: 5 }).expect(201)).body.ticket,
    ).toBe(ticket);
    expect((await post('/pier/bait/status', { key: ticket })).body.gemsGranted).toBe(0);
    const sent = await Promise.all([reward(ticket), reward(ticket)]);
    expect(sent.map((r) => r.body.status).sort()).toEqual(['duplicate', 'granted']);
    expect((await post('/pier/bait/status', { key: ticket })).body).toEqual({
      granted: true,
      closed: true,
      gemsGranted: 2,
      baitGranted: 0,
    });
    expect(await state()).toMatchObject({ gems: 24, adSlots: 3 });
    const buy = (item: string, mode = 'buy') =>
      post('/pier/wardrobe', { item, action: mode }).expect(201);
    await Promise.all([buy('C01'), buy('C01')]);
    await buy('C01', 'equip');
    await buy('lure-rare');
    expect((await buy('lure-rare', 'equip')).body).toMatchObject({
      shoes: 'C01',
      lure: 'lure-rare',
      gems: 10,
    });
    await buy('lure-rare', 'remove');
    expect(await state()).toMatchObject({ lure: null, shoes: 'C01', gems: 10 });
  });
  it('lets guests resume an offer after restart, earn at most eight gems a day and buy permanent gear', async () => {
    let session = randomUUID();
    const play = (key: string) => post('/rewards/guest/play', { key, session }, guest).expect(201);
    const reserve = (key: string, milestone: number) =>
      post('/rewards/guest/ad', { key, session, milestone }, guest);
    const availability = async () =>
      (await get('/rewards/guest/availability', guest).expect(200)).body;
    for (let i = 1; i <= 25; i++) {
      const key = randomUUID();
      const completed = (await play(key)).body;
      expect(completed).toMatchObject({ plays: i, milestone: i <= 20 && i % 5 === 0 ? i : 0 });
      if (i === 5) {
        expect((await play(key)).body).toMatchObject({ plays: 5, milestone: 0 });
        session = randomUUID();
        expect((await get('/rewards/guest/offer/' + session + '/0', guest)).body.milestone).toBe(5);
      }
      if (i % 5 === 0 && i <= 20) {
        const ticket = randomUUID();
        expect((await reserve(ticket, i).expect(201)).body.ticket).toBe(ticket);
        expect((await reserve(randomUUID(), i).expect(201)).body.ticket).toBe(ticket);
        const receipts = await Promise.all([reward(ticket, true), reward(ticket, true)]);
        expect(receipts.map((r) => r.body.status).sort()).toEqual(['duplicate', 'granted']);
        expect((await post('/rewards/guest/status', { key: ticket }, guest)).body).toMatchObject({
          granted: true,
          gemsGranted: 2,
          gems: 2 * (i / 5),
        });
      }
    }
    expect(await availability()).toMatchObject({ plays: 25, gems: 8, slots: 0, milestone: 0 });
    await reserve(randomUUID(), 25).expect(409);
    const purchase = () =>
      post('/rewards/guest/wardrobe', { item: 'lure-size', action: 'buy' }, guest).expect(201);
    await Promise.all([purchase(), purchase()]);
    await post('/rewards/guest/wardrobe', { item: 'lure-size', action: 'equip' }, guest).expect(
      201,
    );
    expect(await availability()).toMatchObject({
      gems: 2,
      owned: ['lure-size'],
      lure: 'lure-size',
    });
  });

  it('sails with the painted boat, catches fish at the unlocked point and opens the next point on delivery', async () => {
    expect((await action('sail1')).status).toBe(409);
    const old = new FishingProgress('').encode().split('|');
    old[38] = '3';
    await db.pierSave.update({ where: { playerId: id }, data: { snapshot: old.join('|') } });
    expect((await action('sail1')).status).toBe(201);
    await post('/pier/cast', { station: 4, key: randomUUID() }).expect(409);
    for (let i = 0; i < 2; i++) {
      const school = (await get('/pier/school').expect(200)).body;
      expect(school.items).toHaveLength(3);
      expect(school.items.every((f: { station: number }) => f.station === 3)).toBe(true);
      const attempt = randomUUID();
      await post('/pier/cast', { key: attempt, fishId: school.items[0].id, station: 3 }).expect(
        201,
      );
      await db.pierAttempt.update({
        where: { playerId_id: { playerId: id, id: attempt } },
        data: { openedAt: new Date(Date.now() - 5000) },
      });
      await post('/pier/finish', { key: randomUUID(), attempt, outcome: 'caught' }).expect(201);
      const result = await db.pierAttempt.findUniqueOrThrow({
        where: { playerId_id: { playerId: id, id: attempt } },
      });
      await post('/pier/finish', { attempt, key: result.finishKey, outcome: 'caught' }).expect(201);
      await post('/pier/finish', { attempt, key: randomUUID(), outcome: 'caught' }).expect(409);
      expect((await action('lanternStory')).status).toBe(201);
    }
    const snapshot = (await state()).snapshot.split('|');
    expect(snapshot).toHaveLength(77);
    expect(snapshot[71]).toBe('1');
    await post('/pier/cast', { station: 4, key: randomUUID() }).expect(409);
    expect((await action('station4')).status).toBe(201);
    expect((await action('station5')).status).toBe(409);
    expect((await action('sail0')).status).toBe(201);
    expect(
      (await get('/pier/school')).body.items.every((f: { station: number }) => f.station < 3),
    ).toBe(true);
    const rankings = await request(app.getHttpServer()).get('/pier/rankings').expect(200);
    expect(rankings.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Lantern test', board: 'catches', score: 2 }),
      ]),
    );
  });

  it('publishes each top twenty and orders matching scores by the day the player reached them', async () => {
    const players = Array.from({ length: 22 }, (_, i) => ({
      id: randomUUID(),
      name: 'Top ' + (i + 1),
      avatar:
        i === 0
          ? 'https://lh3.googleusercontent.com/sample-test-avatar'
          : i === 1
            ? 'https://example.test/test-avatar'
            : null,
      provider: 'GOOGLE_PLAY' as const,
      providerUserId: randomUUID(),
    }));
    try {
      await db.user.createMany({ data: players });
      await db.pierCatch.createMany({
        data: players.flatMap((p, i) =>
          [6, 7, 8].map((species, k) => ({
            playerId: p.id,
            revision: k + 1,
            species,
            rare: k === 2,
            length: 50 + k,
            grams: 100,
            size: 'M',
            caughtAt: new Date(Date.UTC(2025, 0, i + 1, 10, k)),
          })),
        ),
      });
      const response = await request(app.getHttpServer()).get('/pier/rankings').expect(200);
      const rows: { board: string; place: number; name: string; score: number; day: string }[] =
        response.body.items;
      expect(rows).toHaveLength(60);
      for (const [board, score] of [
        ['catches', 3],
        ['album', 3],
        ['length', 52],
      ] as const) {
        const entries = rows.filter((x) => x.board === board);
        expect(entries).toHaveLength(20);
        expect(entries.map((x) => x.place)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
        expect(entries[0]).toMatchObject({
          name: 'Top 1',
          score,
          day: '2025-01-01',
          avatar: players[0].avatar,
        });
        expect(entries[1]).toMatchObject({ avatar: null });
        expect(entries[2]).toMatchObject({ avatar: null });
        expect(entries[19]).toMatchObject({ name: 'Top 20', score, day: '2025-01-20' });
      }
    } finally {
      await db.user.deleteMany({ where: { id: { in: players.map((p) => p.id) } } });
    }
  });

  it('counts signed playback dates across midnight and keeps receipts bound to their owner', async () => {
    const player = await db.user.create({
      data: { name: 'Midnight QA', provider: 'GOOGLE_PLAY', providerUserId: randomUUID() },
    });
    const token = 'Bearer ' + app.get(JwtService).sign({ sub: player.id });
    try {
      await get('/pier/state', token).expect(200);
      const day = new Date(new Date().toISOString().slice(0, 10));
      const yesterday = new Date(day.getTime() - 86400 * 1000);
      const tickets = Array.from({ length: 6 }, () => randomUUID());
      await db.baitOperation.createMany({
        data: tickets.map((id, i) => ({
          id,
          playerId: player.id,
          kind: 'ad',
          version: 2,
          milestone: (i + 1) * 5,
          day: i < 4 ? yesterday : day,
        })),
      });
      const send = (key: string, when: Date) =>
        request(app.getHttpServer())
          .get('/rewards/admob/ssv')
          .query({
            ad_unit: '2697891384',
            custom_data: key,
            user_id: player.id,
            timestamp: String(when.getTime()),
            transaction_id: 'midnight.' + key,
          })
          .expect(200);
      const replayYesterday = await send(tickets[0], new Date(day.getTime() - 1000));
      expect(replayYesterday.body.status).toBe('granted');
      const replies = await Promise.all(
        tickets.slice(1).map((key) => send(key, new Date(day.getTime() + 1000))),
      );
      expect(replies.map((r) => r.body.status).sort()).toEqual([
        'daily_limit',
        'granted',
        'granted',
        'granted',
        'granted',
      ]);
      const blockedIndex = replies.findIndex((r) => r.body.status === 'daily_limit') + 1;
      expect(
        (await post('/pier/bait/status', { key: tickets[blockedIndex] }, token)).body,
      ).toMatchObject({ granted: false, closed: true, gemsGranted: 0 });
      expect((await post('/pier/bait/status', { key: tickets[0] }, auth)).body).toMatchObject({
        granted: false,
        closed: false,
        gemsGranted: 0,
      });
      expect((await get('/pier/state', token)).body.gems).toBe(10);
      expect(
        await db.baitOperation.count({ where: { playerId: player.id, day, gemsGranted: 2 } }),
      ).toBe(4);
      expect(
        await db.baitOperation.count({
          where: { playerId: player.id, day: yesterday, gemsGranted: 2 },
        }),
      ).toBe(1);
      await Promise.all([
        post('/pier/wardrobe', { item: 'H01', action: 'buy' }, token).expect(201),
        post('/pier/wardrobe', { item: 'H01', action: 'buy' }, token).expect(201),
      ]);
      expect((await get('/pier/state', token)).body).toMatchObject({ gems: 4, owned: ['H01'] });
      expect((await state()).owned).not.toContain('H01');
      expect((await get('/rewards/guest/availability', guest)).body.owned).not.toContain('H01');
    } finally {
      await db.user.delete({ where: { id: player.id } });
    }
  });

  it('stops automatic guest invitations after four dismissals and keeps the icon offer available', async () => {
    const credential = 'Installation ' + randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(credential).digest('hex');
    try {
      const session = randomUUID();
      const signals = [];
      for (let n = 1; n <= 25; n++) {
        const reply = await post(
          '/rewards/guest/play',
          { key: randomUUID(), session },
          credential,
        ).expect(201);
        if (reply.body.milestone) signals.push(reply.body.milestone);
      }
      expect(signals).toEqual([5, 10, 15, 20]);
      const wallet = await get('/rewards/guest/availability', credential).expect(200);
      expect(wallet.body).toMatchObject({ plays: 25, milestone: 25, slots: 4, gems: 0 });
    } finally {
      await db.pierGuestWallet.deleteMany({ where: { installation: hash } });
    }
  });

  it('allows timed guest offers before five plays and enforces signed credits and quota', async () => {
    const credential = 'Installation ' + randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(credential).digest('hex');
    const session = randomUUID();
    const path = '/rewards/guest/offer/' + session + '/0';
    const timed = () => get(path, credential).set('X-Pier-Invites', 'time').expect(200);
    try {
      expect((await get(path, credential)).body.milestone).toBe(0);
      for (let n = 0; n < 4; n++) {
        const { milestone, slots } = (await timed()).body;
        expect(milestone % 5).not.toBe(0);
        expect(slots).toBe(4 - n);
        const key = randomUUID();
        const reserve = () =>
          post('/rewards/guest/ad', { session, key, milestone }, credential)
            .set('X-Pier-Invites', 'time')
            .expect(201);
        expect((await reserve()).body.ticket).toBe(key);
        expect((await reserve()).body.ticket).toBe(key);
        await reward(key, true);
      }
      expect((await timed()).body).toMatchObject({ slots: 0, milestone: 0 });
      expect((await get('/rewards/guest/availability', credential)).body.gems).toBe(8);
    } finally {
      await db.baitOperation.deleteMany({ where: { installation: hash } });
      await db.pierGuestWallet.deleteMany({ where: { installation: hash } });
    }
  });

  it('offers a timed ticket to an account without waiting for a fifth play', async () => {
    const user = await db.user.create({
      data: { provider: 'GOOGLE_PLAY', providerUserId: randomUUID(), name: 'Timed' },
    });
    const token = 'Bearer ' + app.get(JwtService).sign({ sub: user.id });
    try {
      const path = '/pier/bait/offer';
      expect((await get(path, token).expect(200)).body.milestone).toBe(0);
      const timed = () => get(path, token).set('X-Pier-Invites', 'time').expect(200);
      const { milestone } = (await timed()).body;
      expect(milestone).toBeGreaterThan(0);
      const key = randomUUID();
      await post('/pier/bait/ad', { key, milestone }, token)
        .set('X-Pier-Invites', 'time')
        .expect(201);
      expect((await timed()).body.ticket).toBe(key);
    } finally {
      await db.user.delete({ where: { id: user.id } });
    }
  });
});
