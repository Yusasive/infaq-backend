# Campaign Donation Account — Backfill & Rotation

Base path: `/api/v1/admin`

Every `LIVE` campaign automatically gets a persistent Paystack Dedicated Virtual Account (DVA) —
a permanent bank account number donors can transfer to at any time, without going through
`/donations/initiate` first. See
[donations.md](./donations.md#persistent-donation-account-bank-transfer) for what this is and
how it shows up on the public campaign response.

These two endpoints cover the two cases that don't happen automatically: backfilling one for a
campaign that predates this feature, and rotating one that needs to be reissued.

---

## POST `/admin/campaigns/:id/donation-account/provision`

Provisions a donation account for a campaign that doesn't have one yet — e.g. it went `LIVE`
before this feature existed, or automatic provisioning failed at approval time.

- Role: `ADMIN` or `SUPER_ADMIN`
- No request body

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "cuid_example",
    "donationAccountNumber": "9012345678",
    "donationAccountBank": "Wema Bank",
    "donationAccountName": "INFAQ-CAMPAIGN TITLE"
  }
}
```

**Errors**

| Status | Cause                                                                |
| ------ | -------------------------------------------------------------------- |
| `400`  | Campaign has no Paystack subaccount yet — approve it to `LIVE` first |
| `404`  | Campaign doesn't exist                                               |
| `409`  | Campaign already has a donation account — use regenerate instead     |

---

## POST `/admin/campaigns/:id/donation-account/regenerate`

Rotates a campaign's donation account — e.g. the account number was exposed publicly and needs
to be reissued.

- Role: `SUPER_ADMIN` only
- A **new** account is created and confirmed live before the old one is deactivated, so there's
  never a window with no active receiving account. The old account number stops accepting
  transfers immediately after. The campaign owner gets an in-app notification showing both the
  old and new account numbers.

**Request Body**

| Field    | Type   | Required | Description                            |
| -------- | ------ | -------- | -------------------------------------- |
| `reason` | string | **yes**  | Min 10 chars. Stored in the audit log. |

```json
{
  "reason": "Account details were exposed publicly and need to be reissued"
}
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "cuid_example",
    "donationAccountNumber": "1234567890",
    "donationAccountBank": "Wema Bank",
    "donationAccountName": "INFAQ-CAMPAIGN TITLE"
  }
}
```

**Errors**

| Status | Cause                                                                                   |
| ------ | --------------------------------------------------------------------------------------- |
| `400`  | `reason` missing/under 10 chars, or campaign has no account yet (use provision instead) |
| `403`  | Actor is not `SUPER_ADMIN`                                                              |
| `404`  | Campaign doesn't exist                                                                  |

---

## Frontend integration notes

- After a successful `provision` or `regenerate` call, re-fetch the campaign so the UI shows the
  current `donationAccountNumber`/`donationAccountBank`/`donationAccountName` — don't cache the
  old values client-side.
- For `regenerate`, surface a clear warning before submitting: the old account number stops
  working immediately, and any printed materials (flyers, etc.) referencing it become stale.
  Consider requiring the admin to type the reason (already enforced server-side) plus an
  explicit confirmation step, similar to the campaign-deletion flow.
- `provision` is safe to retry — it only fails with `409` if an account already exists, it never
  silently creates a duplicate.
