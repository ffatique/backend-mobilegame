import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import * as fishing from '../src/modules/pier/fishing-progress';
import { PrismaService } from '../src/modules/prisma/prisma.service';

describe('Cross-station fishing over HTTP', () => {
  let app: INestApplication, db: PrismaService, id: string, auth: string;
  let night: jest.SpyInstance, sky: jest.SpyInstance;
  beforeAll(async () => {
    if (!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL');
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.JWT_SECRET = randomUUID();
    const { bootstrap } = await import('../src/main');
    app = (await bootstrap()).app;
    db = app.get(PrismaService);
  });
  beforeEach(async () => {
    night = jest.spyOn(fishing, 'nightAt').mockReturnValue(false);
    sky = jest.spyOn(fishing, 'skyAt').mockReturnValue(0);
    id = (
      await db.user.create({
        data: { name: 'Fishing QA', provider: 'GOOGLE_PLAY', providerUserId: randomUUID() },
      })
    ).id;
    auth = 'Bearer ' + app.get(JwtService).sign({ sub: id });
    await get('state').expect(200);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (id) await db.user.delete({ where: { id } });
  });
  afterAll(async () => {
    await app?.close();
  });
  const get = (path: string) =>
    request(app.getHttpServer())
      .get('/pier/' + path)
      .set('Authorization', auth)
      .set('X-Pier-Version', '2');
  const post = (path: string, data: object) =>
    request(app.getHttpServer())
      .post('/pier/' + path)
      .set('Authorization', auth)
      .set('X-Pier-Version', '2')
      .send(data);
  const aim = [2, 2],
    near = [2.2, 2.1];
  async function progress(island: number, station: number, open = true, rarePass = 0) {
    const f = new fishing.FishingProgress('').encode().split('|');
    f[3] = '1';
    f[6] = open ? '1' : '0';
    f[13] = open ? '1' : '0';
    f[12] = open ? '2' : '0';
    f[38] = '3';
    f[16] = f[17] = String(rarePass);
    let p = new fishing.FishingProgress(f.join('|'));
    if (island) {
      p.act('sail1', new Date());
      const x = p.encode().split('|');
      x[71] = open ? '2' : '0';
      p = new fishing.FishingProgress(x.join('|'));
    }
    p.act('station' + station, new Date());
    await db.pierSave.update({ where: { playerId: id }, data: { snapshot: p.encode() } });
    return p;
  }
  async function school(): Promise<{ station: number; species: number; id: string }[]> {
    return (await get('school').expect(200)).body.items;
  }
  async function waitForReel(attempt: string, late = false) {
    const before = new Date(Date.now() - 5000);
    await db.pierAttempt.update({
      where: { playerId_id: { playerId: id, id: attempt } },
      data: { openedAt: before, noticedAt: late ? before : null },
    });
  }
  it.each([
    [0, 0, 1],
    [0, 1, 0],
    [0, 2, 1],
    [1, 3, 7],
    [1, 4, 6],
    [1, 4, 9],
  ])(
    'lands a real registered fish on island %i from point %i, species %i',
    async (island, station, species) => {
      await progress(island, station);
      const f = (await school()).find((x) => x.species === species)!;
      expect(f.station).not.toBe(station);
      const key = randomUUID(),
        order = { key, station, fishId: f.id, aim, fishAt: near };
      await post('cast', order).expect(201);
      await post('cast', order).expect(201);
      await waitForReel(key);
      const done = { key: randomUUID(), attempt: key, outcome: 'caught' };
      await post('finish', done).expect(201);
      await post('finish', done).expect(201);
      const caught = await db.pierCatch.findMany({ where: { playerId: id } });
      expect(caught).toHaveLength(1);
      expect(caught[0].species).toBe(species);
      const stored = (await get('state')).body.snapshot.split('|');
      expect(new fishing.FishingProgress(stored.join('|')).activeStation).toBe(station);
      if (island === 0 && (f.station === 1 || station === 1))
        expect(stored[16]).toBe(station === 1 ? '1' : '0');
      expect((await school()).some((x) => x.id === f.id)).toBe(false);
    },
  );
  it('lands with the 2.1 cast body and keeps the local fish reservation idempotent', async () => {
    await progress(0, 1);
    const fish = (await school()).find((row) => row.species === 1)!;
    const attempt = randomUUID(),
      order = { key: attempt, station: 1, fishId: fish.id };
    await post('cast', order).expect(201);
    await post('cast', order).expect(201);
    await waitForReel(attempt);
    await post('finish', { key: randomUUID(), attempt, outcome: 'caught' }).expect(201);
    expect(await db.pierCatch.count({ where: { playerId: id, species: 1 } })).toBe(1);
  });
  it('reserves a swimmer that approached a previously empty float once, and measures the landing delay from that reservation', async () => {
    await progress(0, 1);
    const fish = (await school()).filter((x) => x.species === 0);
    const attempt = randomUUID(),
      cast = { key: attempt, station: 1, aim };
    await post('cast', cast).expect(201);
    await waitForReel(attempt);
    await post('notice', { attempt, fishId: fish[0].id, fishAt: [-4, 0] }).expect(409);
    const notice = { attempt, fishId: fish[0].id, fishAt: near };
    await Promise.all([post('notice', notice).expect(201), post('notice', notice).expect(201)]);
    await post('cast', cast).expect(201);
    await post('notice', { ...notice, fishId: fish[1].id }).expect(409);
    const done = { attempt, key: randomUUID(), outcome: 'caught' };
    await post('finish', done).expect(409);
    await waitForReel(attempt, true);
    await post('finish', done).expect(201);
    await post('notice', notice).expect(409);
    expect(await db.pierCatch.count({ where: { playerId: id } })).toBe(1);
  });
  it('enforces unlocked home and island, rod range, float radius and the real angler station', async () => {
    await progress(1, 3);
    const lantern = (await school()).find((x) => x.species === 6)!;
    await progress(0, 0);
    const bream = (await school()).find((x) => x.species === 1)!;
    await progress(0, 0, false);
    const cast = (fishId: string, extra: object = {}) =>
      post('cast', { key: randomUUID(), station: 0, aim, fishAt: near, fishId, ...extra });
    await cast(lantern.id).expect(409);
    await cast(bream.id).expect(409);
    expect((await school()).some((x) => x.station !== 0)).toBe(false);
    await progress(0, 0);
    await cast(bream.id, { aim: [9, 0], fishAt: [8.8, 0] }).expect(409);
    await cast(bream.id, { aim: [8, 0], fishAt: [8.4, 0] }).expect(409);
    await cast(bream.id, { fishAt: [0, 0] }).expect(409);
    await cast(bream.id, { station: 1 }).expect(409);
    await post('cast', { key: randomUUID(), station: 0, fishId: bream.id }).expect(409);
    expect(await db.pierAttempt.count({ where: { playerId: id } })).toBe(0);
  });
  it('uses the source habitat, weather and time even from another unlocked point', async () => {
    await progress(0, 0, true, 3);
    const needle = (await school()).find((x) => x.species === 3)!;
    const cast = (station: number, fishId: string) =>
      post('cast', { key: randomUUID(), station, fishId, aim, fishAt: near });
    night.mockReturnValue(true);
    await cast(0, needle.id).expect(409);
    night.mockReturnValue(false);
    await progress(0, 0, true, 2);
    await cast(0, needle.id).expect(409);
    await progress(0, 0, true, 3);
    const attempt = (await cast(0, needle.id).expect(201)).body.id;
    await waitForReel(attempt);
    await post('finish', { key: randomUUID(), attempt, outcome: 'caught' }).expect(201);
    expect((await get('state')).body.snapshot.split('|')[16]).toBe('0');
    await progress(1, 3);
    sky.mockReturnValue(1);
    const catfish = (await school()).find((x) => x.species === 8)!;
    sky.mockReturnValue(0);
    const jack = (await school()).find((x) => x.species === 10)!;
    await cast(3, catfish.id).expect(409);
    night.mockReturnValue(true);
    await cast(3, jack.id).expect(409);
    night.mockReturnValue(false);
    sky.mockReturnValue(1);
    await cast(3, jack.id).expect(409);
    await cast(3, catfish.id).expect(201);
  });
});
