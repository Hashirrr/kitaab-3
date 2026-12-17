import { PushService } from './push.service';
import { SubscribePushDto, UnsubscribePushDto } from './push.dto';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Body, Controller, Delete, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';

@Controller('push')
export class PushController {

  constructor(private readonly pushService: PushService) {}

  @Post('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  async subscribe(@Body() body: SubscribePushDto, @Req() req: AuthenticatedRequest): Promise<void> {
    await this.pushService.subscribe(body, req);
  }

  @Delete('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unsubscribe(@Body() body: UnsubscribePushDto, @Req() req: AuthenticatedRequest): Promise<void> {
    await this.pushService.unsubscribe(body, req);
  }
}
