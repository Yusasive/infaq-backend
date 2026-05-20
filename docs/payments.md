# Payments

Base path: `/api/v1`

---

## POST `/webhooks/paystack`

Paystack webhook receiver. Verifies the HMAC-SHA512 signature and enqueues the event for async processing via BullMQ.

- Auth: Public (HMAC-SHA512 signature verification via `x-paystack-signature` header)

> ⚠️ This endpoint is intended for Paystack servers only. Do not call it directly.

**Headers**

| Header                 | Required | Description                                                         |
| ---------------------- | -------- | ------------------------------------------------------------------- |
| `x-paystack-signature` | ✅       | HMAC-SHA512 of the raw request body using `PAYSTACK_WEBHOOK_SECRET` |

**Request Body**

Raw JSON payload sent by Paystack. Example:

```json
{
  "event": "charge.success",
  "data": {
    "reference": "INF-xxxxxxxxxxxx",
    "amount": 50000,
    "status": "success"
  }
}
```

**Supported Events**

| Event                 | Description                                                       |
| --------------------- | ----------------------------------------------------------------- |
| `charge.success`      | Donation payment confirmed — marks donation SUCCESSFUL            |
| `subscription.charge` | Recurring donation charged — creates a new Donation record        |
| `transfer.success`    | Legacy withdrawal transfer completed — marks withdrawal DISBURSED |
| `transfer.failed`     | Legacy withdrawal transfer failed — marks withdrawal FAILED       |
| `transfer.reversed`   | Legacy withdrawal transfer reversed                               |

**Response** `200`

```json
{ "received": true }
```

> The endpoint always returns `200` immediately. Processing happens asynchronously via the `webhook` BullMQ queue.

**Error**

Returns `401 Unauthorized` if the signature is invalid.

---

## Paystack Subaccount Model

Each campaign that goes `LIVE` is assigned a dedicated **Paystack subaccount**. This provides gateway-level per-campaign transaction tracking and fund isolation.

### How it works

```
Campaign approved (UNDER_REVIEW → LIVE)
       ↓
Paystack subaccount created automatically
  - settlement_schedule: manual  (nothing auto-disburses)
  - percentage_charge: PLATFORM_FEE_PERCENT (default 0)
  - subaccountCode stored on Campaign

Donor donates to Campaign
       ↓
Paystack transaction tagged with campaign's subaccountCode
  - bearer: 'account'  (Infaq absorbs Paystack transaction fee)
  - funds accumulate in subaccount

Admin approves withdrawal
       ↓
Paystack subaccount settlement triggered (schedule → auto)
  - Paystack disburses accumulated balance to campaign bank (T+1)
```

### Platform fee

Controlled by the `PLATFORM_FEE_PERCENT` environment variable (default `0`).

| Value | Behaviour                                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------------------------- |
| `0`   | No split — all donation funds go to the subaccount. Infaq earns no automatic fee.                                       |
| `3`   | 3% of each donation goes to Infaq's main Paystack account automatically. Remaining 97% goes to the campaign subaccount. |

### Legacy campaigns

Campaigns approved before subaccounts were introduced have no `subaccountCode`. Their withdrawal disbursement uses the legacy path: a Paystack `TransferRecipient` is created from stored bank details and a direct transfer is initiated from Infaq's main Paystack balance.
