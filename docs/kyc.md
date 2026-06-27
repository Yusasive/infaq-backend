# KYC (Know Your Customer)

Base path: `/api/v1`

Campaigners are placed into tiers that control campaign goal caps and monthly withdrawal limits. Submitting a KYC application moves a campaigner up one tier after admin approval.

---

## Tiers

| Tier         | Campaign Goal Cap | Monthly Withdrawal Cap | How to reach it                                          |
| ------------ | ----------------- | ---------------------- | -------------------------------------------------------- |
| `UNVERIFIED` | ₦500,000          | ₦0                     | Default on registration — no application needed          |
| `BASIC`      | ₦5,000,000        | ₦2,000,000             | Submit `targetTier: "BASIC"` KYC and get approved        |
| `VERIFIED`   | Unlimited         | ₦10,000,000            | Hold `BASIC` first, then submit `targetTier: "VERIFIED"` |

Tier upgrades must be sequential: `UNVERIFIED → BASIC → VERIFIED`.

> **Note:** `UNVERIFIED` is the starting state — there is no KYC submission for it.
> You can only submit applications for `BASIC` or `VERIFIED`.

---

## Field Validation Rules

| Field          | Type                  | Required | Constraints                                                |
| -------------- | --------------------- | -------- | ---------------------------------------------------------- |
| `targetTier`   | `BASIC` \| `VERIFIED` | yes      | Must be one of the two accepted enum values                |
| `documentUrls` | `string[]`            | yes      | At least 1 item; every item must be a valid `https://` URL |
| `nin`          | `string`              | no       | Exactly **11 digits**, no spaces or special characters     |
| `bvn`          | `string`              | no       | Exactly **11 digits**, no spaces or special characters     |

---

## Campaigner Endpoints

### POST `/kyc/submit`

Submit a KYC application.

- Auth: Bearer token (campaigner only)

**Rules**

- Cannot apply for a tier you already hold or lower.
- Must hold `BASIC` before applying for `VERIFIED`.
- Cannot have an existing `PENDING` submission for the same target tier.
- Permanently rejected applicants cannot resubmit for that tier.
- Maximum **3** resubmissions per tier (4 total attempts) before permanent rejection.

---

#### Scenario 1 — Apply for BASIC tier

> Precondition: campaigner is currently `UNVERIFIED`

**Request body (minimal — documents only)**

```json
{
  "targetTier": "BASIC",
  "documentUrls": [
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_front.jpg"
  ]
}
```

**Request body (full — with NIN and BVN)**

```json
{
  "targetTier": "BASIC",
  "documentUrls": [
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_front.jpg",
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_back.jpg"
  ],
  "nin": "12345678901",
  "bvn": "22345678901"
}
```

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clxxx",
    "userId": "clyyy",
    "targetTier": "BASIC",
    "status": "PENDING",
    "documentUrls": [
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_front.jpg",
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_back.jpg"
    ],
    "nin": "12345678901",
    "bvn": "22345678901",
    "resubmissionCount": 0,
    "createdAt": "2026-06-03T10:00:00.000Z"
  }
}
```

---

#### Scenario 2 — Apply for VERIFIED tier

> Precondition: campaigner already holds `BASIC` tier

**Request body (minimal)**

```json
{
  "targetTier": "VERIFIED",
  "documentUrls": [
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/international_passport.jpg"
  ]
}
```

**Request body (full — with NIN and BVN)**

```json
{
  "targetTier": "VERIFIED",
  "documentUrls": [
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/international_passport.jpg",
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/cac_certificate.jpg",
    "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/utility_bill.jpg"
  ],
  "nin": "98765432101",
  "bvn": "11234567890"
}
```

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clzzz",
    "userId": "clyyy",
    "targetTier": "VERIFIED",
    "status": "PENDING",
    "documentUrls": [
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/international_passport.jpg",
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/cac_certificate.jpg",
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/utility_bill.jpg"
    ],
    "nin": "98765432101",
    "bvn": "11234567890",
    "resubmissionCount": 0,
    "createdAt": "2026-06-03T11:00:00.000Z"
  }
}
```

---

**Errors**

| Status | Reason                                           |
| ------ | ------------------------------------------------ |
| `400`  | Already holds this tier or higher                |
| `400`  | Must reach BASIC before applying for VERIFIED    |
| `400`  | Existing PENDING submission for this tier        |
| `400`  | `documentUrls` is empty or contains invalid URLs |
| `400`  | `nin` or `bvn` is not exactly 11 digits          |
| `403`  | Permanently rejected — cannot resubmit           |

---

### GET `/kyc/status`

Get your current KYC tier and full submission history.

- Auth: Bearer token (campaigner only)

**Response — UNVERIFIED user with no submissions** `200`

```json
{
  "success": true,
  "data": {
    "currentTier": "UNVERIFIED",
    "submissions": []
  }
}
```

**Response — UNVERIFIED user with a declined submission** `200`

```json
{
  "success": true,
  "data": {
    "currentTier": "UNVERIFIED",
    "submissions": [
      {
        "id": "clxxx",
        "targetTier": "BASIC",
        "status": "DECLINED",
        "rejectionReason": "Document image was too blurry to verify identity.",
        "resubmissionCount": 0,
        "createdAt": "2026-06-01T09:00:00.000Z",
        "reviewedAt": "2026-06-02T14:00:00.000Z"
      }
    ]
  }
}
```

**Response — BASIC user with approved BASIC and pending VERIFIED** `200`

