import { SetMetadata } from '@nestjs/common';

// Lets an admin-role request through AdminIdentityGuard's mfaEnabled check.
// Routes an admin needs to reach *before* MFA is enabled (setup/confirm) or
// regardless of MFA state (me/logout) must carry this, otherwise no admin
// could ever clear the check in the first place.
export const SKIP_MFA_CHECK_KEY = 'skipMfaCheck';
export const SkipMfaCheck = () => SetMetadata(SKIP_MFA_CHECK_KEY, true);
