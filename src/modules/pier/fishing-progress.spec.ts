import { FishingProgress, specimen, skyAt } from './fishing-progress';

describe('Ilha das Lanternas progress', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const catchFish = (p: FishingProgress, species: number, rare = false) => {
    p.catch({ ...specimen(species, 0, 3), rare }, now);
  };
  function formerSave() {
    const fields = new FishingProgress('').encode().split('|');
    fields[38] = '3'; // Third original story order awarded the painted boat.
    return fields.join('|');
  }

  it('retains v10 until voyage and persists all 22 photos, basket measures and dates in v12', () => {
    const p = new FishingProgress(formerSave());
    expect(p.encode().split('|')).toHaveLength(49);
    p.act('sail1', now);
    for (let kind = 0; kind < 11; kind++) {
      catchFish(p, kind, true);
      catchFish(p, kind, false);
    }
    const saved = p.encode().split('|');
    expect(saved).toHaveLength(77);
    expect(saved[15]).toBe('2047');
    expect(saved[18]).toBe('2047');
    expect(saved.slice(50, 55)).toEqual(Array(5).fill('2'));
    expect(saved.slice(55, 60)).toEqual(Array(5).fill('1'));
    expect(saved.slice(60, 70)).toEqual(Array(10).fill('20261211'));
    expect(new FishingProgress(p.encode()).encode()).toBe(p.encode());
    p.act('sell', now);
    expect(p.used()).toBe(0);
    expect(p.encode().split('|')[0]).toBe('12');
    p.act('sail0', now);
    expect(p.island).toBe(0);
    expect(p.unlocked(3)).toBe(false);
  });

  it('requires the boat and unlocks each new fishing point by story progress; only the rare catfish awards the compass', () => {
    expect(() => new FishingProgress('').act('sail1', now)).toThrow();
    const p = new FishingProgress(formerSave());
    p.act('sail1', now);
    expect(p.unlocked(4)).toBe(false);
    catchFish(p, 6);
    p.act('lanternStory', now);
    expect(p.encode().split('|')[72]).toBe('1');
    expect(() => p.act('lanternStory', now)).toThrow();
    catchFish(p, 6);
    p.act('lanternStory', now);
    expect(p.unlocked(4)).toBe(true);
    expect(p.unlocked(5)).toBe(false);
    catchFish(p, 7);
    catchFish(p, 7);
    p.act('lanternStory', now);
    expect(p.unlocked(5)).toBe(true);
    p.act('station5', now);
    expect(p.encode().split('|')[14]).toBe('1');
    catchFish(p, 9);
    p.act('lanternStory', now);
    catchFish(p, 8);
    expect(() => p.act('lanternStory', now)).toThrow();
    catchFish(p, 8, true);
    p.act('lanternStory', now);
    const saved = p.encode().split('|');
    expect(saved[71]).toBe('4');
    expect(saved[57]).toBe('0');
    expect(saved[52]).toBe('1');
    expect(saved[1]).toBe('240');
    expect(() => p.act('lanternStory', now)).toThrow();
  });

  it('resets only the lantern daily order at UTC midnight', () => {
    const p = new FishingProgress(formerSave());
    p.act('sail1', now);
    p.act('lanternDaily', now);
    const needed = 2 + (20261211 % 3);
    for (let i = 0; i < needed; i++) catchFish(p, 6);
    p.act('lanternDeliver', now);
    expect(p.encode().split('|')[75]).toBe('1');
    expect(() => p.act('lanternDeliver', now)).toThrow();
    p.act('lanternDaily', new Date('2026-12-12T00:00:00Z'));
    expect(p.encode().split('|').slice(73, 76)).toEqual(['20261212', '0', '0']);
    expect(skyAt(new Date('1970-01-01T00:05:00Z'))).toBe(1);
  });

  it('keeps the original daily quantity and payout for a partial delivery across midnight', () => {
    const nextDay = new Date('2026-12-12T00:00:01Z');
    const p = new FishingProgress(formerSave());
    p.act('sail1', now);
    p.act('lanternDaily', now);
    catchFish(p, 6);
    p.act('lanternDeliver', now);
    expect(() => p.act('lanternDaily', nextDay)).toThrow();
    for (let i = 1; i < 2 + (20261211 % 3); i++) catchFish(p, 6);
    p.act('lanternDeliver', nextDay);
    expect(Number(p.encode().split('|')[1])).toBe(30 + 15 * (20261211 % 3));
    p.act('lanternDaily', nextDay);
    expect(p.encode().split('|').slice(73)).toEqual(['20261212', '0', '0', '6']);
  });

  it('locks the daily species to the points available when issued and recovers older v12 orders', () => {
    const p = new FishingProgress(formerSave());
    p.act('sail1', now);
    p.act('lanternDaily', now);
    expect(p.encode().split('|')[76]).toBe('6');
    catchFish(p, 6);
    catchFish(p, 6);
    p.act('lanternStory', now);
    expect(p.encode().split('|')[76]).toBe('6');
    const day = new Date('2026-12-13T12:00:00Z');
    p.act('lanternDaily', day);
    expect(Number(p.encode().split('|')[76])).toBe(6 + (20261213 % 3));
    catchFish(p, 7);
    catchFish(p, 7);
    p.act('lanternStory', day);
    expect(Number(p.encode().split('|')[76])).toBe(6 + (20261213 % 3));
    p.act('lanternDaily', new Date('2026-12-14T00:00:00Z'));
    expect(p.encode().split('|')[76]).toBe('10');
    const older = p.encode().split('|').slice(0, 76).join('|');
    expect(new FishingProgress(older).encode().split('|')[76]).toBe('6');
  });
});
