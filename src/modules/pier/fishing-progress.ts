import { ConflictException } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';

// Field positions in the Unity save. The five island species were appended in v12.
const stock = [2, 5, 8, 9, 10, 11, 50, 51, 52, 53, 54];
const rareStock = [19, 20, 21, 22, 23, 24, 55, 56, 57, 58, 59];
const prices = [4, 9, 6, 20, 14, 36, 8, 14, 24, 20, 32];
const ranges = [
  [12, 28, 18, 160],
  [15, 45, 70, 1800],
  [25, 85, 180, 4600],
  [30, 95, 60, 1200],
  [35, 100, 450, 8500],
  [40, 125, 600, 12500],
  [8, 22, 10, 100],
  [16, 40, 100, 1300],
  [30, 75, 300, 5500],
  [14, 36, 80, 1100],
  [28, 80, 300, 5800],
];
export function specimen(species: number, slot: number, station: number, lure?: string | null) {
  const percentile = Math.max(randomInt(1000), lure === 'lure-size' ? randomInt(1000) : 0),
    t = percentile / 999;
  const [cm, max, g, heavy] = ranges[species];
  return {
    id: randomUUID(),
    station,
    species,
    slot,
    rare: randomInt(lure === 'lure-rare' ? 64 : 128) === 0,
    percentile,
    length: Math.round(cm + (max - cm) * t),
    grams: Math.round(
      g + (heavy - g) * (((1 + (max / cm - 1) * t) ** 3 - 1) / ((max / cm) ** 3 - 1)),
    ),
  };
}
export type Specimen = ReturnType<typeof specimen>;
export type Outcome = 'caught' | 'escaped' | 'empty' | 'abandoned' | 'expired';
export class FishingProgress {
  private fields: string[];
  constructor(snapshot: string) {
    this.fields = snapshot ? snapshot.split('|') : Array<string>(49).fill('0');
    if (!snapshot) {
      this.fields[0] = '10';
      this.fields[48] = '';
    }
    if (this.fields[0] === '9' && this.fields.length === 48) {
      this.fields.push('');
      this.fields[0] = '10';
    }
    if (this.fields[0] === '12' && this.fields.length === 76) this.fields.push('6');
    if (
      !(
        (this.fields[0] === '10' && this.fields.length === 49) ||
        (this.fields[0] === '11' && this.fields.length === 50) ||
        (this.fields[0] === '12' && this.fields.length === 77)
      )
    )
      throw new ConflictException('Unsupported stored progress');
  }
  private get(i: number) {
    return Number(this.fields[i] || 0);
  }
  private set(i: number, n: number) {
    this.fields[i] = String(n);
  }
  private add(i: number, n: number) {
    this.set(i, this.get(i) + n);
  }
  private get measures() {
    return this.fields[48] ? this.fields[48].split(',').map(Number) : [];
  }
  encode() {
    return this.fields.join('|');
  }
  unlocked(station: number) {
    if (station < 0 || station > 5 || Math.floor(station / 3) !== this.island) return false;
    return this.island === 1
      ? this.get(38) === 3 && station - 3 <= this.get(71)
      : station === 0 || this.get(station === 1 ? 6 : 13) === 1;
  }
  get rodRange() {
    return [4, 6, 8][this.get(12)] ?? 4;
  }
  get activeStation() {
    return this.island * 3 + (this.get(14) ? 2 : this.get(7) ? 1 : 0);
  }
  get island() {
    return this.get(70);
  }
  private get speciesCount() {
    return this.fields[0] === '12' ? 11 : 6;
  }
  capacity() {
    return this.get(3) ? 5 : 3;
  }
  used() {
    return (
      stock.reduce((n, i) => n + this.get(i), 0) +
      this.measures.filter((code) => code % 1000 >= 750).length
    );
  }
  pass(station: number) {
    return this.get(station === 1 ? 16 : 17);
  }
  hasRoom(percentile: number) {
    return this.used() + (percentile >= 750 ? 2 : 1) <= this.capacity();
  }
  catch(f: Specimen, now: Date) {
    const mask = f.rare ? 18 : 15,
      bit = 1 << f.species;
    if (!(this.get(mask) & bit))
      this.set(
        (f.species < 6 ? 26 + 2 * f.species : 60 + 2 * (f.species - 6)) + Number(f.rare),
        dayNumber(now),
      );
    this.set(mask, this.get(mask) | bit);
    this.add(stock[f.species], 1);
    if (f.rare) this.add(rareStock[f.species], 1);
    this.set(4, 1);
    this.fields[48] = [
      ...this.measures,
      (f.species * 2 + Number(f.rare)) * 1000 + f.percentile,
    ].join(',');
  }
  advance(station: number, caught: boolean, special: boolean, available: boolean) {
    if (!station || station >= 3) return;
    let pass = this.pass(station);
    if (pass >= 3 && available) pass = pass === 4 || (caught && special) ? 0 : 4;
    else if (caught && pass < 3) {
      const bit = station === 1 ? 1 : 2;
      pass++;
      if (pass === 2 && this.get(49) & bit) pass = 3;
      if (pass === 3) {
        if (this.fields[0] !== '12') this.set(0, 11);
        this.set(49, this.get(49) ^ bit);
      }
    }
    this.set(station === 1 ? 16 : 17, pass);
  }
  private take(kind: number, needed: number, rareOnly = false) {
    const total = this.get(stock[kind]),
      rareAvailable = this.get(rareStock[kind]);
    const count = Math.min(needed, rareOnly ? rareAvailable : total);
    let colored = rareOnly ? count : Math.max(0, count - (total - rareAvailable));
    let common = count - colored;
    this.add(stock[kind], -count);
    this.add(rareStock[kind], -colored);
    this.fields[48] = this.measures
      .filter((code) => {
        if (Math.floor(code / 2000) !== kind) return true;
        if (Math.floor(code / 1000) % 2) {
          if (colored > 0) {
            colored--;
            return false;
          }
        } else if (common > 0) {
          common--;
          return false;
        }
        return true;
      })
      .join(',');
    return count;
  }
  private lanternOrder(action: string, now: Date) {
    const today = dayNumber(now);
    const orderDay = this.get(73);
    const partial = this.get(74) > 0 && !this.get(75);
    if (action === 'lanternDaily') {
      if (today <= orderDay || partial) throw new ConflictException('Daily already initialized');
      const availableSpecies = this.get(71) >= 2 ? 5 : this.get(71) === 1 ? 3 : 1;
      this.set(76, 6 + (today % availableSpecies));
      this.set(73, today);
      this.set(74, 0);
      this.set(75, 0);
      return;
    }
    const story = action === 'lanternStory';
    const chapter = this.get(71);
    if (
      story
        ? chapter >= 4
        : action !== 'lanternDeliver' ||
          orderDay > today ||
          (!partial && orderDay !== today) ||
          this.get(75) !== 0
    )
      throw new ConflictException('Order unavailable');
    const [kind, needed, reward] = story
      ? [
          [6, 2, 30],
          [7, 2, 45],
          [9, 1, 65],
          [8, 1, 100],
        ][chapter]
      : [this.get(76) || 6, 2 + (orderDay % 3), 30 + 15 * (orderDay % 3)];
    const progress = story ? 72 : 74;
    const count = this.take(kind, needed - this.get(progress), story && chapter === 3);
    if (!count) throw new ConflictException('No matching fish');
    this.add(progress, count);
    if (this.get(progress) === needed) {
      this.add(1, reward);
      if (story) {
        this.add(71, 1);
        this.set(72, 0);
      } else this.set(75, 1);
    }
  }
  act(action: string, now: Date) {
    const require = (ok: boolean) => {
      if (!ok) throw new ConflictException('Action unavailable');
    };
    if (action === 'sell') {
      require(this.used() > 0);
      stock.slice(0, this.speciesCount).forEach((idx, k) => {
        this.add(1, (this.get(idx) + 2 * this.get(rareStock[k])) * prices[k]);
        this.set(idx, 0);
        this.set(rareStock[k], 0);
      });
      this.fields[48] = '';
    } else if (action === 'sail0' || action === 'sail1') {
      const target = Number(action.slice(-1));
      require(this.get(38) === 3 && this.island !== target);
      while (this.fields.length < 77) this.fields.push('0');
      if (!this.get(76)) this.set(76, 6);
      this.set(0, 12);
      this.set(25, this.get(25) | 2);
      this.set(70, target);
      this.set(7, 0);
      this.set(14, 0);
    } else if (action.startsWith('lantern')) {
      require(this.island === 1);
      this.lanternOrder(action, now);
    } else if (['basket', 'rocks', 'point', 'rod'].includes(action)) {
      require(this.island === 0 || action === 'basket' || action === 'rod');
      const rod = action === 'rod',
        level = this.get(12);
      const [idx, price] = rod
        ? [12, level === 0 ? 28 : 110]
        : action === 'basket'
          ? [3, 12]
          : action === 'rocks'
            ? [6, 40]
            : [13, 85];
      require(rod ? level < 2 && (!level || this.get(13) === 1) : !this.get(idx));
      require((action !== 'point' || this.unlocked(1)) && this.get(1) >= price);
      this.add(idx, 1);
      this.add(1, -price);
    } else if (action.startsWith('station')) {
      const station = Number(action.slice(-1));
      require(this.unlocked(station));
      this.set(7, Number(station % 3 === 1));
      this.set(14, Number(station % 3 === 2));
    } else {
      require(this.island === 0);
      const chapter = this.get(38),
        today = dayNumber(now),
        seconds = Math.floor(now.getTime() / 1000);
      if (action === 'daily') {
        require(chapter === 3 && today > this.get(41) && !this.get(39) && !this.get(40));
        this.set(41, today);
        this.set(43, 0);
        this.set(44, 0);
        return;
      }
      require(
        chapter === 3
          ? this.get(41) > 0 && !this.get(44)
          : seconds >= this.get(42) && (chapter !== 2 || this.unlocked(2)),
      );
      if (action === 'read') {
        this.set(43, 1);
        return;
      }
      require(action === 'deliver');
      const orders = [
        [2, 2, 16, 0, 0],
        [2, 5, 40, 0, 0],
        [2, 2, 0, 5, 1],
        [0, 3, 24, 1, 1],
        [2, 3, 26, 0, 0],
        [4, 2, 40, 0, 0],
        [1, 2, 34, 2, 1],
      ];
      const [a, n, reward, b, m] = orders[chapter === 3 ? 3 + (this.get(41) % 4) : chapter];
      const first = this.take(a, n - this.get(39)),
        second = this.take(b, m - this.get(40));
      require(first + second > 0);
      this.add(39, first);
      this.add(40, second);
      if (this.get(39) === n && this.get(40) === m) {
        this.add(1, reward);
        this.set(39, 0);
        this.set(40, 0);
        this.set(43, 0);
        if (chapter === 3) {
          this.set(45, this.get(45) | (1 << (this.get(41) % 4)));
          this.set(44, 1);
          this.set(41, Math.max(today, this.get(41)));
        } else {
          this.add(38, 1);
          this.set(42, seconds + 60);
        }
      }
    }
    require(this.get(1) <= 2147483647);
  }
}
export const dayNumber = (date: Date) => Number(date.toISOString().slice(0, 10).replace(/-/g, ''));
export const nightAt = (date: Date) => Math.cos(2 * Math.PI * (date.getTime() / 1200000)) < -0.19;

export const skyAt = (date: Date) => Math.floor(date.getTime() / 300000) % 3;
