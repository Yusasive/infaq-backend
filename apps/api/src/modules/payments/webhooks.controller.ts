import {
  Controller,
  Post,
  Headers,
  RawBodyRequest,
  Req,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiUnauthorizedResponse,
  ApiHeader,
} from '@nestjs/swagger';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Request } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import { SkipThrottle } from '@nestjs/throttler';

import { PaystackService } from './paystack.service';
import { Public } from '../../common/decorators/public.decorator';
import { WebhookJob } from '@infaq/types';
import { QUEUE_NAMES } from '../queue/queue.constants';
import { ConfigService } from '@nestjs/config';

// Never rate-limited: every request here is HMAC-signature-verified before anything else
// runs, so there's no abuse surface — but a false-positive 429 would silently drop a real
// payment confirmation from Paystack, which is far worse than any plausible flood risk.
@SkipThrottle()
@ApiTags('Payments')
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly paystackService: PaystackService,
    private readonly config: ConfigService,
    @InjectQueue(QUEUE_NAMES.WEBHOOK) private readonly webhookQueue: Queue<WebhookJob>,
  ) {}

  @Public()
  @Post('paystack')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Paystack webhook receiver (HMAC-SHA512 verified)',
    description:
      'Intended for Paystack servers only. Verifies signature then enqueues event via BullMQ.',
  })
  @ApiHeader({
    name: 'x-paystack-signature',
    required: true,
    description: 'HMAC-SHA512 of the raw request body',
  })
  @ApiOkResponse({ schema: { example: { received: true } } })
  @ApiUnauthorizedResponse({
    schema: { example: { statusCode: 401, message: 'Invalid webhook signature' } },
  })
  async paystackWebhook(
    @Headers('x-paystack-signature') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const rawBody = req.rawBody?.toString() ?? JSON.stringify(req.body);

    if (!this.paystackService.verifyWebhookSignature(rawBody, signature)) {
      this.logger.warn('Invalid Paystack webhook signature');
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody) as { event: string; data: Record<string, unknown> };

    // Return 200 immediately, process asynchronously via BullMQ
    await this.webhookQueue.add('paystack-event', {
      gateway: 'paystack',
      event: payload.event,
      data: payload.data,
      receivedAt: new Date().toISOString(),
    });

    return { received: true };
  }

  // ── Stripe webhook (Phase 2 scaffold) ─────────────────────────────────────
  // Full Stripe processing activates in Phase 2. This scaffold validates the
  // signature and enqueues the event so the webhook URL can be registered with
  // Stripe early — preventing missed events when the integration goes live.

  @Public()
  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Stripe webhook receiver — Phase 2 scaffold (Stripe-Signature verified)',
  })
  @ApiHeader({
    name: 'stripe-signature',
    required: true,
    description: 'Stripe webhook signature header (t=timestamp,v1=sig)',
  })
  @ApiOkResponse({ schema: { example: { received: true } } })
  @ApiUnauthorizedResponse({
    schema: { example: { statusCode: 401, message: 'Invalid Stripe webhook signature' } },
  })
  async stripeWebhook(
    @Headers('stripe-signature') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!secret) {
      // Stripe not yet configured — accept but don't process (Phase 2 activation)
      return { received: true };
    }

    if (!signature) {
      throw new UnauthorizedException('Missing Stripe-Signature header');
    }

    const rawBody = req.rawBody?.toString() ?? JSON.stringify(req.body);

    if (!this.verifyStripeSignature(rawBody, signature, secret)) {
      this.logger.warn('Invalid Stripe webhook signature');
      throw new UnauthorizedException('Invalid Stripe webhook signature');
    }

    const payload = JSON.parse(rawBody) as { type: string; data: Record<string, unknown> };

    await this.webhookQueue.add('stripe-event', {
      gateway: 'paystack', // reuse WebhookJob shape; 'stripe' added in Phase 2
      event: payload.type,
      data: payload.data,
      receivedAt: new Date().toISOString(),
    });

    return { received: true };
  }

  private verifyStripeSignature(payload: string, header: string, secret: string): boolean {
    try {
      const parts = Object.fromEntries(
        header.split(',').map((p) => {
          const [k, v] = p.split('=');
          return [k, v];
        }),
      );
      const timestamp = parts['t'];
      const v1Sig = parts['v1'];
      if (!timestamp || !v1Sig) return false;

      const signedPayload = `${timestamp}.${payload}`;
      const expected = createHmac('sha256', secret).update(signedPayload).digest('hex');

      return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(v1Sig, 'hex'));
    } catch {
      return false;
    }
  }
}
