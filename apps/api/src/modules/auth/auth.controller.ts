import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Query,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';

import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyMfaDto, ConfirmMfaDto } from './dto/mfa.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { SkipMfaCheck } from '../../common/decorators/skip-mfa-check.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtPayload } from '@infaq/types';

@ApiTags('Auth')
@Controller('auth')
@UseGuards(JwtAuthGuard)
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ auth: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Register a new user' })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          email: 'user@example.com',
          role: 'DONOR',
          isCampaigner: false,
          createdAt: '2026-05-20T12:00:00.000Z',
        },
      },
    },
  })
  register(@Body() dto: RegisterDto, @ClientInfo() clientInfo: ClientInfo) {
    return this.authService.register(dto, clientInfo);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ auth: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Login and receive tokens' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          user: {
            id: 'cuid_example',
            email: 'user@example.com',
            role: 'DONOR',
            isCampaigner: false,
          },
        },
      },
    },
  })
  login(
    @Body() dto: LoginDto,
    @ClientInfo() clientInfo: ClientInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.login(dto, clientInfo, res);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ auth: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify TOTP code after admin password check' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          user: { id: 'cuid_example', email: 'admin@infaq.ng', role: 'ADMIN' },
        },
      },
    },
  })
  @ApiUnauthorizedResponse({
    schema: { example: { statusCode: 401, message: 'Invalid TOTP code' } },
  })
  verifyMfa(
    @Body() dto: VerifyMfaDto,
    @ClientInfo() clientInfo: ClientInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.verifyMfa(dto, clientInfo, res);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Rotate refresh token and get new access token' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
      },
    },
  })
  refresh(
    @Req() req: Request,
    @ClientInfo() clientInfo: ClientInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = req.cookies?.['refresh_token'];
    if (!token) {
      throw new UnauthorizedException('No refresh token provided');
    }
    return this.authService.refreshToken(token, res, clientInfo);
  }

  @SkipMfaCheck()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Logout and blacklist access token' })
  @ApiOkResponse({ schema: { example: { success: true, message: 'Logged out' } } })
  logout(
    @CurrentUser() user: JwtPayload,
    @Req() req: Request,
    @ClientInfo() clientInfo: ClientInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const refreshToken = req.cookies?.['refresh_token'];
    return this.authService.logout(user, refreshToken, res, clientInfo);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ auth: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Send password reset email' })
  @ApiOkResponse({
    schema: {
      example: { success: true, message: 'If that account exists, a reset link has been sent.' },
    },
  })
  forgotPassword(@Body() dto: ForgotPasswordDto, @ClientInfo() clientInfo: ClientInfo) {
    return this.authService.forgotPassword(dto, clientInfo);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password using token from email' })
  @ApiOkResponse({ schema: { example: { success: true, message: 'Password reset successful.' } } })
  resetPassword(@Body() dto: ResetPasswordDto, @ClientInfo() clientInfo: ClientInfo) {
    return this.authService.resetPassword(dto, clientInfo);
  }

  @Public()
  @Get('verify-email')
  @ApiOperation({ summary: 'Verify email address using token from email' })
  @ApiOkResponse({
    schema: { example: { success: true, message: 'Email verified successfully.' } },
  })
  verifyEmail(@Query('token') token: string) {
    if (!token) {
      throw new BadRequestException('Verification token is required');
    }
    return this.authService.verifyEmail(token);
  }

  @Public()
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @Throttle({ auth: { limit: 3, ttl: 60000 } })
  @ApiOperation({ summary: 'Resend email verification link' })
  @ApiBody({
    schema: {
      example: { email: 'user@example.com' },
      properties: { email: { type: 'string', format: 'email' } },
      required: ['email'],
    },
  })
  @ApiOkResponse({ schema: { example: { success: true, message: 'Verification email sent.' } } })
  resendVerification(@Body('email') email: string) {
    if (!email) {
      throw new BadRequestException('Email is required');
    }
    return this.authService.resendEmailVerification(email);
  }

  @SkipMfaCheck()
  @Post('mfa/setup')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Initiate MFA setup (admin only) — returns QR code' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          qrCode: 'data:image/png;base64,iVBORw0KGgo...',
          secret: 'JBSWY3DPEHPK3PXP',
        },
      },
    },
  })
  setupMfa(@CurrentUser() user: JwtPayload) {
    return this.authService.setupMfa(user.sub);
  }

  @SkipMfaCheck()
  @Post('mfa/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Confirm MFA is working with a TOTP code' })
  @ApiOkResponse({ schema: { example: { success: true, message: 'MFA enabled successfully.' } } })
  confirmMfa(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ConfirmMfaDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.authService.confirmMfa(user.sub, dto.totpCode, clientInfo);
  }

  @SkipMfaCheck()
  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          email: 'user@example.com',
          firstName: 'Yusuf',
          lastName: 'Abdullahi',
          role: 'DONOR',
          isCampaigner: false,
          emailVerified: '2026-05-20T12:00:00.000Z',
          mfaEnabled: false,
          createdAt: '2026-05-20T12:00:00.000Z',
        },
      },
    },
  })
  getMe(@CurrentUser() user: JwtPayload) {
    return this.authService.getMe(user.sub);
  }

  @Patch('profile')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update user profile' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          firstName: 'Yusuf',
          lastName: 'Abdullahi',
          phone: '+2348012345678',
          avatarUrl: 'https://example.com/avatar.jpg',
          bio: 'A passionate donor.',
          dateOfBirth: '1995-06-15T00:00:00.000Z',
          gender: 'MALE',
          country: 'Nigeria',
          city: 'Lagos',
        },
      },
    },
  })
  updateProfile(@CurrentUser() user: JwtPayload, @Body() body: UpdateProfileDto) {
    return this.authService.updateProfile(user.sub, body);
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Change password (invalidates all sessions)' })
  @ApiBody({
    schema: {
      example: { currentPassword: 'OldPass123!', newPassword: 'NewPass456!' },
      properties: {
        currentPassword: { type: 'string' },
        newPassword: { type: 'string' },
      },
      required: ['currentPassword', 'newPassword'],
    },
  })
  @ApiOkResponse({
    schema: {
      example: { success: true, message: 'Password changed. All sessions have been invalidated.' },
    },
  })
  changePassword(
    @CurrentUser() user: JwtPayload,
    @Body() body: { currentPassword: string; newPassword: string },
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.authService.changePassword(
      user.sub,
      body.currentPassword,
      body.newPassword,
      clientInfo,
    );
  }
}
