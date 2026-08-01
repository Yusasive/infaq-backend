# Campaign Deletion (SUPER_ADMIN only)

Base path: `/api/v1/admin`

Both endpoints below require:

- Bearer token (required)
- Role: `SUPER_ADMIN` (not `ADMIN`)
- MFA verified session

Deletion is **hard** (permanent, not reversible) and is **blocked** if the campaign has any
donation, withdrawal, or recurring-plan history — real money history is never destroyed. Use
`POST /admin/campaigns/:id/archive` instead for campaigns that have received donations.

---

## DELETE `/admin/campaigns/:id`

Permanently deletes a single campaign and its non-financial data (documents, milestones,
updates, bank details, review logs).

**Request Body**

| Field    | Type   | Required | Description                                                                                     |
| -------- | ------ | -------- | ----------------------------------------------------------------------------------------------- |
| `reason` | string | **yes**  | Min 10 chars. Stored in the audit log and sent to the campaign owner as an in-app notification. |

```json
{
  "reason": "Duplicate submission of campaign cm_abc123"
}
```

**Response** `200`

```json
{
  "success": true,
  "data": { "deleted": true, "campaignId": "cuid_example" }
}
```

**Errors**

| Status | Cause                                                                              |
| ------ | ---------------------------------------------------------------------------------- |
| `400`  | `reason` missing or under 10 characters                                            |
| `403`  | Actor is not `SUPER_ADMIN`                                                         |
| `404`  | Campaign doesn't exist or is already deleted                                       |
| `409`  | Campaign has donation, withdrawal, or recurring-plan history — use Archive instead |

---

## POST `/admin/campaigns/bulk-delete`

Deletes up to 100 campaigns in one call. Each ID is processed **independently** — one campaign
failing (history exists, bad ID) does not fail the rest of the batch. Same `reason` is applied
to every campaign in the batch.

**Request Body**

| Field         | Type       | Required | Description                                           |
| ------------- | ---------- | -------- | ----------------------------------------------------- |
| `campaignIds` | `string[]` | **yes**  | 1–100 campaign IDs. Duplicates are ignored.           |
| `reason`      | string     | **yes**  | Min 10 chars, applied to every campaign in the batch. |

```json
{
  "campaignIds": ["cuid_1", "cuid_2", "cuid_3"],
  "reason": "Bulk removal of spam submissions flagged 2026-07-27"
}
```

**Response** `200` — always `200`, even when some items fail. Check `results` for per-item outcome.

```json
{
  "success": true,
  "data": {
    "total": 3,
    "deletedCount": 2,
    "failedCount": 1,
    "results": [
      { "campaignId": "cuid_1", "deleted": true },
      { "campaignId": "cuid_2", "deleted": true },
      {
        "campaignId": "cuid_3",
        "deleted": false,
        "error": "Cannot hard-delete a campaign with donation, withdrawal, or recurring-plan history. Use archive instead to preserve financial records."
      }
    ]
  }
}
```

**Errors**

| Status | Cause                                                    |
| ------ | -------------------------------------------------------- |
| `400`  | `campaignIds` empty, over 100 items, or `reason` invalid |
| `403`  | Actor is not `SUPER_ADMIN`                               |

A `404` for a missing campaign ID does **not** raise an HTTP error — it appears as a failed
entry in `results` (`error` matching `"not found"`), same as the `409` history-blocked case.

---

## Frontend integration notes

- Both endpoints notify each deleted campaign's owner in-app ("Your campaign was deleted",
  with the reason shown).
- Confirm-before-send UX is strongly recommended — this is irreversible. Consider requiring the
  admin to type the campaign title (or a count for bulk) before enabling the submit button.
- For bulk delete, render the `results` array so the admin can see exactly which campaigns
  failed and why, rather than treating the whole request as pass/fail.
