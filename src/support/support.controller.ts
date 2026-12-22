import { SupportService } from './support.service';
import { CreateSupportMessageDto, QuickReplyDto } from './support.dto';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';
import { SupportConversationResult, SupportMessageResult, SupportTokenResult } from './support.interface';

@Controller('support')
export class SupportController {

  constructor(private readonly supportService: SupportService) {}

  @Get('token')
  @HttpCode(HttpStatus.OK)
  token(@Req() req: AuthenticatedRequest): Promise<SupportTokenResult> {
    return this.supportService.token(req);
  }

  // Public: there is no login, the token inside the support push is the proof. See the guard's excluded urls.
  @Post('actions/quick-reply')
  @HttpCode(HttpStatus.CREATED)
  quickReply(@Body() body: QuickReplyDto): Promise<SupportMessageResult> {
    return this.supportService.quickReply(body);
  }

  @Post('messages')
  @HttpCode(HttpStatus.CREATED)
  sendUserMessage(@Body() body: CreateSupportMessageDto, @Req() req: AuthenticatedRequest): Promise<SupportMessageResult> {
    return this.supportService.sendUserMessage(body, req);
  }

  @Get('messages')
  getMyMessages(@Req() req: AuthenticatedRequest): Promise<SupportMessageResult[]> {
    return this.supportService.getMyMessages(req);
  }

  @Patch('messages/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markMyMessagesRead(@Req() req: AuthenticatedRequest): Promise<void> {
    await this.supportService.markMyMessagesRead(req);
  }

  @Get('conversations')
  getConversations(@Req() req: AuthenticatedRequest): Promise<SupportConversationResult[]> {
    return this.supportService.getConversations(req);
  }

  @Get('conversations/:user_id/messages')
  getUserMessages(@Param('user_id', ParseIntPipe) user_id: number, @Req() req: AuthenticatedRequest): Promise<SupportMessageResult[]> {
    return this.supportService.getUserMessages(user_id, req);
  }

  @Post('conversations/:user_id/messages')
  @HttpCode(HttpStatus.CREATED)
  replyToUser(@Param('user_id', ParseIntPipe) user_id: number, @Body() body: CreateSupportMessageDto, @Req() req: AuthenticatedRequest): Promise<SupportMessageResult> {
    return this.supportService.replyToUser(user_id, body, req);
  }
}
