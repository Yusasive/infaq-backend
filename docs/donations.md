# Donations

Base path: `/api/v1`

---

## POST `/donations/initiate`

Initiate a donation and receive a Paystack payment access code.

- Auth: Public (optionally authenticated — donor ID is captured if logged in)
- Rate limit: `donation` (10 req/60s)

**Request Body**

| Field            | Type                   | Required | Description                                                                                                                                     |
| ---------------- | ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `campaignId`     | string                 | true     | Target campaign ID                                                                                                                              |
| `amountKobo`     | number                 | true     | Min 50,000 (₦500), max 100,000,000 (₦1,000,000)                                                                                                 |
| `currency`       | string                 | false    | Default: `NGN`                                                                                                                                  |
| `donorName`      | string                 | false    | Max 200 chars                                                                                                                                   |
| `donorEmail`     | string                 | false    | Valid email                                                                                                                                     |
| `message`        | string                 | false    | Max 200 chars                                                                                                                                   |
| `visibility`     | enum `DonorVisibility` | false    | Default: `PUBLIC_ALL`                                                                                                                           |
| `isRecurring`    | boolean                | false    | Default: `false`                                                                                                                                |
| `frequency`      | enum `RecurringFreq`   | false    | Required if `isRecurring=true`                                                                                                                  |
| `coverFee`       | boolean                | false    | Donor opts to cover Paystack fee. Default: `false`                                                                                              |
| `referralSource` | string                 | false    | Attribution, e.g. `blog-<postId>` from a blog post's donate button (pass the `ref` URL param through). Letters, digits, `:` `_` `-`, ≤100 chars |

**Response** `201`

```json
{
  "success": true,
  "data": {
    "reference": "INF-xxxxxxxxxxxx",
    "accessCode": "...",
    "authorizationUrl": "https://checkout.paystack.com/..."
  }
}
```

---

## POST `/donations/verify/:reference`

Verify a payment with Paystack server-side.

- Auth: Public

**Path Params**

| Param       | Description                |
| ----------- | -------------------------- |
| `reference` | Paystack payment reference |

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "success", "amountKobo": 50000 }
}
```

---

## Persistent donation account (bank transfer)

Every `LIVE` campaign is automatically provisioned a permanent Paystack Dedicated Virtual
Account — a real bank account number donors can transfer to **at any time**, without calling
`/donations/initiate` first (e.g. printed on a flyer, shown permanently on the campaign page,
used by repeat/offline givers).

It's returned as part of the campaign object from `GET /campaigns/:slug`:

```json
{
  "donationAccountNumber": "9012345678",
  "donationAccountBank": "Wema Bank",
  "donationAccountName": "INFAQ-HELP SAVE THE LIFE OF OUR SISTER KAREEMAH"
}
```

These fields are `null` until the campaign's first approval to `LIVE` (they're provisioned at
that transition, same as the campaign's payout subaccount). They are **public** — safe to
display to any visitor, unlike the campaign's payout bank details, which stay private to admins.

Donations sent to this account do **not** require any API call from the frontend — Paystack
sends a webhook the moment the transfer completes, which creates a normal `Donation` row
(status `SUCCESSFUL`) automatically, usually within seconds. It then shows up in the regular
donation feed, campaign stats, and the campaign owner gets an in-app notification, exactly like
any other donation. There is no receipt email for these, since bank transfer senders don't have
a captured email address.

---

## GET `/campaigns/:id/donations`

Public donation feed for a campaign. Returns a campaign-level summary (total raised, goal, percent funded, donor count) alongside the paginated donation history. Donor visibility settings are respected — anonymous donors always show as `"Anonymous"`.

- Auth: Public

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
    "summary": {
      "totalRaisedKobo": "5000000",
      "goalAmountKobo": "10000000",
      "percentFunded": 50,
      "donorCount": 42,
      "currency": "NGN"
    },
    "items": [
      {
        "id": "...",
        "amountKobo": "500000",
        "currency": "NGN",
        "donorName": "Ahmad Musa",
        "message": "May Allah bless this cause",
        "visibility": "PUBLIC_ALL",
        "createdAt": "2026-05-20T10:00:00.000Z"
      },
      {
        "id": "...",
        "amountKobo": "200000",
        "donorName": "Anonymous",
        "visibility": "ANONYMOUS",
        "createdAt": "2026-05-20T09:00:00.000Z"
      }
    ],
    "total": 42,
    "page": 1,
    "limit": 20,
    "totalPages": 3
  }
}
```

> `donorName` is always the string `"Anonymous"` (never `null`) when visibility is `ANONYMOUS`.

---

## GET `/me/donations`

Authenticated donor's full donation history.

- Auth: Bearer token (required)

**Query Params**

| Param   | Default |
| ------- | ------- |
| `page`  | `1`     |
| `limit` | `20`    |

---

## GET `/me/donations/stats`

Donation statistics for the authenticated donor.

- Auth: Bearer token (required)

**Response** `200`

```json
{
  "success": true,
  "data": {
    "totalDonated": 500000,
    "totalDonations": 3,
    "campaignsSupported": 2
  }
}
```

---

## GET `/me/recurring`

List all recurring donation plans for the authenticated donor.

- Auth: Bearer token (required)

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "...",
      "campaignId": "...",
      "frequency": "MONTHLY",
      "status": "ACTIVE",
      "amountKobo": 50000
    }
  ]
}
```

---

## PATCH `/me/recurring/:planId`

Pause, resume, or cancel a recurring donation plan.

- Auth: Bearer token (required)

**Request Body**

| Field    | Type   | Required | Values                          |
| -------- | ------ | -------- | ------------------------------- |
| `action` | string | true     | `pause` \| `resume` \| `cancel` |

---

## GET `/me/donations/:id/receipt-token`

Generate a 15-minute signed token to access a donation receipt via email link.

- Auth: Bearer token (required)

**Response** `200`

```json
{
  "success": true,
  "data": { "token": "<signed_token>", "expiresIn": "15m" }
}
```

---

## GET `/donations/receipt/:id`

Get a donation receipt. Accessible via Bearer token or a `?token=` signed URL.

- Auth: Optional Bearer token OR `?token=` query param

**Query Params**

| Param   | Required | Description                               |
| ------- | -------- | ----------------------------------------- |
| `token` | false    | 15-minute signed token from receipt email |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "reference": "INF-xxxxxxxxxxxx",
    "amountKobo": 50000,
    "campaign": { "title": "...", "slug": "..." },
    "donorName": "...",
    "createdAt": "..."
  }
}
```
