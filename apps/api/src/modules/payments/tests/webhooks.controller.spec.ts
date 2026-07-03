import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

import { WebhooksController } from '../webhooks.controller';
import { PaystackService } from '../paystack.service';

function fakeRequest(bodyObj: Record<string, unknown>) {
  const raw = JSON.stringify(bodyObj);
  return {
    rawBody: Buffer.from(raw),
    body: bodyObj,
  } as any;
}

describe('WebhooksController.paystackWebhook', () => {
  let controller: WebhooksController;
  let paystack: DeepMockProxy<PaystackService>;
  let queue: DeepMockProxy<Queue>;

  beforeEach(() => {
    paystack = mockDeep<PaystackService>();
    queue = mockDeep<Queue>();
    const config = mockDeep<ConfigService>();

    controller = new WebhooksController(paystack, config, queue as any);
  });

  it('rejects a request with an invalid signature before enqueuing anything', async () => {
    (paystack.verifyWebhookSignature as any).mockReturnValue(false);
    const req = fakeRequest({ event: 'charge.success', data: { reference: 'INF-1' } });

    await expect(controller.paystackWebhook('bad-sig', req)).rejects.toThrow(UnauthorizedException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('enqueues the event for async processing once the signature is verified', async () => {
    (paystack.verifyWebhookSignature as any).mockReturnValue(true);
    const req = fakeRequest({ event: 'charge.success', data: { reference: 'INF-1' } });

    const result = await controller.paystackWebhook('good-sig', req);

    expect(result).toEqual({ received: true });
    expect(queue.add).toHaveBeenCalledWith(
      'paystack-event',
      expect.objectContaining({
        gateway: 'paystack',
        event: 'charge.success',
        data: { reference: 'INF-1' },
      }),
    );
  });

  it('verifies the signature against the raw body, not a re-serialized one', async () => {
    (paystack.verifyWebhookSignature as any).mockReturnValue(true);
    const req = fakeRequest({ event: 'charge.success', data: { reference: 'INF-1' } });

    await controller.paystackWebhook('good-sig', req);

    expect(paystack.verifyWebhookSignature).toHaveBeenCalledWith(
      req.rawBody.toString(),
      'good-sig',
    );
  });
});
