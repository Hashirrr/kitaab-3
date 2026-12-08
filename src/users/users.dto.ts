import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import type { UserAnalyticsType } from './users.interface';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';

const OptionalDate = () => applyDecorators(IsOptional(), IsISO8601());
const OptionalText = () => applyDecorators(IsOptional(), IsString(), IsNotEmpty());
const OptionalInt = () => applyDecorators(IsOptional(), Type(() => Number), IsInt());
const OptionalEnum = (values: string[]) => applyDecorators(IsOptional(), IsIn(values));
const OptionalBool = () => applyDecorators(IsOptional(), Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)), IsBoolean());

export class UserAnalyticsDto {
  @IsString()
  @IsIn(['users_table', 'gender_ratio', 'age_distribution', 'visitors_association'])
  type: UserAnalyticsType;

  @IsInt()
  @IsNotEmpty()
  @IsOptional()
  @Type(() => Number)
  id?: string;

  @Min(1)
  @IsInt()
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @Min(1)
  @IsInt()
  @Max(100)
  @IsOptional()
  @Type(() => Number)
  limit?: number;

  @OptionalInt()
  visitor_id?: number;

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

  @OptionalText()
  anonymous_id?: string;

  @OptionalText()
  timezone?: string;

  @OptionalText()
  timezone_search?: string;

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
}