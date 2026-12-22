import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { SupportService } from './support.service';
import { SupportController } from './support.controller';

@Module({
  imports: [NotificationsModule],
  providers: [SupportService],
  controllers: [SupportController]
})

export class SupportModule {}
