import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';

import { AuthModule } from './modules/auth/auth.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { CampaignVerificationModule } from './modules/campaign-verification/campaign-verification.module';
import { DonationsModule } from './modules/donations/donations.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { WithdrawalsModule } from './modules/withdrawals/withdrawals.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AdminModule } from './modules/admin/admin.module';
import { QueueModule } from './modules/queue/queue.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { PrismaService } from './common/services/prisma.service';
import { RedisService } from './common/services/redis.service';

@Module({
  imports: [
    // ── Config (global) ────────────────────────────────────────────────────
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
    }),

    // ── Rate Limiting ──────────────────────────────────────────────────────
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (_config: ConfigService) => ({
        throttlers: [
          { name: 'default', ttl: 60000, limit: 100 },
          { name: 'auth', ttl: 60000, limit: 5 },
          { name: 'donation', ttl: 60000, limit: 10 },
          { name: 'submit', ttl: 86400000, limit: 3 },
        ],
      }),
    }),

    // ── Feature Modules ────────────────────────────────────────────────────
    QueueModule,
    AuthModule,
    CampaignsModule,
    CampaignVerificationModule,
    DonationsModule,
    PaymentsModule,
    WithdrawalsModule,
    NotificationsModule,
    AdminModule,
    UploadsModule,
  ],
  providers: [PrismaService, RedisService],
  exports: [PrismaService, RedisService],
})
export class AppModule {}
