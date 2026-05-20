# Campaigns

Base path: `/api/v1`

---

## GET `/campaigns`

List all live campaigns (paginated, cached 30s).

- Auth: Public

**Query Params**

| Param        | Type                                  | Required | Description              |
| ------------ | ------------------------------------- | -------- | ------------------------ |
| `causeType`  | enum `CauseType`                      | false    | Filter by cause          |
| `givingType` | enum `GivingType`                     | false    | Filter by giving type    |
| `sort`       | `mostFunded` \| `recent` \| `urgency` | false    | Default: `recent`        |
| `page`       | number                                | false    | Default: `1`             |
| `limit`      | number                                | false    | Default: `12`, max: `50` |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "items": [
      { "id": "...", "title": "...", "slug": "...", "raisedKobo": 0, "goalAmountKobo": 5000000 }
    ],
    "total": 100,
    "page": 1,
    "limit": 12
  }
}
```

---

## GET `/campaigns/:slug`

Get a single campaign by slug with full stats.

- Auth: Public

**Response** `200`

```json
{
  "success": true,
  "data": { "id": "...", "title": "...", "slug": "...", "story": "...", "raisedKobo": 0 }
}
```

---

## GET `/stats`

Platform-wide stats (cached 300s).

- Auth: Public

**Response** `200`

```json
{
  "success": true,
  "data": { "totalCampaigns": 0, "totalDonors": 0, "totalRaisedKobo": 0 }
}
```

---

## GET `/causes/stats`

Active campaign count grouped by cause type (cached 600s).

- Auth: Public

**Response** `200`

```json
{
  "success": true,
  "data": { "EDUCATION": 12, "HEALTH": 8, "RELIEF": 5 }
}
```

---

## POST `/campaigns`

Create a new campaign as `DRAFT`.

- Auth: Bearer token (required) — Campaigner only
- Rate limit: `submit` (3 req/24h)

**Request Body**

| Field                | Type                 | Required | Description                                      |
| -------------------- | -------------------- | -------- | ------------------------------------------------ |
| `title`              | string               | true     | Min 10, max 200 chars                            |
| `tagline`            | string               | true     | Min 10, max 300 chars                            |
| `story`              | string               | true     | Rich text HTML, min 100 chars                    |
| `shaykhNote`         | string               | false    | Max 1000 chars                                   |
| `causeType`          | enum `CauseType`     | true     |                                                  |
| `givingType`         | enum `GivingType`    | true     |                                                  |
| `isZakatEligible`    | boolean              | false    | Default: `false`                                 |
| `zakatJustification` | string               | false    | Required if `isZakatEligible=true`, min 50 chars |
| `goalAmountKobo`     | number               | true     | Min 5,000,000 (₦50,000)                          |
| `currency`           | string               | false    | Default: `NGN`                                   |
| `recipientType`      | enum `RecipientType` | true     |                                                  |
| `location`           | string               | false    | Max 200 chars                                    |
| `urgencyLevel`       | enum `UrgencyLevel`  | false    | Default: `NORMAL`                                |
| `endDate`            | ISO date string      | false    |                                                  |

**Response** `201`

```json
{
  "success": true,
  "data": { "id": "...", "slug": "...", "status": "DRAFT" }
}
```

---

## PATCH `/campaigns/:id`

Update a `DRAFT` or `REJECTED` campaign.

- Auth: Bearer token (required) — Campaigner, must own campaign

**Request Body** — all fields from `CreateCampaignDto` are optional, plus:

| Field         | Type     | Required | Description            |
| ------------- | -------- | -------- | ---------------------- |
| `coverImages` | string[] | false    | Cloudinary URLs, max 3 |

---

## POST `/campaigns/:id/bank-details`

Add or update bank details for a campaign. The account number and bank code are validated live against Paystack — the real account name is resolved automatically and stored. If the account does not exist or the bank code is invalid, Paystack returns an error and the details are **not** saved.

- Auth: Bearer token (required) — Campaigner, must own campaign

**Request Body**

| Field           | Type   | Required | Description                                       |
| --------------- | ------ | -------- | ------------------------------------------------- |
| `accountNumber` | string | true     | NUBAN account number                              |
| `bankCode`      | string | true     | Paystack bank code (see `GET /banks` on Paystack) |
| `bankName`      | string | true     | Display name for the bank                         |

> `accountName` is no longer accepted from the client — it is resolved from Paystack and stored automatically.

**Response** `200`

```json
{
  "success": true,
  "data": {
    "campaignId": "...",
    "bankName": "First Bank of Nigeria",
    "accountName": "INFAQ CHARITY FOUNDATION",
    "accountNumber": "[encrypted — not returned]"
  }
}
```

---

## POST `/campaigns/:id/documents`

Add a supporting document to a campaign (max 10).

- Auth: Bearer token (required) — Campaigner, must own campaign

**Request Body**

| Field      | Type   | Required | Description            |
| ---------- | ------ | -------- | ---------------------- |
| `url`      | string | true     | Cloudinary URL         |
| `publicId` | string | true     | Cloudinary public ID   |
| `fileType` | string | true     | `pdf`, `jpg`, or `png` |
| `label`    | string | false    | Max 100 chars          |

---

## POST `/campaigns/:id/submit`

Submit a campaign for review (`DRAFT` → `PENDING_REVIEW`).

- Auth: Bearer token (required) — Campaigner, must own campaign

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "PENDING_REVIEW" }
}
```

---

## GET `/me/campaigns`

List all campaigns owned by the authenticated campaigner.

- Auth: Bearer token (required) — Campaigner only

**Query Params**

| Param   | Default |
| ------- | ------- |
| `page`  | `1`     |
| `limit` | `12`    |

---

## GET `/me/campaigns/:id`

Get a single owned campaign with the last review log entry.

- Auth: Bearer token (required) — Campaigner, must own campaign

---

## GET `/me/campaigns/:id/milestones`

Get milestones for an owned campaign.

- Auth: Bearer token (required) — Campaigner, must own campaign

---

## DELETE `/campaigns/:id`

Soft-delete a `DRAFT` or `REJECTED` campaign.

- Auth: Bearer token (required) — Campaigner, must own campaign

**Response** `204` No Content
