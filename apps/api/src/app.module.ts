import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';

import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { AuthModule } from './modules/auth/auth.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { CampaignVerificationModule } from './modules/campaign-verification/campaign-verification.module';
import { DonationsModule } from './modules/donations/donations.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { WithdrawalsModule } from './modules/withdrawals/withdrawals.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AdminModule } from './modules/admin/admin.module';
import { KycModule } from './modules/kyc/kyc.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { ContactModule } from './modules/contact/contact.module';
import { QueueModule } from './modules/queue/queue.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { HealthModule } from './modules/health/health.module';
import { AdminMessagesModule } from './modules/admin-messages/admin-messages.module';
import { BlogModule } from './modules/blog/blog.module';
import { RamadanModule } from './modules/ramadan/ramadan.module';
import { PrismaService } from './common/services/prisma.service';
import { RedisService } from './common/services/redis.service';
import { RedisModule } from './common/services/redis.module';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { CorrelationIdMiddleware } from './common/middleware/correlation-id.middleware';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from './modules/auth/guards/roles.guard';
import { AdminIdentityGuard } from './modules/auth/guards/admin-identity.guard';

@Module({
  controllers: [AppController],
  imports: [
    // ── Config (global) ────────────────────────────────────────────────────
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
    }),
    RedisModule,

    // ── Structured logging ───────────────────────────────────────────────────
    // Overrides @nestjs/common's Logger globally (see main.ts's app.useLogger),
    // so every existing `new Logger(X.name)` call across the codebase starts
    // emitting structured JSON instead of plain console text, with no changes
    // needed at the call sites. autoLogging is off because LoggingInterceptor
    // already emits one access-log line per request; correlating that line
    // (and error logs) with X-Request-ID is done explicitly via the
    // `[cid:...]` tag rather than pino-http's automatic per-request context,
    // which doesn't propagate through Nest's RxJS interceptor pipeline here.
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const nodeEnv = config.get<string>('NODE_ENV', 'development');
        return {
          pinoHttp: {
            autoLogging: false,
            level: config.get<string>('LOG_LEVEL', nodeEnv === 'production' ? 'info' : 'debug'),
            // Never let a JWT or session cookie end up in log output.
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'res.headers["set-cookie"]',
              ],
              censor: '[REDACTED]',
            },
            transport:
              nodeEnv === 'development'
                ? { target: 'pino-pretty', options: { singleLine: true, colorize: true } }
                : undefined,
          },
        };
      },
    }),

    // ── Rate Limiting ──────────────────────────────────────────────────────
    // IMPORTANT: ThrottlerGuard checks a route against EVERY named throttler below,
    // not just the one its own @Throttle() decorator names — @Throttle({ auth: {...} })
    // only overrides the 'auth' entry FOR THAT ROUTE; the route is still also checked
    // against 'donation' and 'submit' using THEIR module-level defaults, unless those
    // are skipped too. So the baseline here must be a harmless, non-binding ceiling
    // (same as 'default') for every named throttler — the real, tight limits live on
    // the specific @Throttle(...) decorators in auth.controller.ts / campaigns.controller.ts
    // / donations.controller.ts, which override both limit AND ttl for that one route.
    // Do NOT tighten the baselines below — that would rate-limit every unmarked route
    // in the app (e.g. GET /campaigns) down to whatever the strictest baseline is.
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        // Distributed Redis-backed rate limiting so limits hold across multiple ECS tasks.
        storage: new RedisThrottlerStorage(redis),
        throttlers: [
          { name: 'default', ttl: 60000, limit: 100 },
          { name: 'auth', ttl: 60000, limit: 100 },
          { name: 'donation', ttl: 60000, limit: 100 },
          { name: 'submit', ttl: 60000, limit: 100 },
        ],
      }),
    }),

    // ── Feature Modules ────────────────────────────────────────────────────
    QueueModule,
    AuditLogsModule,
    AuthModule,
    CampaignsModule,
    CampaignVerificationModule,
    DonationsModule,
    PaymentsModule,
    WithdrawalsModule,
    NotificationsModule,
    AdminModule,
    KycModule,
    TicketsModule,
    ContactModule,
    AdminMessagesModule,
    UploadsModule,
    BlogModule,
    RamadanModule,
    HealthModule,
  ],
  providers: [
    PrismaService,
    RedisService,
    // Order matters — Nest runs multiple APP_GUARDs in registration order.
    // ThrottlerGuard runs FIRST so flood traffic (e.g. a scripted registration/campaign
    // spam attack) gets rejected before spending any JWT-verification or DB work on it,
    // and so it applies uniformly to unauthenticated routes like /auth/register too.
    // The @Throttle(...) decorators already exist on individual routes (auth, campaign
    // submit, donation, contact) — this guard is what actually enforces them; without it
    // registered, those decorators are inert.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Fail-closed by default: every route requires a valid JWT + admin identity
    // re-validation unless explicitly opted out with @Public(), instead of relying
    // on every controller remembering to add @UseGuards(...). RolesGuard/AdminIdentityGuard
    // both read `request.user`, which JwtAuthGuard must set first.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: AdminIdentityGuard },
  ],
  exports: [PrismaService, RedisService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Attach X-Request-ID to every request for end-to-end log correlation
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
  }
}
