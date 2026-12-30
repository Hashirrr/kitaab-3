import { Transform, Type } from 'class-transformer';
import { MaxLength, ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Matches, Min, ValidateIf, ValidateNested } from 'class-validator';

const Trimmed = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class RecommendationChildDto {
  @IsString()
  @IsNotEmpty()
  @Trimmed()
  name: string;

  @Min(0)
  @IsInt()
  @IsOptional()
  @Type(() => Number)
  display_order?: number;
}

export class RecommendationDeedDto {
  @IsString()
  @IsNotEmpty()
  @Trimmed()
  name: string;

  @IsString()
  @IsOptional()
  @Trimmed()
  description?: string;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => RecommendationChildDto)
  children?: RecommendationChildDto[];
}

export class RecommendationScaleDto {
  @IsIn(['scale', 'count'])
  type: 'scale' | 'count';

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => RecommendationChildDto)
  items?: RecommendationChildDto[];
}

export class RecommendationLabelsDto {
  @IsString()
  @IsOptional()
  @Trimmed()
  children?: string;

  @IsString()
  @IsOptional()
  @Trimmed()
  scale?: string;
}

export class RecommendationDataDto {
  // Stable id for this recommendation. A user is never sent the same key twice.
  @IsString()
  @IsNotEmpty()
  @Trimmed()
  key: string;

  @IsIn(['hasanaat', 'saiyyiaat'])
  category: 'hasanaat' | 'saiyyiaat';

  @ValidateNested()
  @Type(() => RecommendationDeedDto)
  deed: RecommendationDeedDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => RecommendationLabelsDto)
  labels?: RecommendationLabelsDto;

  @ValidateNested()
  @Type(() => RecommendationScaleDto)
  scale: RecommendationScaleDto;
}

export class CreateDeedRecommendationDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  @Min(1, { each: true })
  user_ids: number[];

  // Written copy for this recommendation. When left out, a title and description are built from data.
  @IsString()
  @IsOptional()
  @Trimmed()
  title?: string;

  @IsString()
  @IsOptional()
  @Trimmed()
  description?: string;

  @ValidateNested()
  @Type(() => RecommendationDataDto)
  data: RecommendationDataDto;
}

export const NOTIFICATION_TYPES = ['deed_recommendation', 'daily_reminder'] as const;
export type CreatableNotificationType = typeof NOTIFICATION_TYPES[number];

export class DailyReminderDataDto {
  // One reminder per user per key. Left out, it is daily-reminder-<today>, so one per day.
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @Trimmed()
  key: string;

  // A path inside the app. Never an outside address. Left out, it is /records.
  @IsString()
  @IsOptional()
  @Matches(/^\/(?!\/)/, { message: 'url must be a path starting with a single /' })
  @Trimmed()
  url: string;
}

// One endpoint for every kind of notification. What data must contain depends on type.
export class CreateNotificationDto {
  @IsIn(NOTIFICATION_TYPES)
  type: CreatableNotificationType;

  // A daily reminder can leave this out to reach every user. null and an empty list are refused, never read as everyone.
  @ValidateIf((body: CreateNotificationDto) => body.user_ids !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  @Min(1, { each: true })
  user_ids?: number[];

  @IsString()
  @IsOptional()
  @Trimmed()
  title?: string;

  @IsString()
  @IsOptional()
  @Trimmed()
  description?: string;

  // Required for a recommendation. A daily reminder can leave it out.
  @IsObject()
  @IsOptional()
  data?: Record<string, unknown>;
}

// Sent by the service worker when the user taps "Same as Yesterday" on a reminder push. There is no login here:
// the token that came inside that push is what proves who it is for.
export class SameAsYesterdayDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  token: string;

  // The device's own date, because "today" depends on the user's timezone.
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date: string;
}
