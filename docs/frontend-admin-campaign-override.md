# Admin Campaign Override — Frontend Guide

Covers the "edit any campaign" admin tools: field overrides, bank details, and supporting-document management.
All endpoints are under `/api/v1/admin`, require an admin bearer token, and return the standard
`{ success, data }` envelope. Works for both `ADMIN` and `SUPER_ADMIN` roles, on a campaign
**regardless of who created it or what status it's in** (DRAFT, PENDING_REVIEW, LIVE, etc.) — that's
what makes this different from the campaigner's own self-service edit endpoints.

## 1. Edit campaign fields

`PATCH /admin/campaigns/:id`

Body is a partial `UpdateCampaignDto` — send only the fields you're changing:

```json
{
  "title": "Updated title",
  "tagline": "Updated tagline",
  "story": "<p>Updated story HTML</p>",
  "shaykhNote": "...",
  "causeType": "EDUCATION",
  "givingType": "SADAQAH",
  "isZakatEligible": false,
  "zakatJustification": null,
  "goalAmountKobo": 250000000,
  "currency": "NGN",
  "recipientType": "CHARITY",
  "location": "Kano, Nigeria",
  "urgencyLevel": "HIGH",
  "endDate": "2026-12-31T00:00:00.000Z",
  "coverImages": ["https://res.cloudinary.com/.../cover.png"],
  "milestones": [{ "id": "cuid_optional", "label": "Phase 1", "targetKobo": 5000000 }]
}
```

Response mirrors the full campaign record:

```json
{ "success": true, "data": { "id": "cuid", "slug": "...", "status": "LIVE", "...": "..." } }
```

Notes:

- `coverImages` max 3, `milestones` max 3.
- `goalAmountKobo` has **no** KYC tier cap here (unlike the campaigner's own edit) — admins can set any amount.
- Does **not** touch `status`, bank details, documents, or Paystack account fields — those have their own endpoints (see below and the [Paystack rotation guide](./frontend-paystack-account-rotation.md)).
- `404 Campaign not found` only if the ID genuinely doesn't exist (no ownership restriction).

## 2. Add/update bank details

`POST /admin/campaigns/:id/bank-details`

```json
{
  "bankCode": "058",
  "bankName": "GTBank",
  "accountNumber": "0123456789"
}
```

The account number is resolved against Paystack (must be a valid, existing account) before saving —
same validation as the campaigner's own bank-details endpoint.

```json
{
  "success": true,
  "data": {
    "campaignId": "cuid",
    "bankName": "GTBank",
    "accountName": "INFAQ CHARITY FOUNDATION",
    "accountNumber": "[encrypted]"
  }
}
```

- Upsert — calling it again for the same campaign replaces the existing bank details.
- Works regardless of campaign owner/status, same as the other endpoints on this page.
- Writes a `CAMPAIGN_BANK_DETAILS_SET` audit log entry.

## 3. Add a supporting document (evidence)

`POST /admin/campaigns/:id/documents`

```json
{
  "url": "https://res.cloudinary.com/.../doc.pdf",
  "publicId": "campaigns/documents/private/doc",
  "fileType": "pdf",
  "label": "Registration Certificate" // optional, max 100 chars
}
```

```json
{
  "success": true,
  "data": {
    "id": "cuid",
    "campaignId": "cuid",
    "url": "https://res.cloudinary.com/.../doc.pdf",
    "publicId": "campaigns/documents/private/doc",
    "fileType": "pdf",
    "label": "Registration Certificate",
    "createdAt": "2026-08-04T09:37:06.446Z"
  }
}
```

- **400** `Maximum 10 documents per campaign` once the cap is hit — remove one first.
- Upload the file to Cloudinary from the frontend first (existing upload flow), then call this with the resulting `url`/`publicId`.

## 4. Remove a supporting document

`DELETE /admin/campaigns/:id/documents/:documentId`

```json
{ "success": true }
```

- **404** `Document not found on this campaign` if the document ID doesn't belong to that campaign (or doesn't exist).
- No confirmation body needed — hard delete, so confirm with the admin in the UI before calling this.

## UX notes

- Every action here writes an audit log entry (`CAMPAIGN_ADMIN_UPDATED`, `CAMPAIGN_BANK_DETAILS_SET`, `CAMPAIGN_DOCUMENT_ADDED`, `CAMPAIGN_DOCUMENT_REMOVED`) visible in the admin audit trail — no need to build separate confirmation messaging for "this was logged."
- Since this bypasses the campaigner's own DRAFT/REJECTED-only restriction, editing a `LIVE` campaign's story/goal/etc. takes effect immediately with no re-review step — consider a stronger confirmation dialog for LIVE campaigns than for DRAFT ones.
- These endpoints don't send any notification to the campaign owner (unlike the payment-account rotation endpoints) — if the frontend wants the owner informed of a content edit, that has to be a separate deliberate action for now.
