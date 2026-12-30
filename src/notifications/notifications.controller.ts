import { NotificationsService } from './notifications.service';
import { CreateDeedRecommendationDto, CreateNotificationDto, SameAsYesterdayDto } from './notifications.dto';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { SameAsYesterdayResult, CreateNotificationResult, CreateRecommendationsResult, NotificationResult, UnreadCountResult } from './notifications.interface';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';

@Controller('notifications')
export class NotificationsController {

  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  getMyNotifications(@Req() req: AuthenticatedRequest): Promise<NotificationResult[]> {
    return this.notificationsService.getMyNotifications(req);
  }

  @Get('unread-count')
  getUnreadCount(@Req() req: AuthenticatedRequest): Promise<UnreadCountResult> {
    return this.notificationsService.getUnreadCount(req);
  }

  // For the cron job: there is no login, the CRON_SECRET in the Authorization header is the proof. See the guard's excluded urls.
  @Get('daily-reminder')
  sendDailyReminder(@Req() req: AuthenticatedRequest): Promise<CreateNotificationResult> {
    return this.notificationsService.sendDailyReminder(req);
  }

  @Patch('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAllRead(@Req() req: AuthenticatedRequest): Promise<void> {
    await this.notificationsService.markAllRead(req);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  createNotification(@Body() body: CreateNotificationDto, @Req() req: AuthenticatedRequest): Promise<CreateNotificationResult> {
    return this.notificationsService.createNotification(body, req);
  }

  // Public: there is no login, the token inside the reminder push is the proof. See the guard's excluded urls.
  @Post('actions/same-as-yesterday')
  @HttpCode(HttpStatus.OK)
  sameAsYesterday(@Body() body: SameAsYesterdayDto): Promise<SameAsYesterdayResult> {
    return this.notificationsService.sameAsYesterday(body);
  }

  @Post('recommendations')
  @HttpCode(HttpStatus.CREATED)
  createDeedRecommendations(@Body() body: CreateDeedRecommendationDto, @Req() req: AuthenticatedRequest): Promise<CreateRecommendationsResult> {
    return this.notificationsService.createDeedRecommendations(body, req);
  }

  @Patch(':notification_id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(@Param('notification_id', ParseIntPipe) notification_id: number, @Req() req: AuthenticatedRequest): Promise<void> {
    await this.notificationsService.markRead(notification_id, req);
  }

  @Patch(':notification_id/dismiss')
  @HttpCode(HttpStatus.NO_CONTENT)
  async dismiss(@Param('notification_id', ParseIntPipe) notification_id: number, @Req() req: AuthenticatedRequest): Promise<void> {
    await this.notificationsService.dismiss(notification_id, req);
  }
}
