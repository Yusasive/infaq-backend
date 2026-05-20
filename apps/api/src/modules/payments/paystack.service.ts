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
  customer: { email: string };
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
      customer: { email: string };
    }>('GET', `/transaction/verify/${reference}`);

    return {
      status: data.status,
      reference: data.reference,
      amount: data.amount,
      currency: data.currency,
      gatewayResponse: data.gateway_response,
      channel: data.channel,
      metadata: data.metadata,
      customer: data.customer,
    };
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
  }): Promise<PaystackSubscriptionResponse> {
    const data = await this.request<{ subscription_code: string }>('POST', '/subscription', {
      customer: params.customerEmail,
      plan: params.planCode,
      start_date: params.startDate,
    });
    return { subscriptionCode: data.subscription_code };
  }

  // Paystack's /subscription/disable and /enable require the customer's email_token
  // (sent in subscription notification emails), NOT the subscription code.
  // We fetch it from the subscription detail endpoint before each manage call.
  private async getSubscriptionEmailToken(subscriptionCode: string): Promise<string> {
    const data = await this.request<{ email_token: string }>(
      'GET',
      `/subscription/${subscriptionCode}`,
    );
    return data.email_token;
  }

  async pauseSubscription(subscriptionCode: string): Promise<void> {
    const emailToken = await this.getSubscriptionEmailToken(subscriptionCode);
    await this.request('POST', '/subscription/disable', {
      code: subscriptionCode,
      token: emailToken,
    });
  }

  async resumeSubscription(subscriptionCode: string): Promise<void> {
    const emailToken = await this.getSubscriptionEmailToken(subscriptionCode);
    await this.request('POST', '/subscription/enable', {
      code: subscriptionCode,
      token: emailToken,
    });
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
    },
  ): Promise<void> {
    await this.request('PUT', `/subaccount/${code}`, {
      ...(params.settlementSchedule !== undefined && {
        settlement_schedule: params.settlementSchedule,
      }),
      ...(params.percentageCharge !== undefined && {
        percentage_charge: params.percentageCharge,
      }),
    });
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
