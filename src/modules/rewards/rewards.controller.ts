import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  ParseUUIDPipe,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { IsUUID } from 'class-validator';
import { AdTicketDto, BaitPurchaseDto, WardrobeDto } from '../pier/pier.dto';
import { RewardsService } from './rewards.service';

/**
 * Public callback endpoint hit by AdMob's servers (not the game client) after
 * a player finishes a rewarded ad. It is unauthenticated by design — trust is
 * established by verifying the ECDSA signature AdMob appends to the callback,
 * so no `JwtAuthGuard` is used and throttling is skipped (Google retries up to
 * 5x on non-200 responses).
 *
 * Configure this URL in the AdMob ad unit's "Server-side verification" setting.
 * The Unity client must set `user_id` to the player's playerId via the SDK's
 * ServerSideVerificationOptions so we know who to reward.
 */
class GuestTicketDto extends AdTicketDto {
  @IsUUID() session!: string;
}

class GuestPlayDto extends BaitPurchaseDto {
  @IsUUID() session!: string;
}

@Controller('rewards')
export class RewardsController {
  constructor(private readonly rewards: RewardsService) {}

  @Post('guest/play') play(@Headers('authorization') token: string, @Body() dto: GuestPlayDto) {
    return this.rewards.guestPlay(token, dto.key, dto.session);
  }

  @Post('guest/wardrobe') wardrobe(
    @Headers('authorization') token: string,
    @Body() dto: WardrobeDto,
  ) {
    return this.rewards.guestWardrobe(token, dto);
  }

  @Get('guest/availability') availability(
    @Headers('x-pier-version') version: string,
    @Headers('authorization') token?: string,
  ) {
    return this.rewards.guestAvailability(token, version === '2');
  }
  @Get('guest/offer/:session/:milestone') async guestOffer(
    @Headers('x-pier-version') version: string,
    @Headers('x-pier-invites') invites: string,
    @Headers('authorization') token: string,
    @Param('session', ParseUUIDPipe) session: string,
    @Param('milestone', ParseIntPipe) milestone: number,
  ) {
    return this.rewards.guestOffer(token, session, milestone, version === '2', invites === 'time');
  }
  @Post('guest/ad') reserve(
    @Headers('x-pier-version') version: string,
    @Headers('x-pier-invites') invites: string,
    @Headers('authorization') token: string,
    @Body() dto: GuestTicketDto,
  ) {
    return this.rewards.guestTicket(
      token,
      dto.key,
      dto.session,
      dto.milestone,
      version === '2',
      invites === 'time',
    );
  }
  @Post('guest/status') status(
    @Headers('x-pier-version') version: string,
    @Headers('authorization') token: string,
    @Body() dto: BaitPurchaseDto,
  ) {
    return this.rewards.guestStatus(token, dto.key, version === '2');
  }

  @SkipThrottle()
  @Get('admob/ssv')
  @HttpCode(HttpStatus.OK)
  async admobSsv(@Req() req: Request): Promise<{ status: string }> {
    // Use the RAW query string (not parsed params) so the signature is checked
    // over the exact bytes AdMob signed.
    const qIndex = req.originalUrl.indexOf('?');
    const rawQuery = qIndex === -1 ? '' : req.originalUrl.slice(qIndex + 1);

    const result = await this.rewards.grantFromSsv(rawQuery);
    return { status: result.status };
  }
}