```json
{
  "success": true,
  "data": {
    "currentTier": "BASIC",
    "submissions": [
      {
        "id": "clzzz",
        "targetTier": "VERIFIED",
        "status": "PENDING",
        "rejectionReason": null,
        "resubmissionCount": 0,
        "createdAt": "2026-06-10T08:00:00.000Z",
        "reviewedAt": null
      },
      {
        "id": "clxxx",
        "targetTier": "BASIC",
        "status": "APPROVED",
        "rejectionReason": null,
        "resubmissionCount": 0,
        "createdAt": "2026-06-01T09:00:00.000Z",
        "reviewedAt": "2026-06-02T14:00:00.000Z"
      }
    ]
  }
}
```

**Response — VERIFIED user** `200`

```json
{
  "success": true,
  "data": {
    "currentTier": "VERIFIED",
    "submissions": [
      {
        "id": "clzzz",
        "targetTier": "VERIFIED",
        "status": "APPROVED",
        "rejectionReason": null,
        "resubmissionCount": 0,
        "createdAt": "2026-06-10T08:00:00.000Z",
        "reviewedAt": "2026-06-11T10:00:00.000Z"
      },
      {
        "id": "clxxx",
        "targetTier": "BASIC",
        "status": "APPROVED",
        "rejectionReason": null,
        "resubmissionCount": 0,
        "createdAt": "2026-06-01T09:00:00.000Z",
        "reviewedAt": "2026-06-02T14:00:00.000Z"
      }
    ]
  }
}
```

---

## Admin Endpoints

All admin KYC routes require `ADMIN` or `SUPER_ADMIN` role with MFA verified.

---

### GET `/admin/kyc/queue`

List all `PENDING` KYC submissions (oldest first).

- Auth: Bearer token (admin + MFA)

**Query Params**

| Param   | Type   | Required | Default |
| ------- | ------ | -------- | ------- |
| `page`  | number | no       | `1`     |
| `limit` | number | no       | `20`    |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "clxxx",
        "targetTier": "BASIC",
        "status": "PENDING",
        "documentUrls": [
          "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_front.jpg"
        ],
        "resubmissionCount": 0,
        "createdAt": "2026-06-03T10:00:00.000Z",
        "user": {
          "id": "clyyy",
          "email": "campaigner@example.com",
          "firstName": "Yusuf",
          "lastName": "Abdullahi",
          "campaignerTier": "UNVERIFIED"
        }
      }
    ],
    "total": 5,
    "page": 1,
    "limit": 20
  }
}
```

---

### GET `/admin/kyc/:id`

Get a single KYC submission by ID.

- Auth: Bearer token (admin + MFA)

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clxxx",
    "targetTier": "BASIC",
    "status": "PENDING",
    "documentUrls": [
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_front.jpg",
      "https://res.cloudinary.com/ddxssowqb/image/upload/v1234567890/kyc/national_id_back.jpg"
    ],
    "nin": "12345678901",
    "bvn": "22345678901",
    "resubmissionCount": 0,
    "user": {
      "id": "clyyy",
      "email": "campaigner@example.com",
      "firstName": "Yusuf",
      "lastName": "Abdullahi",
      "campaignerTier": "UNVERIFIED"
    },
    "reviewedBy": null,
    "reviewedAt": null
  }
}
```

**Errors**

| Status | Reason               |
| ------ | -------------------- |
| `404`  | Submission not found |

---

### POST `/admin/kyc/:id/approve`

Approve a KYC submission and upgrade the campaigner's tier.

- Auth: Bearer token (admin + MFA)

**Side effects**

- Submission status → `APPROVED`
- Campaigner tier upgraded (`BASIC` target → `BASIC`, `VERIFIED` target → `VERIFIED`)
- Approval email sent to the campaigner

> **Note:** An admin cannot approve their own KYC submission.
> Approving a submission that would not upgrade the user (e.g. user is already `VERIFIED`) is blocked.

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "KYC approved. User promoted to BASIC" }
}
```

**Errors**

| Status | Reason                                       |
| ------ | -------------------------------------------- |
| `400`  | Submission is not in `PENDING` status        |
| `400`  | User already holds the target tier or higher |
| `403`  | Cannot approve your own KYC submission       |
| `404`  | Submission not found                         |

---

### POST `/admin/kyc/:id/decline`

Decline a KYC submission with a reason.

- Auth: Bearer token (admin + MFA)

**Request Body**

| Field    | Type     | Required | Description                               |
| -------- | -------- | -------- | ----------------------------------------- |
| `reason` | `string` | yes      | Reason shown to campaigner (min 20 chars) |

**Example**

```json
{
  "reason": "The uploaded document image was too blurry to verify your identity. Please resubmit with a clearer photo."
}
```

**Side effects**

- If total attempts < 4 → status → `DECLINED`, campaigner may resubmit
- If total attempts = 4 → status → `PERMANENTLY_REJECTED`, no further submissions allowed
- Decline or permanent-rejection email sent to campaigner with remaining attempts count

> **Note:** An admin cannot decline their own KYC submission.

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "KYC declined" }
}
```

**Errors**

| Status | Reason                                 |
| ------ | -------------------------------------- |
| `400`  | Submission is not in `PENDING` status  |
| `403`  | Cannot decline your own KYC submission |
| `404`  | Submission not found                   |

---

## Resubmission Lifecycle

```
Attempt 1 (resubmissionCount: 0) → DECLINED  → 3 attempts remaining
Attempt 2 (resubmissionCount: 1) → DECLINED  → 2 attempts remaining
Attempt 3 (resubmissionCount: 2) → DECLINED  → 1 attempt remaining
Attempt 4 (resubmissionCount: 3) → PERMANENTLY_REJECTED → no further submissions
```
