import { createHmac, timingSafeEqual } from 'crypto';
import { Injectable, BadGatewayException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CircuitBreaker } from '../../common/utils/circuit-breaker.util';

interface PaystackInitResponse {
  accessCode: string;
  authorizationUrl: string;
  reference: string;
}

interface PaystackVerifyResponse {
  status: string;
  reference: string;
  amount: number;
  currency: string;
  gatewayResponse: string;
  channel: string;
  metadata: Record<string, unknown>;
  customer: { email: string; customerCode?: string };
  subscriptionCode?: string;
  authorizationCode?: string;
  paidAt?: string;
}

interface PaystackPlanResponse {
  planCode: string;
}

interface PaystackSubscriptionResponse {
  subscriptionCode: string;
}

interface PaystackTransferResponse {
  transferCode: string;
  status: string;
}

interface PaystackBankAccount {
  accountName: string;
}

interface PaystackBank {
  name: string;
  code: string;
}

interface PaystackSubaccountResponse {
  subaccountCode: string;
}

interface PaystackCustomerResponse {
  customerCode: string;
}

interface PaystackDedicatedAccountResponse {
  accountId: string;
  accountNumber: string;
  accountName: string;
  bankName: string;
}

type SubaccountSettlementSchedule = 'auto' | 'weekly' | 'monthly' | 'manual';

@Injectable()
export class PaystackService {
  private readonly logger = new Logger(PaystackService.name);
  private readonly baseUrl = 'https://api.paystack.co';
  private readonly secretKey: string;

  // Circuit breaker: trips open after 5 consecutive Paystack API failures,
  // recovers after 60 seconds of OPEN state + 2 successful probes.
  private readonly breaker = new CircuitBreaker('Paystack', {
    failureThreshold: 5,
    successThreshold: 2,
    openDurationMs: 60_000,
  });

  constructor(private readonly config: ConfigService) {
    this.secretKey = this.config.getOrThrow<string>('PAYSTACK_SECRET_KEY');
  }

  getCircuitState() {
    return this.breaker.getState();
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    return this.breaker.execute(async () => {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
        },
        ...(body && { body: JSON.stringify(body) }),
      });

      const json = (await response.json()) as { status: boolean; message: string; data: T };

      if (!response.ok || !json.status) {
        this.logger.error(`Paystack API error [${method} ${path}]: ${json.message}`);
        throw new BadGatewayException(`Paystack error: ${json.message}`);
      }

