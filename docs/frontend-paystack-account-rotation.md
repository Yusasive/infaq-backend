# Paystack Donation Account Rotation — Frontend Guide

All endpoints below are under `/api/v1/admin`, require an admin bearer token, and return the standard
`{ success, data }` envelope. `SUPER_ADMIN`-only endpoints are marked; everything else works for both
`ADMIN` and `SUPER_ADMIN`.

## 1. Backfill a missing donation account

`POST /admin/campaigns/:id/donation-account/provision`

For campaigns that went LIVE before this feature existed, or where auto-provisioning failed at
approval time.

- **409** if the campaign already has a donation account — use regenerate instead.
- **400** if the campaign has no Paystack subaccount yet (must be LIVE first).

```json
{
  "success": true,
  "data": {
    "id": "cuid",
    "donationAccountNumber": "9012345678",
    "donationAccountBank": "Wema Bank"
  }
}
```

## 2. Rotate the donation account only (SUPER_ADMIN)

`POST /admin/campaigns/:id/donation-account/regenerate`

Use when the account number is compromised. Body:

```json
{ "reason": "Account details were exposed publicly and need to be reissued" } // min 10 chars
```

Creates a brand-new DVA and deactivates the old one once the new one is confirmed live — the old
account number stops accepting transfers. Campaign owner is notified.

## 3. Set the display name for the _next_ provision

`PATCH /admin/campaigns/:id/payment-accounts/display-name` (SUPER_ADMIN)

```json
{ "displayName": "Ahmed Future Fund" } // 3–40 chars
```

This only stores the name for later — it does **not** rename an already-issued account. Call
reprovision (below) afterward to actually apply it. This is what controls the human-readable part of
the bank-displayed account name.

## 4. Rotate subaccount + donation account together (SUPER_ADMIN)

`POST /admin/campaigns/:id/payment-accounts/reprovision`

```json
{ "reason": "Paystack account migrated 2026-08-02 — old subaccount/DVA are orphaned" } // min 10 chars
```

- **400** if the campaign is not LIVE.
- Old DVA deactivation is best-effort (expected to fail harmlessly if it belongs to a retired Paystack
  account) — don't treat that as a request failure.
- Use this for one campaign; use #5 to sweep many.

```json
{
  "success": true,
  "data": {
    "id": "cuid",
    "subaccountCode": "ACCT_x",
    "donationAccountNumber": "1234567890",
    "donationAccountBank": "Wema Bank"
  }
}
```

## 5. Bulk rotate after a Paystack key rotation (SUPER_ADMIN)

`POST /admin/campaigns/payment-accounts/bulk-reprovision`

```json
{
  "campaignIds": ["cuid_1", "cuid_2"], // optional, max 100 — omit to sweep every LIVE campaign with a subaccount
  "reason": "Paystack account migrated 2026-08-02 — old subaccounts/DVAs are orphaned" // min 10 chars
}
```

Always returns **200**, even on partial failure — check `results` per campaign:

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

Render this as a table/list, not a single pass/fail toast — a batch is "successful" even when some
items failed.

## UX notes

- All rotation actions notify the campaign owner by email that their donation account changed —
  mention this in the confirmation dialog so admins aren't surprised.
- `reason` fields are shown to the campaign owner and stored in the audit log — prompt for something
  meaningful, not a placeholder.
- The account name shown on bank apps is derived from the campaign's title (or display name override)
  split into two parts for Paystack's customer fields; a single-word title gets one extra letter
  appended (e.g. `"Ramadan"` → `"RAMADAN R"`) — this is a Paystack constraint, not a bug.
