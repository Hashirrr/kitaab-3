import { Controller, Get, HttpCode, HttpStatus, Req } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { SupportTokenResult } from './support.interface';
import { SupportService } from './support.service';

@Controller('support')
export class SupportController {

  constructor(private readonly supportService: SupportService) {}

  @Get('token')
  @HttpCode(HttpStatus.OK)
  token(@Req() req: AuthenticatedRequest): Promise<SupportTokenResult> {
    return this.supportService.token(req);
  }
}