      return json.data;
    });
  }

  async initializeTransaction(params: {
    email: string;
    amount: number;
    reference: string;
    metadata?: Record<string, unknown>;
    planCode?: string;
    subaccount?: string;
    bearer?: 'account' | 'subaccount' | 'all-proportional' | 'all';
  }): Promise<PaystackInitResponse> {
    const data = await this.request<{
      access_code: string;
      authorization_url: string;
      reference: string;
    }>('POST', '/transaction/initialize', {
      email: params.email,
      amount: params.amount,
      reference: params.reference,
      metadata: params.metadata ?? {},
      ...(params.planCode && { plan: params.planCode }),
      ...(params.subaccount && {
        subaccount: params.subaccount,
        bearer: params.bearer ?? 'account',
      }),
    });

    return {
      accessCode: data.access_code,
      authorizationUrl: data.authorization_url,
      reference: data.reference,
    };
  }

  async verifyTransaction(reference: string): Promise<PaystackVerifyResponse> {
    const data = await this.request<{
      status: string;
      reference: string;
      amount: number;
      currency: string;
      gateway_response: string;
      channel: string;
      metadata: Record<string, unknown>;
      customer: { email: string; customer_code?: string };
      authorization?: { authorization_code?: string };
      subscription?: { subscription_code: string };
      subscription_code?: string;
      paid_at?: string;
    }>('GET', `/transaction/verify/${reference}`);

    return {
      status: data.status,
      reference: data.reference,
      amount: data.amount,
      currency: data.currency,
      gatewayResponse: data.gateway_response,
      channel: data.channel,
      metadata: data.metadata,
      customer: {
        email: data.customer.email,
        customerCode: data.customer.customer_code,
      },
      authorizationCode: data.authorization?.authorization_code,
      subscriptionCode: data.subscription?.subscription_code ?? data.subscription_code,
      paidAt: data.paid_at,
    };
  }

  // customerCode: CUS_xxx (preferred) or customer email.
  // customerEmail: used for the client-side fallback filter when listing by plan only.
  async listSubscriptions(
    customerCode: string,
    planCode: string,
    customerEmail?: string,
  ): Promise<string | null> {
    const params = new URLSearchParams({ customer: customerCode, plan: planCode });
    const data = await this.request<
      Array<{ subscription_code: string; customer: { email: string } }>
    >('GET', `/subscription?${params.toString()}`);
    this.logger.debug(
      `listSubscriptions [customer=${customerCode} plan=${planCode}] found ${data.length} result(s)`,
    );
    if (data.length > 0) return data[0].subscription_code;

    // Fallback: list by plan only and match the customer email client-side.
    // Handles cases where Paystack didn't index the customer lookup immediately.
    const emailToMatch = customerEmail ?? customerCode;
    const byPlan = await this.request<
      Array<{ subscription_code: string; customer: { email: string } }>
    >('GET', `/subscription?plan=${planCode}&perPage=50`);
    this.logger.debug(
      `listSubscriptions plan-only fallback [plan=${planCode}] found ${byPlan.length} result(s)`,
    );
    return byPlan.find((s) => s.customer?.email === emailToMatch)?.subscription_code ?? null;
  }

  async createPlan(params: {
    name: string;
    amount: number;
    interval: 'weekly' | 'monthly';
  }): Promise<PaystackPlanResponse> {
    const data = await this.request<{ plan_code: string }>('POST', '/plan', {
      name: params.name,
      amount: params.amount,
      interval: params.interval,
    });
    return { planCode: data.plan_code };
  }

  async createSubscription(params: {
    customerEmail: string;
    planCode: string;
    startDate: string;
    authorizationCode?: string;
  }): Promise<PaystackSubscriptionResponse> {
    const data = await this.request<{ subscription_code: string }>('POST', '/subscription', {
      customer: params.customerEmail,
      plan: params.planCode,
      start_date: params.startDate,
      ...(params.authorizationCode && { authorization: params.authorizationCode }),
    });
    return { subscriptionCode: data.subscription_code };
  }

  // Paystack's /subscription/disable and /enable require the customer's email_token
  // (sent in subscription notification emails), NOT the subscription code.
  // We fetch it from the subscription detail endpoint before each manage call.
  private async fetchSubscription(subscriptionCode: string): Promise<{
    emailToken: string;
    planCode: string;
    authorizationCode: string;
    customerEmail: string;
  }> {
    const data = await this.request<{
      email_token: string;
      plan: { plan_code: string };
      authorization: { authorization_code: string };
      customer: { email: string };
    }>('GET', `/subscription/${subscriptionCode}`);
    return {
      emailToken: data.email_token,
      planCode: data.plan.plan_code,
      authorizationCode: data.authorization.authorization_code,
      customerEmail: data.customer.email,
    };
  }

  async pauseSubscription(subscriptionCode: string): Promise<void> {
    const { emailToken } = await this.fetchSubscription(subscriptionCode);
    await this.request('POST', '/subscription/disable', {
      code: subscriptionCode,
      token: emailToken,
    });
  }

  // Returns the active subscription code — may be a NEW code if the old
  // subscription was fully cancelled by Paystack (e.g. in test mode, or when
  // the non-renewing period expired). The caller should persist the new code.
  async resumeSubscription(subscriptionCode: string): Promise<string> {
    const sub = await this.fetchSubscription(subscriptionCode);
    try {
      await this.request('POST', '/subscription/enable', {
        code: subscriptionCode,
        token: sub.emailToken,
      });
      return subscriptionCode;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('cancelled')) {
        // Subscription is permanently cancelled (common in test mode after disable).
        // Re-create it using the same plan and card authorization.
        const next = new Date();
        next.setMonth(next.getMonth() + 1);
        const { subscriptionCode: newCode } = await this.createSubscription({
          customerEmail: sub.customerEmail,
          planCode: sub.planCode,
          authorizationCode: sub.authorizationCode,
          startDate: next.toISOString(),
        });
        return newCode;
      }
      throw err;
    }
  }

  async cancelSubscription(subscriptionCode: string): Promise<void> {
    await this.pauseSubscription(subscriptionCode);
  }

  async initiateTransfer(params: {
    amount: number;
    reference: string;
    recipientCode: string;
    reason: string;
  }): Promise<PaystackTransferResponse> {
    const data = await this.request<{ transfer_code: string; status: string }>(
      'POST',
      '/transfer',
      {
        source: 'balance',
        amount: params.amount,
        reference: params.reference,
        recipient: params.recipientCode,
        reason: params.reason,
      },
    );
    return { transferCode: data.transfer_code, status: data.status };
  }

  async createTransferRecipient(params: {
    accountNumber: string;
    bankCode: string;
    name: string;
  }): Promise<{ recipientCode: string }> {
    const data = await this.request<{ recipient_code: string }>('POST', '/transferrecipient', {
      type: 'nuban',
      name: params.name,
      account_number: params.accountNumber,
      bank_code: params.bankCode,
      currency: 'NGN',
    });
    return { recipientCode: data.recipient_code };
  }

  async createSubaccount(params: {
    businessName: string;
    bankCode: string;
    accountNumber: string;
    percentageCharge: number;
    description?: string;
    settlementSchedule?: SubaccountSettlementSchedule;
  }): Promise<PaystackSubaccountResponse> {
    const data = await this.request<{ subaccount_code: string }>('POST', '/subaccount', {
      business_name: params.businessName,
      bank_code: params.bankCode,
      account_number: params.accountNumber,
      percentage_charge: params.percentageCharge,
      settlement_schedule: params.settlementSchedule ?? 'manual',
      ...(params.description && { description: params.description }),
    });
    return { subaccountCode: data.subaccount_code };
  }

  async updateSubaccount(
    code: string,
    params: {
      settlementSchedule?: SubaccountSettlementSchedule;
      percentageCharge?: number;
      // The account Paystack settles this subaccount's funds into — must be changed together.
      bankCode?: string;
      accountNumber?: string;
    },
  ): Promise<void> {
    await this.request('PUT', `/subaccount/${code}`, {
      ...(params.settlementSchedule !== undefined && {
        settlement_schedule: params.settlementSchedule,
      }),
      ...(params.percentageCharge !== undefined && {
        percentage_charge: params.percentageCharge,
      }),
      ...(params.bankCode !== undefined && { settlement_bank: params.bankCode }),
      ...(params.accountNumber !== undefined && { account_number: params.accountNumber }),
    });
  }

  async createCustomer(params: {
    email: string;
    firstName: string;
    lastName: string;
    phone: string;
  }): Promise<PaystackCustomerResponse> {
    const data = await this.request<{ customer_code: string }>('POST', '/customer', {
      email: params.email,
      first_name: params.firstName,
      last_name: params.lastName,
      phone: params.phone,
    });
    return { customerCode: data.customer_code };
  }

  async createDedicatedAccount(params: {
    customerCode: string;
    subaccountCode?: string;
    preferredBank?: string;
  }): Promise<PaystackDedicatedAccountResponse> {
    // Paystack test-mode keys only support the "test-bank" DVA provider — "wema-bank" /
    // "titan-paystack" etc. are live-mode only and fail with "not available in test mode".
    // Auto-detect from the key prefix so this can't be misconfigured per environment.
    const defaultBank = this.secretKey.startsWith('sk_test_') ? 'test-bank' : 'wema-bank';

    const data = await this.request<{
      id: number;
      account_number: string;
      account_name: string;
      bank: { name: string };
    }>('POST', '/dedicated_account', {
      customer: params.customerCode,
      preferred_bank: params.preferredBank ?? defaultBank,
      ...(params.subaccountCode && { subaccount: params.subaccountCode }),
    });
    return {
      accountId: String(data.id),
      accountNumber: data.account_number,
      accountName: data.account_name,
      bankName: data.bank.name,
    };
  }

  // Unassigns a Dedicated Virtual Account — used when rotating a campaign's donation
  // account. Paystack keeps the account record but marks it unassigned/inactive; it no
  // longer forwards inbound transfers.
  async deactivateDedicatedAccount(accountId: string): Promise<void> {
    await this.request('DELETE', `/dedicated_account/${accountId}`);
  }

  async resolveAccountNumber(
    accountNumber: string,
    bankCode: string,
  ): Promise<PaystackBankAccount> {
    const params = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
    const data = await this.request<{ account_name: string }>(
      'GET',
      `/bank/resolve?${params.toString()}`,
    );
    return { accountName: data.account_name };
  }

  async listBanks(): Promise<PaystackBank[]> {
    const data = await this.request<Array<{ name: string; code: string }>>('GET', '/bank');
    return data.map((b) => ({ name: b.name, code: b.code }));
  }

  async getBalance(currency = 'NGN'): Promise<number> {
    const data = await this.request<Array<{ currency: string; balance: number }>>(
      'GET',
      '/balance',
    );
    const entry = data.find((b) => b.currency === currency);
    return entry?.balance ?? 0;
  }

  async listTransactions(
    params: {
      status?: 'success' | 'failed' | 'abandoned';
      perPage?: number;
      page?: number;
      from?: string;
      to?: string;
    } = {},
  ): Promise<{
    data: Array<{
      reference: string;
      amount: number;
      currency: string;
      status: string;
      createdAt: string;
      customer: { email: string; customerCode?: string };
      metadata: Record<string, unknown>;
    }>;
    meta: { total: number; page: number; pageCount: number };
  }> {
    const qs = new URLSearchParams({
      perPage: String(params.perPage ?? 100),
      page: String(params.page ?? 1),
      ...(params.status && { status: params.status }),
      ...(params.from && { from: params.from }),
      ...(params.to && { to: params.to }),
    });

    // Paystack's list endpoints return { status, data: [...], meta: {...} } at the
    // top level. The shared request() helper only returns json.data, so we fetch
    // directly here to capture both the array and the pagination meta.
    const response = await fetch(`${this.baseUrl}/transaction?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' },
    });

    const json = (await response.json()) as {
      status: boolean;
      message: string;
      data: Array<{
        reference: string;
        amount: number;
        currency: string;
        status: string;
        created_at: string;
        customer: { email: string; customer_code?: string };
        metadata: Record<string, unknown>;
      }>;
      meta: { total: number; page: number; pageCount: number };
    };

    if (!response.ok || !json.status) {
      throw new BadGatewayException(`Paystack error: ${json.message}`);
    }

    return {
      data: (json.data ?? []).map((t) => ({
        reference: t.reference,
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        createdAt: t.created_at,
        customer: { email: t.customer.email, customerCode: t.customer.customer_code },
        metadata: t.metadata ?? {},
      })),
      meta: json.meta ?? { total: 0, page: 1, pageCount: 1 },
    };
  }

  verifyWebhookSignature(body: string, signature: string): boolean {
    const webhookSecret = this.config.getOrThrow<string>('PAYSTACK_WEBHOOK_SECRET');
    const computed = createHmac('sha512', webhookSecret).update(body).digest('hex');
    try {
      // Constant-time comparison prevents timing-based HMAC oracle attacks
      return timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(signature, 'hex'));
    } catch {
      // Buffer lengths differ — signature is malformed
      return false;
    }
  }
}
