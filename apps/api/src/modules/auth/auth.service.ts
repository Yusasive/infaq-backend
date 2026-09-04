import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { User, Gender, UserRole as PrismaUserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';
import { v4 as uuidv4 } from 'uuid';

import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { isAdminRole } from '../../common/utils/role.util';
import {
  hashSHA256,
  encrypt,
  migrateEncryption,
  generateSecureToken,
} from '../../common/utils/crypto.util';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyMfaDto } from './dto/mfa.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password.dto';
import { JwtPayload, UserRole, EmailJobType } from '@infaq/types';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditCategory, AuditStatus } from '@prisma/client';

const BCRYPT_ROUNDS = 12;
const RESET_TOKEN_TTL_SECONDS = 3600; // 1 hour
const EMAIL_VERIFY_TOKEN_TTL_SECONDS = 86400; // 24 hours

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Registration ──────────────────────────────────────────────────────────

  async register(dto: RegisterDto, clientInfo?: ClientInfo): Promise<{ message: string }> {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) throw new ConflictException('Email is already registered');

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        firstName: dto.firstName,
        lastName: dto.lastName,
        isCampaigner: dto.isCampaigner ?? false,
      },
    });

    await this.sendEmailVerification(user);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_REGISTER,
      description: `New account registered (${user.email})`,
      ...clientInfo,
    });

    return { message: 'Registration successful. Please verify your email.' };
  }

  // ── Login ─────────────────────────────────────────────────────────────────

  async login(
    dto: LoginDto,
    clientInfo: ClientInfo,
    res: { cookie: (name: string, value: string, opts: object) => void },
  ): Promise<
    { accessToken: string; user: Partial<User> } | { tempToken: string; mfaRequired: true }
  > {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });

    if (!user || !user.passwordHash || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      await this.auditLogs.log({
        actorId: user?.id,
        actorEmail: dto.email,
        actorRole: user?.role,
        category: AuditCategory.AUTH,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        status: AuditStatus.FAILURE,
        description: `Login failed for ${dto.email}: invalid credentials`,
        ...clientInfo,
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.deletedAt) {
      await this.auditLogs.log({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        category: AuditCategory.AUTH,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        status: AuditStatus.FAILURE,
        description: `Login failed for ${dto.email}: account deactivated`,
        ...clientInfo,
      });
      throw new UnauthorizedException('Account has been deactivated');
    }

    // Email must be verified
    if (!user.emailVerified) {
      await this.auditLogs.log({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        category: AuditCategory.AUTH,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        status: AuditStatus.FAILURE,
        description: `Login failed for ${dto.email}: email not verified`,
        ...clientInfo,
      });
      throw new UnauthorizedException('Please verify your email before logging in');
    }

    // Admin MFA flow
    if (isAdminRole(user.role) && user.mfaEnabled) {
      const jti = uuidv4();
      const tempToken = this.jwtService.sign(
        { sub: user.id, email: user.email, purpose: 'mfa_challenge', jti },
        { expiresIn: '5m', secret: this.config.getOrThrow('JWT_MFA_SECRET') },
      );
      await this.auditLogs.log({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        category: AuditCategory.AUTH,
        action: AUDIT_ACTIONS.AUTH_MFA_CHALLENGE_ISSUED,
        description: `Password verified for ${user.email}, MFA challenge issued`,
        ...clientInfo,
      });
      return { tempToken, mfaRequired: true };
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const { accessToken, refreshToken } = await this.issueTokenPair(user);
    this.setRefreshCookie(res, refreshToken, user.role);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_LOGIN,
      description: `${user.email} logged in`,
      ...clientInfo,
    });

    return {
      accessToken,
      user: this.sanitizeUser(user),
    };
  }

  // ── MFA Verify ────────────────────────────────────────────────────────────

  async verifyMfa(
    dto: VerifyMfaDto,
    clientInfo: ClientInfo,
    res: { cookie: (name: string, value: string, opts: object) => void },
  ): Promise<{ accessToken: string; user: Partial<User> }> {
    let payload: { sub: string; purpose: string; jti?: string };
    try {
      payload = this.jwtService.verify(dto.tempToken, {
        secret: this.config.getOrThrow('JWT_MFA_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired MFA challenge');
    }

    if (payload.purpose !== 'mfa_challenge')
      throw new UnauthorizedException('Invalid token purpose');

    // Check if this tempToken has been invalidated after too many failed attempts
    if (payload.jti) {
      const blacklisted = await this.redis.get(`mfa-blacklist:${payload.jti}`);
      if (blacklisted) {
        throw new UnauthorizedException('MFA challenge has been invalidated. Please log in again.');
      }
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.mfaSecret) throw new UnauthorizedException('MFA not configured');

    const encryptionKey = this.config.getOrThrow('ENCRYPTION_KEY');
    const { plaintext: decryptedSecret, newCiphertext } = migrateEncryption(
      user.mfaSecret,
      encryptionKey,
    );

    // Silently upgrade legacy CBC-encrypted secrets to AES-GCM on first use
    if (newCiphertext) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { mfaSecret: newCiphertext },
      });
    }

    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(decryptedSecret) });
    const delta = totp.validate({ token: dto.totpCode, window: 1 });

    if (delta === null) {
      // Track failures per tempToken JTI; blacklist after 3 to prevent brute-force
      if (payload.jti) {
        const failKey = `mfa-fail:${payload.jti}`;
        const existing = await this.redis.get(failKey);
        const fails = existing ? parseInt(existing, 10) + 1 : 1;
        await this.redis.set(failKey, String(fails), 300);
        if (fails >= 3) {
          await this.redis.set(`mfa-blacklist:${payload.jti}`, '1', 300);
          throw new UnauthorizedException('Too many failed MFA attempts. Please log in again.');
        }
      }
      await this.auditLogs.log({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        category: AuditCategory.AUTH,
        action: AUDIT_ACTIONS.AUTH_MFA_VERIFY_FAILED,
        status: AuditStatus.FAILURE,
        description: `Invalid MFA code for ${user.email}`,
        ...clientInfo,
      });
      throw new UnauthorizedException('Invalid TOTP code');
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const { accessToken, refreshToken } = await this.issueTokenPair(user);
    this.setRefreshCookie(res, refreshToken, user.role);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_MFA_VERIFIED,
      description: `${user.email} completed MFA and logged in`,
      ...clientInfo,
    });

    return { accessToken, user: this.sanitizeUser(user) };
  }

  // ── Token Refresh ─────────────────────────────────────────────────────────

  async refreshToken(
    rawToken: string,
    res: { cookie: (name: string, value: string, opts: object) => void },
    clientInfo?: ClientInfo,
  ): Promise<{ accessToken: string }> {
    const tokenHash = hashSHA256(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });

    if (!stored || stored.expiresAt < new Date()) {
      if (stored) {
        // Reuse of an expired token is a strong theft signal — wipe all sessions and
        // alert the user so they know to change their password if they didn't do this.
        await this.invalidateAllUserTokens(stored.userId);
        const victimUser = await this.prisma.user.findUnique({ where: { id: stored.userId } });
        if (victimUser) {
          await this.notifications.enqueueEmail({
            type: EmailJobType.SECURITY_ALERT,
            to: victimUser.email,
            payload: {
              name: victimUser.firstName ?? 'User',
              loginUrl: `${this.config.get('APP_URL')}/login`,
            },
          });
          await this.auditLogs.log({
            actorId: victimUser.id,
            actorEmail: victimUser.email,
            actorRole: victimUser.role,
            category: AuditCategory.AUTH,
            action: AUDIT_ACTIONS.AUTH_TOKEN_THEFT_DETECTED,
            status: AuditStatus.FAILURE,
            description: `Expired refresh token reuse detected for ${victimUser.email} — all sessions invalidated`,
            ...clientInfo,
          });
        }
      }
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.prisma.user.findUnique({ where: { id: stored.userId } });
    if (!user) throw new UnauthorizedException('User not found');

    // Rotate: delete old token
    await this.prisma.refreshToken.delete({ where: { tokenHash } });

    const { accessToken, refreshToken } = await this.issueTokenPair(user);
    this.setRefreshCookie(res, refreshToken, user.role);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_TOKEN_REFRESHED,
      description: `Access token refreshed for ${user.email}`,
      ...clientInfo,
    });

    return { accessToken };
  }

  // ── Logout ────────────────────────────────────────────────────────────────

  async logout(
    jwtPayload: JwtPayload,
    rawRefreshToken: string | undefined,
    res: { clearCookie: (name: string, opts: object) => void },
    clientInfo?: ClientInfo,
  ): Promise<{ message: string }> {
    // Blacklist access token JTI
    const expMs = (jwtPayload.exp ?? 0) - Math.floor(Date.now() / 1000);
    if (expMs > 0) {
      await this.redis.setBlacklist(jwtPayload.jti, expMs);
    }

    // Delete refresh token
    if (rawRefreshToken) {
      const hash = hashSHA256(rawRefreshToken);
      await this.prisma.refreshToken.deleteMany({ where: { tokenHash: hash } }).catch(() => null);
    }

    res.clearCookie('refresh_token', { httpOnly: true, secure: true, sameSite: 'strict' });

    await this.auditLogs.log({
      actorId: jwtPayload.sub,
      actorEmail: jwtPayload.email,
      actorRole: jwtPayload.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_LOGOUT,
      description: `${jwtPayload.email} logged out`,
      ...clientInfo,
    });

    return { message: 'Logged out successfully' };
  }

  // ── Forgot Password ───────────────────────────────────────────────────────

  async forgotPassword(
    dto: ForgotPasswordDto,
    clientInfo?: ClientInfo,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });

    // Always return success to prevent user enumeration
    const message = 'If that email is registered, a reset link has been sent.';
    if (!user) return { message };

    const token = generateSecureToken();
    await this.redis.set(`reset:${token}`, user.id, RESET_TOKEN_TTL_SECONDS);

    await this.notifications.enqueueEmail({
      type: EmailJobType.PASSWORD_RESET,
      to: user.email,
      payload: {
        name: user.firstName ?? 'User',
        resetUrl: `${this.config.get('APP_URL')}/reset-password?token=${token}`,
        expiresInMinutes: 60,
      },
    });

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_PASSWORD_FORGOT_REQUESTED,
      description: `Password reset requested for ${user.email}`,
      ...clientInfo,
    });

    return { message };
  }

  // ── Reset Password ────────────────────────────────────────────────────────

  async resetPassword(
    dto: ResetPasswordDto,
    clientInfo?: ClientInfo,
  ): Promise<{ message: string }> {
    const userId = await this.redis.get(`reset:${dto.token}`);
    if (!userId) throw new BadRequestException('Reset token is invalid or has expired');

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    const user = await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
    await this.redis.del(`reset:${dto.token}`);

    // Invalidate all existing sessions
    await this.invalidateAllUserTokens(userId);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_PASSWORD_RESET,
      description: `Password reset via email token for ${user.email}`,
      ...clientInfo,
    });

    return { message: 'Password reset successfully. Please log in again.' };
  }

  // ── Email Verification ────────────────────────────────────────────────────

  async verifyEmail(token: string): Promise<{ message: string }> {
    const userId = await this.redis.get(`verify:${token}`);
    if (!userId) throw new BadRequestException('Verification link is invalid or has expired');

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerified: true },
    });
    if (!user) throw new BadRequestException('Verification link is invalid or has expired');

    if (!user.emailVerified) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { emailVerified: new Date() },
      });
    }

    // Token is intentionally left to expire via its own TTL rather than deleted here, so a
    // repeat GET on the same link (e.g. an email scanner/link-preview bot prefetching it before
    // the user clicks) is idempotent instead of leaving the human with a "invalid or expired"
    // error for an account that's actually already verified.
    return { message: 'Email verified successfully' };
  }

  async resendEmailVerification(email: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) {
      // Don't reveal if email exists or not for security
      return {
        message: 'If that email is registered and unverified, a verification link has been sent.',
      };
    }

    if (user.emailVerified) {
      // Do not reveal whether the email is registered or already verified
      return {
        message: 'If that email is registered and unverified, a verification link has been sent.',
      };
    }

    // Look up any existing pending token via the O(1) reverse mapping and delete it
    const existingToken = await this.redis.get(`verify-ref:${user.id}`);
    if (existingToken) {
      await this.redis.del(`verify:${existingToken}`);
      await this.redis.del(`verify-ref:${user.id}`);
    }

    await this.sendEmailVerification(user);
    return {
      message: 'If that email is registered and unverified, a verification link has been sent.',
    };
  }

  // ── Admin MFA Setup ───────────────────────────────────────────────────────

  async setupMfa(userId: string): Promise<{ qrCode: string; secret: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    if (user.mfaEnabled) {
      throw new ConflictException(
        'MFA is already active on this account. Use the SUPER_ADMIN reset endpoint to start over.',
      );
    }

    const encryptionKey = this.config.getOrThrow('ENCRYPTION_KEY');

    // If a secret was already stored (a previous call to setupMfa that was never confirmed),
    // re-derive the QR code from the existing secret instead of generating a new one.
    // This makes the endpoint idempotent and prevents the common mistake of scanning the
    // first QR code then calling setup again (which would silently overwrite the secret).
    let secretBase32: string;
    if (user.mfaSecret) {
      const { plaintext } = migrateEncryption(user.mfaSecret, encryptionKey);
      secretBase32 = plaintext;
    } else {
      const newSecret = new OTPAuth.Secret();
      secretBase32 = newSecret.base32;
      const encryptedSecret = encrypt(secretBase32, encryptionKey);
      await this.prisma.user.update({
        where: { id: userId },
        data: { mfaSecret: encryptedSecret },
      });
    }

    const totp = new OTPAuth.TOTP({
      issuer: 'infaq.ng',
      label: user.email,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });

    const qrCode = await QRCode.toDataURL(totp.toString());
    return { qrCode, secret: secretBase32 };
  }

  async confirmMfa(userId: string, totpCode: string, clientInfo?: ClientInfo): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.mfaSecret) throw new BadRequestException('MFA setup not initiated');

    const encryptionKey = this.config.getOrThrow('ENCRYPTION_KEY');
    const { plaintext: decryptedSecret, newCiphertext } = migrateEncryption(
      user.mfaSecret,
      encryptionKey,
    );
    if (newCiphertext) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { mfaSecret: newCiphertext },
      });
    }
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(decryptedSecret) });
    const delta = totp.validate({ token: totpCode, window: 2 });

    if (delta === null)
      throw new BadRequestException('Invalid TOTP code. Please scan the QR code again.');

    await this.prisma.user.update({ where: { id: userId }, data: { mfaEnabled: true } });

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_MFA_CONFIRMED,
      description: `MFA enabled for ${user.email}`,
      ...clientInfo,
    });
  }

  // ── Private Helpers ───────────────────────────────────────────────────────

  private async issueTokenPair(user: User): Promise<{ accessToken: string; refreshToken: string }> {
    const jti = uuidv4();
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role as UserRole,
      isCampaigner: user.isCampaigner,
      jti,
    };

    const accessToken = this.jwtService.sign(payload, {
      expiresIn: this.config.get('JWT_ACCESS_EXPIRY', '15m'),
      secret: this.config.getOrThrow('JWT_SECRET'),
    });

    const rawRefreshToken = generateSecureToken();
    const tokenHash = hashSHA256(rawRefreshToken);
    const refreshTtl = isAdminRole(user.role)
      ? 8 * 60 * 60 * 1000 // 8 hours
      : 7 * 24 * 60 * 60 * 1000; // 7 days

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + refreshTtl),
      },
    });

    // Enforce a cap of 5 concurrent sessions per user — delete oldest beyond the limit
    const MAX_SESSIONS = 5;
    const sessions = await this.prisma.refreshToken.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (sessions.length > MAX_SESSIONS) {
      const surplus = sessions.slice(0, sessions.length - MAX_SESSIONS).map((s) => s.id);
      await this.prisma.refreshToken.deleteMany({ where: { id: { in: surplus } } });
    }

    return { accessToken, refreshToken: rawRefreshToken };
  }

  private setRefreshCookie(
    res: { cookie: (name: string, value: string, opts: object) => void },
    token: string,
    role: PrismaUserRole,
  ) {
    const maxAge = isAdminRole(role) ? 8 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;

    res.cookie('refresh_token', token, {
      httpOnly: true,
      secure: this.config.get('NODE_ENV') === 'production',
      sameSite: 'strict',
      maxAge,
      path: '/api/v1/auth/refresh',
    });
  }

  private async sendEmailVerification(user: User): Promise<void> {
    const token = generateSecureToken();
    await this.redis.set(`verify:${token}`, user.id, EMAIL_VERIFY_TOKEN_TTL_SECONDS);
    // Reverse mapping so resend can delete the old token in O(1) without a SCAN
    await this.redis.set(`verify-ref:${user.id}`, token, EMAIL_VERIFY_TOKEN_TTL_SECONDS);

    await this.notifications.enqueueEmail({
      type: EmailJobType.EMAIL_VERIFICATION,
      to: user.email,
      payload: {
        name: user.firstName ?? 'User',
        verifyUrl: `${this.config.get('APP_URL')}/verify-email?token=${token}`,
      },
    });
  }

  async invalidateAllUserTokens(userId: string): Promise<void> {
    await this.prisma.refreshToken.deleteMany({ where: { userId } });
    // Fence out all access tokens issued before now. TTL matches the max access-token
    // lifetime (24h) so the key auto-expires and doesn't persist indefinitely.
    await this.redis.setUserRevocationFence(userId);
  }

  private sanitizeUser(user: User): Partial<User> {
    const { passwordHash: _passwordHash, mfaSecret: _mfaSecret, ...safe } = user;
    return safe;
  }

  // ── Profile ───────────────────────────────────────────────────────────────

  async getMe(userId: string): Promise<Partial<User>> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.deletedAt) throw new UnauthorizedException('Account has been deactivated');
    return this.sanitizeUser(user);
  }

  async updateProfile(
    userId: string,
    data: {
      firstName?: string;
      lastName?: string;
      phone?: string;
      avatarUrl?: string;
      bio?: string;
      dateOfBirth?: string;
      gender?: Gender;
      country?: string;
      city?: string;
    },
  ): Promise<Partial<User>> {
    const { dateOfBirth, bio, ...rest } = data;
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...rest,
        ...(bio !== undefined ? { bio: sanitizePlainText(bio) } : {}),
        ...(dateOfBirth ? { dateOfBirth: new Date(dateOfBirth) } : {}),
      },
    });
    return this.sanitizeUser(user);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    clientInfo?: ClientInfo,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const valid = await bcrypt.compare(currentPassword, user.passwordHash ?? '');
    if (!valid) throw new UnauthorizedException('Current password is incorrect');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
    await this.invalidateAllUserTokens(userId);

    await this.auditLogs.log({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.AUTH,
      action: AUDIT_ACTIONS.AUTH_PASSWORD_CHANGED,
      description: `Password changed by ${user.email}`,
      ...clientInfo,
    });

    return { message: 'Password changed successfully' };
  }
}
