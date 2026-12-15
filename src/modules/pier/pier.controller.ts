import {
  Body,
  HttpException,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual, createHash } from 'node:crypto';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PierService } from './pier.service';
import {
  CastDto,
  NoticeDto,
  FinishDto,
  ActionDto,
  FriendDto,
  BaitPurchaseDto,
  AdTicketDto,
  WardrobeDto,
} from './pier.dto';

@Controller('pier')
@UseGuards(JwtAuthGuard)
export class PierController {
  constructor(private readonly pier: PierService) {}
  @Get('state') state(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
  ) {
    return this.pier.state(u.id, version === '2');
  }
  @Post('state') legacySave() {
    throw new HttpException('Update My Little Pier to continue account fishing', 426);
  }
  @Get('school') school(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
  ) {
    return this.pier.school(u.id, version === '2');
  }
  @Post('cast') cast(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: CastDto,
  ) {
    return this.pier.cast(u.id, dto, version === '2');
  }
  @Post('notice') notice(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: NoticeDto,
  ) {
    return this.pier.notice(u.id, dto, version === '2');
  }
  @Post('finish') finish(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: FinishDto,
  ) {
    return this.pier.finish(u.id, dto, version === '2');
  }
  @Post('action') action(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: ActionDto,
  ) {
    return this.pier.action(u.id, dto, version === '2');
  }
  @Post('wardrobe') wardrobe(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: WardrobeDto,
  ) {
    return this.pier.wardrobe(u.id, dto, version === '2');
  }
  @Get('bait/offer') baitOffer(
    @Headers('x-pier-version') version: string,
    @Headers('x-pier-invites') invites: string,
    @CurrentUser() u: { id: string },
  ) {
    return this.pier.baitOffer(u.id, version === '2', invites === 'time');
  }
  @Post('bait/purchase') buy(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: BaitPurchaseDto,
  ) {
    return this.pier.baitOperation(u.id, dto.key, 'purchase', undefined, version === '2');
  }
  @Post('bait/status') receipt(
    @Headers('x-pier-version') version: string,
    @CurrentUser() u: { id: string },
    @Body() dto: BaitPurchaseDto,
  ) {
    return this.pier.baitReceipt(u.id, dto.key, version === '2');
  }
  @Post('bait/ad') reserve(
    @Headers('x-pier-version') version: string,
    @Headers('x-pier-invites') invites: string,
    @CurrentUser() u: { id: string },
    @Body() dto: AdTicketDto,
  ) {
    return this.pier.baitOperation(
      u.id,
      dto.key,
      'ad',
      dto.milestone,
      version === '2',
      invites === 'time',
    );
  }
  @Get('history') history(
    @CurrentUser() u: { id: string },
    @Query('before', new DefaultValuePipe(2147483647), ParseIntPipe) before: number,
  ) {
    return this.pier.history(u.id, before);
  }
  @Get('stats') stats(@CurrentUser() u: { id: string }) {
    return this.pier.stats(u.id);
  }
  @Get('players') search(@CurrentUser() u: { id: string }, @Query('q') q = '') {
    return this.pier.search(u.id, q);
  }
  @Get('friends') friends(@CurrentUser() u: { id: string }) {
    return this.pier.friends(u.id);
  }
  @Post('friends/:id') friend(
    @CurrentUser() u: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FriendDto,
  ) {
    return this.pier.friend(u.id, id, dto.action);
  }
}

@Controller('jobs')
export class PierJobController {
  constructor(
    private readonly pier: PierService,
    private readonly config: ConfigService,
  ) {}
  @Get('bait') refill(@Headers('authorization') auth?: string) {
    const secret = this.config.get<string>('CRON_SECRET');
    const hash = (s: string) => createHash('sha256').update(s).digest();
    if (!secret || !auth || !timingSafeEqual(hash(auth), hash('Bearer ' + secret)))
      throw new UnauthorizedException();
    return this.pier.refill();
  }
}
