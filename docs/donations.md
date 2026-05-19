# Donations

Base path: `/api/v1`

---

## POST `/donations/initiate`

Initiate a donation and receive a Paystack payment access code.

- Auth: Public (optionally authenticated — donor ID is captured if logged in)
- Rate limit: `donation` (10 req/60s)

**Request Body**

| Field         | Type                   | Required | Description                                        |
| ------------- | ---------------------- | -------- | -------------------------------------------------- |
| `campaignId`  | string                 | true     | Target campaign ID                                 |
| `amountKobo`  | number                 | true     | Min 50,000 (₦500), max 100,000,000 (₦1,000,000)    |
| `currency`    | string                 | false    | Default: `NGN`                                     |
| `donorName`   | string                 | false    | Max 200 chars                                      |
| `donorEmail`  | string                 | false    | Valid email                                        |
| `message`     | string                 | false    | Max 200 chars                                      |
| `visibility`  | enum `DonorVisibility` | false    | Default: `PUBLIC_ALL`                              |
| `isRecurring` | boolean                | false    | Default: `false`                                   |
| `frequency`   | enum `RecurringFreq`   | false    | Required if `isRecurring=true`                     |
| `coverFee`    | boolean                | false    | Donor opts to cover Paystack fee. Default: `false` |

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

## GET `/campaigns/:id/donations`

Public donation feed for a campaign (respects donor visibility settings).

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
    "items": [
      { "donorName": "Anonymous", "amountKobo": 50000, "message": "...", "createdAt": "..." }
    ],
    "total": 50
  }
}
```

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
