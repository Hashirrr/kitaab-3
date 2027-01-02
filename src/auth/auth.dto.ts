import { IsNotEmpty, IsString, MinLength, IsBoolean, IsDateString, IsIn, Length, Matches, IsEmail, IsBase64 } from 'class-validator';

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  current_password: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  new_password: string;
}

export class EmailVerifyQueryDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;
}

export class LoginDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  password: string;

  @IsString()
  @IsNotEmpty()
  anonymous_id: string;
}

export class OtpVerifyDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  @Length(4, 4)
  @Matches(/^\d{4}$/, { message: 'otp must be 4 digits' })
  otp: string;
}

export class ResendLinkDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;
}

export class ResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  new_password: string;

  @IsString()
  @IsNotEmpty()
  recovery_key: string;
}

export class SignupDto {
  @IsString()
  @IsNotEmpty()
  anonymous_id: string;

  // Encrypted in the browser: IV (12 bytes) + tag (16 bytes) + text, so it can never be shorter than this
  @IsBase64()
  @MinLength(40)
  full_name: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  password: string;

  @IsString()
  @IsNotEmpty()
  @IsIn(['male', 'female', 'prefer_not_to_say'])
  gender: string;

  @IsDateString()
  dob: string;

  // The master key is made in the browser and only arrives locked, once by the password and once by the recovery key
  @IsBase64()
  @Length(24, 24)
  key_salt: string;

  @IsBase64()
  @Length(16, 16)
  key_iv: string;

  @IsBase64()
  @Length(64, 64)
  encrypted_master_key: string;

  @IsBase64()
  @Length(24, 24)
  recovery_key_salt: string;

  @IsBase64()
  @Length(16, 16)
  recovery_key_iv: string;

  @IsBase64()
  @Length(64, 64)
  recovery_encrypted_master_key: string;
}

export class update2faDto {
  @IsBoolean()
  two_factor_enabled: boolean;
}