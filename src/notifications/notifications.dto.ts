import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min, ValidateNested } from 'class-validator';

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
