import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseTransformInterceptor } from './common/interceptors/response-transform.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log', 'debug', 'verbose'],
  });

  const configService = app.get(ConfigService);
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const port = configService.get<number>('PORT', 3001);
  const appUrl = configService.get<string>('APP_URL', 'http://localhost:3000');

  const enableSwagger = configService.get('ENABLE_SWAGGER') === 'true';

  // ── Security ──────────────────────────────────────────────────────────────
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'https://res.cloudinary.com'],
          // Swagger UI requires unsafe-inline for its scripts and styles
          scriptSrc: enableSwagger ? ["'self'", "'unsafe-inline'"] : ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  // Permissions-Policy is not covered by helmet — restrict sensitive browser APIs
  app.use(
    (
      _req: unknown,
      res: { setHeader: (name: string, value: string) => void },
      next: () => void,
    ) => {
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      next();
    },
  );

  // ── CORS ──────────────────────────────────────────────────────────────────
  const extraOrigins = configService
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const allowedOrigins = [
    ...(nodeEnv === 'production'
      ? [
          'https://infaq.ng',
          'https://www.infaq.ng',
          'https://infaq.vercel.app',
          'http://localhost:3000',
        ]
      : [appUrl, 'http://localhost:3000', 'http://localhost:3001', 'http://localhost:3002']),
    ...extraOrigins,
  ];

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  });

  // ── Cookies ───────────────────────────────────────────────────────────────
  app.use(cookieParser());

  // ── Global prefix ─────────────────────────────────────────────────────────
  app.setGlobalPrefix('api/v1', { exclude: ['/'] });

  // ── Validation Pipe ───────────────────────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // ── Global Filters & Interceptors ─────────────────────────────────────────
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor(), new ResponseTransformInterceptor());

  // ── Swagger (development only) ────────────────────────────────────────────
  if (nodeEnv === 'development' || enableSwagger) {
    const config = new DocumentBuilder()
      .setTitle('infaq.ng API')
      .setDescription('Shariah-Compliant Donation Crowdfunding Platform API')
      .setVersion('1.0')
      .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
      .addCookieAuth('refresh_token')
      .addTag('Auth', 'Authentication & Authorization')
      .addTag('Campaigns', 'Campaign management')
      .addTag('Donations', 'Donation flows')
      .addTag('Payments', 'Payment webhooks')
      .addTag('Withdrawals', 'Withdrawal management')
      .addTag('Notifications', 'In-app notification management')
      .addTag('Admin', 'Admin operations')
      .addTag('KYC', 'KYC identity verification')
      .addTag('Uploads', 'File upload management')
      .addTag('Tickets', 'Support tickets & refund requests')
      .addTag('Contact', 'Contact us form')
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: { persistAuthorization: true, withCredentials: true },
    });

    logger.log(`Swagger docs: http://localhost:${port}/api/docs`);
  }

  // Graceful shutdown: drains active requests and closes Prisma + BullMQ workers
  // before the process exits on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  await app.listen(port);
  logger.log(`infaq.ng API running on port ${port} [${nodeEnv}]`);
}

bootstrap();
