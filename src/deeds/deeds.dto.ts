import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import type { DeedAnalyticsType, HideType } from './deeds.interface';
import { ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min, Max, IsEnum, ValidateNested, IsBoolean, IsISO8601 } from 'class-validator';

const OptionalDate = () => applyDecorators(IsOptional(), IsISO8601());
const OptionalText = () => applyDecorators(IsOptional(), IsString(), IsNotEmpty());
const OptionalInt = () => applyDecorators(IsOptional(), Type(() => Number), IsInt());
const OptionalEnum = (values: string[]) => applyDecorators(IsOptional(), IsIn(values));
const OptionalBool = () => applyDecorators(IsOptional(), Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)), IsBoolean());

export class CreateDeedItemDto {
  @Min(1)
  @IsInt()
  @IsOptional()
  @Type(() => Number)
  parent_deed_item_id?: number;

  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @Min(0)
  @IsInt()
  @IsOptional()
  @Type(() => Number)
  display_order?: number;

  @IsString()
  @IsOptional()
  @IsIn(['none', 'hide_from_all', 'hide_from_graphs'])
  hide_type?: HideType;

  @IsArray()
  @IsOptional()
  @Type(() => CreateDeedItemDto)
  @ValidateNested({ each: true })
  children?: CreateDeedItemDto[];
}

export class ReorderDeedItemsDto {
  @Min(1)
  @IsInt()
  @IsOptional()
  @Type(() => Number)
  parent_deed_item_id?: number;

  @IsArray()
  @ArrayMinSize(1)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  display_order: number[];
}

export class UpdateDeedItemDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsEnum(['none', 'hide_from_all', 'hide_from_graphs'])
  hide_type?: HideType;
}

export class DeedAnalyticsDto {
  @IsString()
  @IsIn(['deeds_table', 'scales_table', 'records_table', 'category', 'users_association', 'visitors_association', 'parent_deed_association'])
  type: DeedAnalyticsType;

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
  deed_item_id?: number;

  @OptionalInt()
  deed_id?: number;

  @OptionalInt()
  scale_item_id?: number;

  @OptionalInt()
  record_id?: number;

  @OptionalInt()
  parent_deed_item_id?: number;

  @OptionalInt()
  display_order_min?: number;

  @OptionalInt()
  display_order_max?: number;

  @OptionalEnum(['none', 'hide_from_all', 'hide_from_graphs'])
  hide_type?: string;

  @OptionalDate()
  created_at_from?: string;

  @OptionalDate()
  created_at_to?: string;

  @OptionalEnum(['hasanaat', 'saiyyiaat'])
  category_type?: string;

  @OptionalInt()
  user_id?: number;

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