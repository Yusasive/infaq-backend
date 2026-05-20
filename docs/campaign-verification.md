# Campaign Verification

Base path: `/api/v1/admin`

All endpoints require:

- Bearer token (required)
- Role: `ADMIN` or `SUPER_ADMIN`
- MFA verified session

---

## GET `/admin/campaigns/review-queue`

Get campaigns awaiting review, ordered oldest first.

**Query Params**

| Param   | Default |
| ------- | ------- |
| `page`  | `1`     |
| `limit` | `20`    |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "...",
        "title": "...",
        "status": "PENDING_REVIEW",
        "submittedAt": "...",
        "createdBy": { "email": "..." }
      }
    ],
    "total": 5
  }
}
```

---

## POST `/admin/campaigns/:id/review/start`

Assign the campaign to the current admin reviewer (`PENDING_REVIEW` → `UNDER_REVIEW`).

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "UNDER_REVIEW", "reviewerId": "..." }
}
```

---

## POST `/admin/campaigns/:id/review/approve`

Approve a campaign under review (`UNDER_REVIEW` → `LIVE`). Notifies the campaigner.

**Side effects on approval:**

- A **Paystack subaccount** is automatically created using the campaign's verified bank details. The `subaccountCode` is stored on the campaign and attached to all future donation transactions for gateway-level tracking.
- Settlement schedule is set to `manual` — funds do not auto-disburse. Admin controls disbursement via the [withdrawal approval flow](./withdrawals.md).
- The platform fee percentage (configured via `PLATFORM_FEE_PERCENT` env var, default `0`) is applied to the subaccount.

> If the campaign already has a `subaccountCode` (e.g. a PAUSED campaign being resumed), subaccount creation is skipped and the existing code is reused.

**Request Body**

| Field  | Type   | Required | Description                                     |
| ------ | ------ | -------- | ----------------------------------------------- |
| `note` | string | false    | Internal admin note (never shown to campaigner) |

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "LIVE", "subaccountCode": "ACCT_xxxxxxxxxxxx" }
}
```

---

## POST `/admin/campaigns/:id/review/reject`

Reject a campaign under review (`UNDER_REVIEW` → `REJECTED`). Notifies the campaigner with the rejection reason.

**Request Body**

| Field             | Type   | Required | Description                        |
| ----------------- | ------ | -------- | ---------------------------------- |
| `rejectionReason` | string | true     | Min 30 chars — shown to campaigner |
| `note`            | string | false    | Internal admin note                |

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "REJECTED" }
}
```

---

## GET `/admin/campaigns/:id/review-log`

Get the full immutable review history for a campaign.

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "...",
      "action": "APPROVED",
      "note": "...",
      "reviewer": { "email": "admin@infaq.ng" },
      "createdAt": "..."
    }
  ]
}
```

---

## Campaign Status Flow

```
DRAFT → PENDING_REVIEW → UNDER_REVIEW → LIVE
                                      ↘ REJECTED → DRAFT (resubmit, max 3 times)
LIVE → PAUSED → LIVE (resume)
LIVE / PAUSED → ARCHIVED
LIVE → COMPLETED (auto, when goal reached or end date passed)
```
