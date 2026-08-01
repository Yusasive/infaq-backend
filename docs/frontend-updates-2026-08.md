# Backend Updates — August 2026 (for Frontend)

Summary of everything shipped recently that affects the frontend. Each section links to the
full endpoint docs where relevant — this file is the "what changed and why you care" overview.

---

## 1. Admin campaign "raised amount" now actually works

**The bug**: `GET /admin/campaigns` and `GET /admin/campaigns/:id` were returning campaigns with
no raised-amount field at all, so the admin panel showed ₦0 for every campaign regardless of
real donations.

**The fix**: both endpoints now return `amountRaisedKobo` (string, kobo) on every campaign
object — same field name/shape already used by the public `GET /campaigns` list. If your admin
UI has a fallback showing ₦0 when this field is missing, it can now trust the value directly.

```json
{ "id": "...", "title": "...", "status": "LIVE", "amountRaisedKobo": "2781261" }
```

---

## 2. Campaign deletion (SUPER_ADMIN only)

New endpoints to permanently delete campaigns — full details in
[admin-campaign-deletion.md](./admin-campaign-deletion.md).

- `DELETE /admin/campaigns/:id` — single campaign. Requires `{ "reason": "..." }` (min 10 chars)
  in the body. Blocked with `409` if the campaign has any donation/withdrawal/recurring-plan
  history — those must be archived instead, never deleted.
- `POST /admin/campaigns/bulk-delete` — up to 100 at once, `{ "campaignIds": [...], "reason": "..." }`.
  Always returns `200`; check the `results` array for per-item success/failure (a `409` on one
  campaign doesn't fail the batch).

**UI note**: both are irreversible. Require the admin to type/confirm before submitting, and for
bulk delete, render the `results` array so they can see exactly what happened.

---

## 3. Persistent donation account (bank transfer) — new on every LIVE campaign

Every campaign that goes `LIVE` now automatically gets a real, permanent bank account number
donors can transfer to directly, at any time — no "initiate donation" API call needed first.
Full details in [donations.md](./donations.md#persistent-donation-account-bank-transfer).

**New fields on `GET /campaigns/:slug`** (public campaign detail):

```json
{
  "donationAccountNumber": "9012345678",
  "donationAccountBank": "Wema Bank",
  "donationAccountName": "INFAQ-HELP SAVE THE LIFE OF OUR SISTER KAREEMAH"
}
```

- `null` until the campaign's first approval to `LIVE` — show a fallback ("bank transfer option
  coming soon" or just hide the block) when any of these are `null`.
- Donations sent to this account show up in the normal donation feed/campaign stats
  automatically (usually within seconds) — no polling or extra integration needed on your side.
  No receipt email is sent for these (bank transfer senders have no captured email).

**Suggested UI**: a "Donate via bank transfer" card on the campaign page showing the account
number, bank name, and account name, with a copy-to-clipboard button — similar to how the
payout/bank-details UI already works elsewhere in the admin panel.

Admin-side management (backfill for old campaigns, rotate/reissue an account) is documented in
[admin-donation-account.md](./admin-donation-account.md) — likely not needed in the donor-facing
UI, only the admin panel.

---

## 4. Rate limiting is now actually enforced

Previously configured but silently inactive. Now live on:

| Endpoint                              | Limit             |
| ------------------------------------- | ----------------- |
| `POST /auth/register`, `/login`, etc. | 5 requests / 60s  |
| `POST /campaigns` (create draft)      | 3 requests / 24h  |
| `POST /donations/initiate`            | 10 requests / 60s |
| `POST /contact`                       | 3 requests / 5min |

**What this means for you**: these endpoints can now return `429 Too Many Requests`, which they
never did before in practice. Response includes a `Retry-After` header (seconds). Make sure your
error handling for these specific forms shows something reasonable ("Too many attempts, try
again in a minute") instead of a generic error, and respect `Retry-After` if you want to
auto-disable the submit button for that long.

---

## 5. Admin dashboard: new signup/campaign volume stats

`GET /admin/dashboard/stats` now includes two more fields, for spotting suspicious activity
bursts at a glance:

```json
{
  "newUsersLast24h": 3,
  "newCampaignsLast24h": 1
}
```

---

## Full endpoint reference docs

- [admin.md](./admin.md) — all admin endpoints
- [admin-campaign-deletion.md](./admin-campaign-deletion.md) — delete / bulk-delete
- [admin-donation-account.md](./admin-donation-account.md) — provision / regenerate donation account
- [donations.md](./donations.md) — donation flow incl. the new persistent donation account section
