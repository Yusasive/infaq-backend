# Withdrawals

Base path: `/api/v1/admin/withdrawals`

All endpoints require:

- Bearer token (required)
- Role: `ADMIN` or `SUPER_ADMIN`
- MFA verified session

---

## POST `/admin/withdrawals`

Create a withdrawal request for a campaign.

**Request Body**

| Field         | Type   | Required | Description                    |
| ------------- | ------ | -------- | ------------------------------ |
| `campaignId`  | string | true     | Target campaign ID             |
| `amountKobo`  | number | true     | Amount in kobo, min 1          |
| `milestoneId` | string | false    | Link withdrawal to a milestone |
| `notes`       | string | false    | Internal notes                 |

**Response** `201`

```json
{
  "success": true,
  "data": { "id": "...", "status": "PENDING", "amountKobo": 500000 }
}
```

---

## GET `/admin/withdrawals`

List all withdrawal requests, optionally filtered by status.

**Query Params**

| Param    | Type                    | Required | Description      |
| -------- | ----------------------- | -------- | ---------------- |
| `page`   | number                  | false    | Default: `1`     |
| `limit`  | number                  | false    | Default: `20`    |
| `status` | enum `WithdrawalStatus` | false    | Filter by status |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "items": [
      { "id": "...", "status": "PENDING", "amountKobo": 500000, "campaign": { "title": "..." } }
    ],
    "total": 10
  }
}
```

---

## PATCH `/admin/withdrawals/:id/approve`

Approve a withdrawal request and trigger disbursement. The disbursement path depends on whether the campaign has a Paystack subaccount:

**Subaccount path** (campaigns approved after subaccounts were introduced):

- Calls `PUT /subaccount/:code` on Paystack to change the settlement schedule to `auto`, triggering disbursement of the accumulated subaccount balance to the campaign's registered bank account on the next Paystack settlement cycle (T+1 business day).
- `transferRef` is stored as `SA-{subaccountCode}`.

**Legacy path** (campaigns without a subaccount):

- Creates a Paystack `TransferRecipient` from the stored bank details and initiates a direct transfer from Infaq's main Paystack balance.
- `transferRef` is stored as the Paystack transfer code (`TRF_...`).

> Withdrawals above ₦500,000 (`ADMIN_WITHDRAWAL_THRESHOLD_KOBO`) require `SUPER_ADMIN` role.

**Path Params**

| Param | Description           |
| ----- | --------------------- |
| `id`  | Withdrawal request ID |

**Request Body**

| Field   | Type   | Required |
| ------- | ------ | -------- |
| `notes` | string | false    |

**Response** `200`

```json
{
  "success": true,
  "data": { "id": "...", "status": "APPROVED", "transferRef": "TRF_... or SA-ACCT_..." }
}
```

---

## PATCH `/admin/withdrawals/:id/reject`

Reject a withdrawal request.

**Path Params**

| Param | Description           |
| ----- | --------------------- |
| `id`  | Withdrawal request ID |

**Request Body**

| Field             | Type   | Required | Description       |
| ----------------- | ------ | -------- | ----------------- |
| `rejectionReason` | string | true     | Min 20 characters |

**Response** `200`

```json
{
  "success": true,
  "data": { "id": "...", "status": "REJECTED" }
}
```

---

## Withdrawal Status Flow

```
PENDING → APPROVED → DISBURSED   (Paystack confirms settlement / transfer)
        ↘ REJECTED
                   ↘ FAILED      (Paystack transfer failed)
```

| Status      | Description                                                                         |
| ----------- | ----------------------------------------------------------------------------------- |
| `PENDING`   | Created, awaiting admin approval                                                    |
| `APPROVED`  | Disbursement triggered — subaccount settlement initiated or transfer sent           |
| `DISBURSED` | Paystack confirmed funds reached the campaign bank (via `transfer.success` webhook) |
| `FAILED`    | Paystack transfer failed (via `transfer.failed` webhook)                            |
| `REJECTED`  | Admin rejected the request before disbursement                                      |
