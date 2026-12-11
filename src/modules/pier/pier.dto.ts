import {
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  IsNumber,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
export class FriendDto {
  @IsIn(['send', 'accept', 'decline']) action!: string;
}

export class BaitPurchaseDto {
  @IsUUID() key!: string;
}
export class AdTicketDto extends BaitPurchaseDto {
  @IsInt() @Min(5) @Max(2147483647) milestone!: number;
}

export const wardrobePrices = {
  overalls: 5,
  shirt: 3,
  hat: 4,
  V01: 8,
  V02: 9,
  V03: 10,
  R01: 7,
  R02: 8,
  R03: 9,
  R04: 10,
  H01: 6,
  H02: 7,
  H03: 8,
  H04: 9,
  C01: 6,
  C02: 7,
  C03: 8,
  C04: 9,
  C05: 10,
  'lure-size': 6,
  'lure-rare': 8,
} as const;
type GearSlot = 'outfit' | 'hat' | 'shoes' | 'rodSkin' | 'lure';
export function gearSlot(item: keyof typeof wardrobePrices): GearSlot {
  if (item === 'hat' || item.startsWith('H')) return 'hat';
  if (item.startsWith('V')) return 'rodSkin';
  if (item.startsWith('C')) return 'shoes';
  if (item.startsWith('lure-')) return 'lure';
  return 'outfit';
}
export class WardrobeDto {
  @IsIn(Object.keys(wardrobePrices)) item!: keyof typeof wardrobePrices;
  @IsIn(['buy', 'equip', 'remove']) action!: 'buy' | 'equip' | 'remove';
}

export class NoticeDto {
  @IsUUID() attempt!: string;
  @IsUUID() fishId!: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) @IsNumber({}, { each: true }) fishAt!: number[];
}
export class CastDto extends BaitPurchaseDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  aim?: number[];
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  fishAt?: number[];
  @IsInt() @Min(0) @Max(5) station!: number;
  @IsOptional() @IsUUID() fishId?: string;
}
export class FinishDto extends BaitPurchaseDto {
  @IsUUID() attempt!: string;
  @IsIn(['caught', 'escaped', 'empty', 'abandoned']) outcome!:
    | 'caught'
    | 'escaped'
    | 'empty'
    | 'abandoned';
}
export class ActionDto extends BaitPurchaseDto {
  @IsInt() @Min(0) revision!: number;
  @IsIn([
    'sell',
    'basket',
    'rocks',
    'point',
    'rod',
    'station0',
    'station1',
    'station2',
    'daily',
    'read',
    'deliver',
    'sail1',
    'sail0',
    'lanternStory',
    'lanternDaily',
    'lanternDeliver',
    'station3',
    'station4',
    'station5',
  ])
  action!: string;
}
