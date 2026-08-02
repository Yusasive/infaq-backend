# Campaign Payment Accounts — Reprovisioning

Base path: `/api/v1/admin`

Every `LIVE` campaign has two Paystack resources tied to it: a **subaccount** (used for
settlement/payouts) and a **donation account** — a persistent Dedicated Virtual Account (DVA), see
[admin-donation-account.md](./admin-donation-account.md) and
[donations.md](./donations.md#persistent-donation-account-bank-transfer). Both are scoped to the
Paystack _business account_ the API keys belong to, not to the keys themselves.

If the platform's Paystack API keys are rotated to a **different Paystack account** (as opposed to
just regenerating a secret key within the same account), every existing `subaccountCode` and
donation account becomes orphaned — it was created under an account the platform no longer has
keys for. Calls referencing those stale values (settlement, DVA lookups, new donation account
backfills) start failing, typically surfacing to donors/campaign owners as errors like:

> Cannot generate account: campaign must be LIVE with a payout subaccount first.

These endpoints recreate **both** the subaccount and the donation account together, under the
currently-configured API keys, for one campaign or in bulk.

---

## PATCH `/admin/campaigns/:id/payment-accounts/display-name`

Controls the human-readable part of the donation account's bank-displayed name. Paystack renders
a DVA's account name as `<your Paystack business name>/<customer name>` — the prefix (e.g.
`INFAQNG/`) is fixed and not controllable, but the customer name defaults to the full campaign
title, which is often far too long for a bank UI (e.g.
`INFAQNG/CAMPAIGN GIVE AHMED A CHANCE TO BUILD A BETTER FUTURE`). This endpoint sets a short
override instead.

- Role: `SUPER_ADMIN` only
- **Only affects the next provision/reprovision** — Paystack does not support renaming an
  already-issued DVA's display name. To apply a new name to a campaign that's already `LIVE`,
  set it here, then call `POST .../payment-accounts/reprovision` immediately after — that second
  call is what actually creates the new Paystack customer using the new name.

**Request Body**

| Field         | Type     | Required | Description |
| ------------- | -------- | -------- | ----------- |
| `displayName` | `string` | **yes**  | 3–40 chars. |

```json
{ "displayName": "Ahmed Future Fund" }
```

**Response** `200`

```json
{
  "success": true,
  "data": { "id": "cuid_example", "donationAccountDisplayName": "Ahmed Future Fund" }
}
```

**Errors**

| Status | Cause                                       |
| ------ | ------------------------------------------- |
| `400`  | `displayName` missing or outside 3–40 chars |
| `403`  | Actor is not `SUPER_ADMIN`                  |
| `404`  | Campaign doesn't exist                      |

---

## POST `/admin/campaigns/:id/payment-accounts/reprovision`

Rotates a single campaign's subaccount and donation account together.

- Role: `SUPER_ADMIN` only
- Campaign must currently be `LIVE`
- Creates a **new** Paystack subaccount, then a new customer + Dedicated Virtual Account linked to
  it — one call does both, there's no need to call the donation-account endpoints separately.
- The old donation account is deactivated on a best-effort basis after the new one is saved. If
  that deactivation call fails (expected if the old account belongs to a retired Paystack
  account), it's logged server-side and does **not** fail the request — the new account is already
  live regardless.
- The campaign owner gets an in-app notification that their bank transfer details changed.

**Request Body**

| Field    | Type   | Required | Description                            |
| -------- | ------ | -------- | -------------------------------------- |
| `reason` | string | **yes**  | Min 10 chars. Stored in the audit log. |

```json
{
  "reason": "Paystack account migrated 2026-08-02 — old subaccount/DVA are orphaned"
}
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "cuid_example",
    "subaccountCode": "ACCT_xxxxxxxxxxxx",
    "donationAccountNumber": "1234567890",
    "donationAccountBank": "Wema Bank",
    "donationAccountName": "INFAQ-CAMPAIGN TITLE"
  }
}
```

**Errors**

| Status | Cause                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------- |
| `400`  | `reason` missing/under 10 chars, campaign is not `LIVE`, or campaign has no verified bank details |
| `403`  | Actor is not `SUPER_ADMIN`                                                                        |
| `404`  | Campaign doesn't exist                                                                            |

---

## POST `/admin/campaigns/payment-accounts/bulk-reprovision`

Same operation as above, run across many campaigns in one call.

- Role: `SUPER_ADMIN` only
- If `campaignIds` is omitted, targets **every `LIVE` campaign that currently has a
  `subaccountCode`** — i.e. a full sweep after a Paystack account migration. Use with care.
- Each campaign is processed independently. A failure on one (bad ID, campaign not `LIVE`, no bank
  details, a Paystack error) is reported per-item in `results[]` — it does **not** fail or block
  the rest of the batch.

**Request Body**

| Field         | Type       | Required | Description                                                                |
| ------------- | ---------- | -------- | -------------------------------------------------------------------------- |
| `campaignIds` | `string[]` | no       | Max 100 per request. Omit to target every affected `LIVE` campaign.        |
| `reason`      | `string`   | **yes**  | Min 10 chars. Stored in the audit log (once for the batch, once per item). |

```json
{
  "campaignIds": ["cuid_1", "cuid_2"],
  "reason": "Paystack account migrated 2026-08-02 — bulk sweep"
}
```

**Response** `200`

```json
{
  "success": true,
  "data": {
    "total": 3,
    "reprovisionedCount": 2,
    "failedCount": 1,
    "results": [
      { "campaignId": "cuid_1", "reprovisioned": true },
      { "campaignId": "cuid_2", "reprovisioned": true },
      {
        "campaignId": "cuid_3",
        "reprovisioned": false,
        "error": "Campaign must have verified bank details before going LIVE"
      }
    ]
  }
}
```

**Errors**

| Status | Cause                                                           |
| ------ | --------------------------------------------------------------- |
| `400`  | `reason` missing/under 10 chars, or more than 100 `campaignIds` |
| `403`  | Actor is not `SUPER_ADMIN`                                      |

Note: this endpoint always returns `200` even if individual campaigns failed — check
`failedCount`/`results[]` rather than relying on the HTTP status to detect partial failures.

---

## Frontend integration notes

- Setting a display name and reprovisioning are two separate calls by design — the UI should
  guide the admin through both as one flow (set name → confirm → reprovision) rather than
  exposing them as unrelated actions, since setting the name alone has no visible effect until
  reprovision runs.
- After a successful call (single or bulk), re-fetch the affected campaign(s) so the UI shows the
  current `subaccountCode`/`donationAccountNumber`/`donationAccountBank`/`donationAccountName` —
  don't cache the old values client-side.
- These calls are real, live Paystack operations — surface a clear confirmation step before
  submitting, especially for bulk with no `campaignIds` (it targets _every_ affected `LIVE`
  campaign). Recommend showing the campaign count/list before the admin confirms.
- Warn that the old donation account number stops accepting transfers — any printed materials or
  previously-shared bank details referencing it become stale, same caveat as
  `donation-account/regenerate` in [admin-donation-account.md](./admin-donation-account.md).
- For bulk, render `results[]` as a table (campaign ID, success/fail, error) rather than a single
  pass/fail state — a partial failure is a normal, expected outcome, not an error condition for
  the whole request.
- A manual test UI for both endpoints exists at
  `test-html/payment-accounts-reprovision-test.html` for reference on request/response shapes.
