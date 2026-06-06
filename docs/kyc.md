# KYC (Know Your Customer)

Base path: `/api/v1`

Campaigners are placed into tiers that control campaign goal caps and monthly withdrawal limits. Submitting a KYC application moves a campaigner up one tier after admin approval.

---

## Tiers

| Tier         | Campaign Goal Cap | Monthly Withdrawal Cap | Notes                          |
| ------------ | ----------------- | ---------------------- | ------------------------------ |
| `UNVERIFIED` | ₦500,000          | ₦0                     | Default on registration        |
| `BASIC`      | ₦5,000,000        | ₦2,000,000             | Requires BASIC KYC approval    |
| `VERIFIED`   | Unlimited         | ₦10,000,000            | Requires VERIFIED KYC approval |

Tier upgrades must be sequential: `UNVERIFIED → BASIC → VERIFIED`.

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
- Maximum **3** resubmissions per tier before permanent rejection.

**Request Body**

| Field          | Type                  | Required | Description                                    |
| -------------- | --------------------- | -------- | ---------------------------------------------- |
| `targetTier`   | `BASIC` \| `VERIFIED` | yes      | Tier you are applying for                      |
| `documentUrls` | `string[]`            | yes      | Cloudinary URLs of uploaded identity documents |
| `nin`          | `string`              | no       | National Identification Number                 |
| `bvn`          | `string`              | no       | Bank Verification Number                       |

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clxxx",
    "userId": "clyyy",
    "targetTier": "BASIC",
    "status": "PENDING",
    "documentUrls": ["https://res.cloudinary.com/..."],
    "nin": null,
    "bvn": null,
    "resubmissionCount": 0,
    "createdAt": "2026-06-03T10:00:00.000Z"
  }
}
```

**Errors**

| Status | Reason                                        |
| ------ | --------------------------------------------- |
| `400`  | Already holds this tier or higher             |
| `400`  | Must reach BASIC before applying for VERIFIED |
| `400`  | Existing PENDING submission for this tier     |
| `403`  | Permanently rejected — cannot resubmit        |

---

### GET `/kyc/status`

Get your current KYC tier and full submission history.

- Auth: Bearer token (campaigner only)

**Response** `200`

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
        "rejectionReason": "Document image was blurry.",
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
        "documentUrls": ["https://res.cloudinary.com/..."],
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
    "documentUrls": ["https://res.cloudinary.com/..."],
    "nin": "12345678901",
    "bvn": null,
    "resubmissionCount": 0,
    "user": { "id": "clyyy", "email": "...", "campaignerTier": "UNVERIFIED" },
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

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "KYC approved. User promoted to BASIC" }
}
```

**Errors**

| Status | Reason                                |
| ------ | ------------------------------------- |
| `400`  | Submission is not in `PENDING` status |
| `404`  | Submission not found                  |

---

### POST `/admin/kyc/:id/decline`

Decline a KYC submission with a reason.

- Auth: Bearer token (admin + MFA)

**Request Body**

| Field    | Type     | Required | Description                               |
| -------- | -------- | -------- | ----------------------------------------- |
| `reason` | `string` | yes      | Reason shown to campaigner (min 20 chars) |

**Side effects**

- If resubmissions used < 3 → status → `DECLINED`, campaigner may resubmit
- If resubmissions used ≥ 3 → status → `PERMANENTLY_REJECTED`, no further submissions allowed
- Decline or permanent-rejection email sent to campaigner

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "KYC declined" }
}
```

**Errors**

| Status | Reason                                |
| ------ | ------------------------------------- |
| `400`  | Submission is not in `PENDING` status |
| `404`  | Submission not found                  |
