import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';

@Module({
  imports: [PushModule],
  providers: [NotificationsService],
  controllers: [NotificationsController]
})

export class NotificationsModule {}
