import { SetMetadata } from '@nestjs/common';

export const SUPPORT_ONLY = 'support_only';

// For routes that return data about other people. JwtAuthGuard lets only the support account through.
export const SupportOnly = () => SetMetadata(SUPPORT_ONLY, true);
