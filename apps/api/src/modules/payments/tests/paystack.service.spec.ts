import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { BadGatewayException } from '@nestjs/common';

import { PaystackService } from '../paystack.service';

const SECRET_KEY = 'sk_test_secret';
const WEBHOOK_SECRET = 'whsec_test_secret';

function makeService(secretKey: string = SECRET_KEY): PaystackService {
  const config = mockDeep<ConfigService>();
  (config.getOrThrow as any).mockImplementation((key: string) => {
    if (key === 'PAYSTACK_SECRET_KEY') return secretKey;
    if (key === 'PAYSTACK_WEBHOOK_SECRET') return WEBHOOK_SECRET;
    throw new Error(`unexpected config key: ${key}`);
  });
  return new PaystackService(config);
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

describe('PaystackService', () => {
  let service: PaystackService;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    service = makeService();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // ── Webhook signature verification ──────────────────────────────────────

  describe('verifyWebhookSignature', () => {
    it('accepts a signature computed with the correct webhook secret', () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'INF-1' } });
      const signature = createHmac('sha512', WEBHOOK_SECRET).update(body).digest('hex');

      expect(service.verifyWebhookSignature(body, signature)).toBe(true);
    });

    it('rejects a signature computed with the wrong secret', () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'INF-1' } });
      const signature = createHmac('sha512', 'wrong-secret').update(body).digest('hex');

      expect(service.verifyWebhookSignature(body, signature)).toBe(false);
    });

    it('rejects a signature for a tampered body', () => {
      const originalBody = JSON.stringify({ event: 'charge.success', data: { amount: 1000 } });
      const signature = createHmac('sha512', WEBHOOK_SECRET).update(originalBody).digest('hex');
      const tamperedBody = JSON.stringify({ event: 'charge.success', data: { amount: 999999 } });

      expect(service.verifyWebhookSignature(tamperedBody, signature)).toBe(false);
    });

    it('returns false instead of throwing for a malformed (non-hex / wrong-length) signature', () => {
      const body = JSON.stringify({ event: 'charge.success' });
      expect(service.verifyWebhookSignature(body, 'not-a-valid-signature')).toBe(false);
    });

    it('returns false for an empty signature', () => {
      expect(service.verifyWebhookSignature('{}', '')).toBe(false);
    });
  });

  // ── Request error handling ──────────────────────────────────────────────

  describe('request() error handling (via initializeTransaction)', () => {
    it('throws BadGatewayException when Paystack responds with a non-2xx status', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ status: false, message: 'Invalid key' }, false, 401),
      );

      await expect(
        service.initializeTransaction({ email: 'a@b.com', amount: 5000, reference: 'ref1' }),
      ).rejects.toThrow(BadGatewayException);
    });

    it('throws BadGatewayException when Paystack responds 200 but status:false', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ status: false, message: 'Duplicate reference' }, true, 200),
      );

      await expect(
        service.initializeTransaction({ email: 'a@b.com', amount: 5000, reference: 'ref1' }),
      ).rejects.toThrow(BadGatewayException);
    });
  });

  // ── Field mapping correctness ───────────────────────────────────────────

  describe('initializeTransaction', () => {
    it('sends snake_case params and maps the response back to camelCase', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            access_code: 'ACC_123',
            authorization_url: 'https://paystack.com/pay/ACC_123',
            reference: 'INF-1',
          },
        }),
      );

      const result = await service.initializeTransaction({
        email: 'donor@example.com',
        amount: 500000,
        reference: 'INF-1',
      });

      expect(result).toEqual({
        accessCode: 'ACC_123',
        authorizationUrl: 'https://paystack.com/pay/ACC_123',
        reference: 'INF-1',
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://api.paystack.co/transaction/initialize');
      const sentBody = JSON.parse(init.body);
      expect(sentBody).toMatchObject({
        email: 'donor@example.com',
        amount: 500000,
        reference: 'INF-1',
      });
      expect(init.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    });
  });

  describe('verifyTransaction', () => {
    it('maps a successful verification response, preferring nested subscription.subscription_code', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            status: 'success',
            reference: 'INF-1',
            amount: 500000,
            currency: 'NGN',
            gateway_response: 'Successful',
            channel: 'card',
            metadata: { campaignId: 'cmp_1' },
            customer: { email: 'donor@example.com', customer_code: 'CUS_1' },
            authorization: { authorization_code: 'AUTH_1' },
            subscription: { subscription_code: 'SUB_nested' },
            subscription_code: 'SUB_toplevel',
            paid_at: '2026-07-03T00:00:00.000Z',
          },
        }),
      );

      const result = await service.verifyTransaction('INF-1');

      expect(result.status).toBe('success');
      expect(result.amount).toBe(500000);
      expect(result.customer).toEqual({ email: 'donor@example.com', customerCode: 'CUS_1' });
      expect(result.authorizationCode).toBe('AUTH_1');
      expect(result.subscriptionCode).toBe('SUB_nested');
    });

    it('falls back to the top-level subscription_code when nested subscription is absent', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            status: 'success',
            reference: 'INF-2',
            amount: 100000,
            currency: 'NGN',
            gateway_response: 'Successful',
            channel: 'card',
            metadata: {},
            customer: { email: 'donor@example.com' },
            subscription_code: 'SUB_toplevel',
          },
        }),
      );

      const result = await service.verifyTransaction('INF-2');
      expect(result.subscriptionCode).toBe('SUB_toplevel');
    });
  });

  // ── Dedicated Virtual Account (persistent donation account) ───────────────

  describe('createCustomer', () => {
    it('maps the Paystack response to customerCode', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ status: true, message: 'ok', data: { customer_code: 'CUS_1' } }),
      );

      const result = await service.createCustomer({
        email: 'donation+cmp_1@infaq.ng',
        firstName: 'Campaign',
        lastName: 'Campaign',
        phone: '+2340000000000',
      });

      expect(result).toEqual({ customerCode: 'CUS_1' });
    });
  });

  describe('createDedicatedAccount', () => {
    it('defaults to "test-bank" when the secret key is test-mode (sk_test_...)', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            account_number: '1234567890',
            account_name: 'TEST-MANAGED-ACCOUNT',
            bank: { name: 'Test Bank' },
          },
        }),
      );

      await service.createDedicatedAccount({ customerCode: 'CUS_1' });

      const [, options] = fetchMock.mock.calls[0];
      const body = JSON.parse(options.body as string);
      expect(body.preferred_bank).toBe('test-bank');
    });

    it('defaults to "wema-bank" when the secret key is live-mode (sk_live_...)', async () => {
      const liveService = makeService('sk_live_secret');
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            account_number: '1234567890',
            account_name: 'A Campaign',
            bank: { name: 'Wema Bank' },
          },
        }),
      );

      await liveService.createDedicatedAccount({ customerCode: 'CUS_1' });

      const [, options] = fetchMock.mock.calls[0];
      const body = JSON.parse(options.body as string);
      expect(body.preferred_bank).toBe('wema-bank');
    });

    it('respects an explicit preferredBank override', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            account_number: '1234567890',
            account_name: 'A Campaign',
            bank: { name: 'Titan Bank' },
          },
        }),
      );

      await service.createDedicatedAccount({
        customerCode: 'CUS_1',
        preferredBank: 'titan-paystack',
      });

      const [, options] = fetchMock.mock.calls[0];
      const body = JSON.parse(options.body as string);
      expect(body.preferred_bank).toBe('titan-paystack');
    });

    it('includes the subaccount code when provided, for settlement routing', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            account_number: '1234567890',
            account_name: 'A Campaign',
            bank: { name: 'Test Bank' },
          },
        }),
      );

      await service.createDedicatedAccount({ customerCode: 'CUS_1', subaccountCode: 'ACCT_1' });

      const [, options] = fetchMock.mock.calls[0];
      const body = JSON.parse(options.body as string);
      expect(body.subaccount).toBe('ACCT_1');
    });

    it('maps the Paystack response to camelCase fields', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            id: 10335717,
            account_number: '1238459094',
            account_name: 'TEST-MANAGED-ACCOUNT',
            bank: { name: 'Test Bank' },
          },
        }),
      );

      const result = await service.createDedicatedAccount({ customerCode: 'CUS_1' });

      expect(result).toEqual({
        accountId: '10335717',
        accountNumber: '1238459094',
        accountName: 'TEST-MANAGED-ACCOUNT',
        bankName: 'Test Bank',
      });
    });
  });

  describe('deactivateDedicatedAccount', () => {
    it('sends a DELETE request to /dedicated_account/:id', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ status: true, message: 'ok', data: {} }));

      await service.deactivateDedicatedAccount('10335717');

      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe('https://api.paystack.co/dedicated_account/10335717');
      expect(options.method).toBe('DELETE');
    });

    it('throws BadGatewayException when Paystack rejects the request', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ status: false, message: 'Account not found' }, false, 404),
      );

      await expect(service.deactivateDedicatedAccount('bad_id')).rejects.toThrow(
        BadGatewayException,
      );
    });
  });

  // ── Balance lookup ───────────────────────────────────────────────────────

  describe('getBalance', () => {
    it('returns the balance for the matching currency', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: [
            { currency: 'USD', balance: 1000 },
            { currency: 'NGN', balance: 5_000_000 },
          ],
        }),
      );

      expect(await service.getBalance('NGN')).toBe(5_000_000);
    });

    it('returns 0 when no entry matches the requested currency', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: true,
          message: 'ok',
          data: [{ currency: 'USD', balance: 1000 }],
        }),
      );

      expect(await service.getBalance('NGN')).toBe(0);
    });
  });

  // ── Subscription resume: recreate-on-cancelled edge case ───────────────

  describe('resumeSubscription', () => {
    function mockFetchSubscription() {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          status: true,
          message: 'ok',
          data: {
            email_token: 'tok_123',
            plan: { plan_code: 'PLN_1' },
            authorization: { authorization_code: 'AUTH_1' },
            customer: { email: 'donor@example.com' },
          },
        }),
      );
    }

    it('returns the same subscription code when enable succeeds', async () => {
      mockFetchSubscription();
      fetchMock.mockResolvedValueOnce(jsonResponse({ status: true, message: 'ok', data: {} }));

      const result = await service.resumeSubscription('SUB_1');
      expect(result).toBe('SUB_1');
    });

    it('recreates the subscription when Paystack reports it as cancelled', async () => {
      mockFetchSubscription();
      // /subscription/enable fails because it was permanently cancelled
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ status: false, message: 'Subscription has been cancelled' }, true, 200),
      );
      // createSubscription call
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          status: true,
          message: 'ok',
          data: { subscription_code: 'SUB_NEW' },
        }),
      );

      const result = await service.resumeSubscription('SUB_1');
      expect(result).toBe('SUB_NEW');
    });

    it('rethrows when the enable call fails for a reason unrelated to cancellation', async () => {
      mockFetchSubscription();
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ status: false, message: 'Network timeout' }, true, 200),
      );

      await expect(service.resumeSubscription('SUB_1')).rejects.toThrow(BadGatewayException);
    });
  });
});
