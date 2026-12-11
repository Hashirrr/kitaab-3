import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import type { VisitorAnalyticsType } from './visitors.interface';
import { IsIn, IsNotEmpty, IsString, Min, Max, IsInt, IsOptional, MinLength, IsEmail, IsBoolean, IsISO8601 } from 'class-validator';

const OptionalDate = () => applyDecorators(IsOptional(), IsISO8601());
const OptionalText = () => applyDecorators(IsOptional(), IsString(), IsNotEmpty());
const OptionalInt = () => applyDecorators(IsOptional(), Type(() => Number), IsInt());
const OptionalEnum = (values: string[]) => applyDecorators(IsOptional(), IsIn(values));
const OptionalBool = () => applyDecorators(IsOptional(), Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)), IsBoolean());

export class VisitorAnalyticsDto {
  @IsString()
  @IsIn([
    'summary',
    'users_association',
    'messages_association',
    'emails_association',
    'visitors_table',
    'visitor_messages_table',
    'visitor_emails_table'
  ])
  type!: VisitorAnalyticsType;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  anonymous_id?: string;

  @Type(() => Number)
  @Min(1)
  @IsInt()
  @IsOptional()
  page?: number;

  @Type(() => Number)
  @Min(1)
  @IsInt()
  @Max(100)
  @IsOptional()
  limit?: number;

  @OptionalInt()
  id?: number;

  @OptionalText()
  timezone?: string;

  @OptionalText()
  timezone_search?: string;

  @OptionalText()
  anonymous_id_search?: string;

  @OptionalEnum(['desktop', 'tablet', 'mobile'])
  device_type?: string;

  @OptionalInt()
  clicks_min?: number;

  @OptionalInt()
  clicks_max?: number;

  @OptionalInt()
  navigations_min?: number;

  @OptionalInt()
  navigations_max?: number;

  @OptionalInt()
  number_of_visits_min?: number;

  @OptionalInt()
  number_of_visits_max?: number;

  @OptionalDate()
  last_visited_from?: string;

  @OptionalDate()
  last_visited_to?: string;

  @OptionalInt()
  visitor_id?: number;

  @OptionalText()
  name?: string;

  @OptionalText()
  from_search?: string;

  @OptionalText()
  name_search?: string;

  @OptionalText()
  email?: string;

  @OptionalText()
  email_search?: string;

  @OptionalText()
  subject?: string;

  @OptionalText()
  subject_search?: string;

  @OptionalText()
  phone?: string;

  @OptionalText()
  phone_search?: string;

  @OptionalText()
  message_search?: string;

  @OptionalEnum(['male', 'female', 'prefer_not_to_say'])
  gender?: string;

  @OptionalDate()
  dob_from?: string;

  @OptionalDate()
  dob_to?: string;

  @OptionalBool()
  email_verified?: boolean;

  @OptionalBool()
  two_factor_enabled?: boolean;

  @OptionalDate()
  last_login_at_from?: string;

  @OptionalDate()
  last_login_at_to?: string;

  @OptionalDate()
  created_at_from?: string;

  @OptionalDate()
  created_at_to?: string;
}

export class TrackVisitorsDto {
  @IsString()
  @IsNotEmpty()
  timezone: string;

  @IsString()
  @IsNotEmpty()
  anonymous_id: string;

  @IsString()
  @IsIn(['desktop', 'tablet', 'mobile'])
  device_type: 'desktop' | 'tablet' | 'mobile';

  @Min(0)
  @IsInt()
  @IsOptional()
  clicks?: number;

  @Min(0)
  @IsInt()
  @IsOptional()
  navigations?: number;
}

export class VisitorEmailsDto {
  @IsString()
  @IsNotEmpty()
  anonymous_id: string;

  @IsEmail()
  @IsString()
  email: string;
}

export class VisitorMessagesDto {
  @IsString()
  @IsNotEmpty()
  anonymous_id: string;

  @IsString()
  name: string;

  @IsEmail()
  @IsString()
  email: string;

  @IsString()
  @IsNotEmpty()
  subject: string;

  @IsString()
  @IsOptional()
  phone: string;

  @IsString()
  @IsOptional()
  @MinLength(10)
  message: string;
}