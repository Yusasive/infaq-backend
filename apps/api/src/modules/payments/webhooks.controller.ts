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
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Request } from 'express';

import { PaystackService } from './paystack.service';
import { Public } from '../../common/decorators/public.decorator';
import { WebhookJob } from '@infaq/types';
import { QUEUE_NAMES } from '../queue/queue.module';

@ApiTags('Payments')
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly paystackService: PaystackService,
    @InjectQueue(QUEUE_NAMES.WEBHOOK) private readonly webhookQueue: Queue<WebhookJob>,
  ) {}

  @Public()
  @Post('paystack')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Paystack webhook receiver (HMAC-SHA512 verified)' })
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
}
