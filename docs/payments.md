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

| Event               | Description                   |
| ------------------- | ----------------------------- |
| `charge.success`    | Donation payment confirmed    |
| `transfer.success`  | Withdrawal transfer completed |
| `transfer.failed`   | Withdrawal transfer failed    |
| `transfer.reversed` | Withdrawal transfer reversed  |

**Response** `200`

```json
{ "received": true }
```

> The endpoint always returns `200` immediately. Processing happens asynchronously via the `webhook` BullMQ queue.

**Error**

Returns `401 Unauthorized` if the signature is invalid.
