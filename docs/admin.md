# Admin

Base path: `/api/v1/admin`

All endpoints require:

- Bearer token (required)
- Role: `ADMIN` or `SUPER_ADMIN`
- MFA verified session

---

## Dashboard

### GET `/admin/dashboard/stats`

Admin dashboard KPIs (cached 60s).

**Response** `200`

```json
{
  "success": true,
  "data": {
    "totalCampaigns": 0,
    "liveCampaigns": 0,
    "pendingReview": 0,
    "totalDonors": 0,
    "totalRaisedKobo": 0,
    "pendingWithdrawals": 0
  }
}
```

---

### GET `/admin/donations/recent`

Last 20 donations across all campaigns.

**Response** `200`

```json
{
  "success": true,
  "data": [{ "id": "...", "amountKobo": 50000, "campaign": { "title": "..." }, "createdAt": "..." }]
}
```

---

## Campaigns

### GET `/admin/campaigns`

List all campaigns with optional status filter.

**Query Params**

| Param    | Type                  | Required | Description      |
| -------- | --------------------- | -------- | ---------------- |
| `page`   | number                | false    | Default: `1`     |
| `limit`  | number                | false    | Default: `20`    |
| `status` | enum `CampaignStatus` | false    | Filter by status |

---

### GET `/admin/campaigns/:id`

Get a single campaign by ID (full admin view).

---

### POST `/admin/campaigns`

Admin-direct campaign creation (bypasses campaigner requirement, `source=ADMIN`).

**Request Body** — same as `CreateCampaignDto` (see [campaigns.md](./campaigns.md))

**Response** `201`

---

### POST `/admin/campaigns/:id/publish`

Publish an admin-created campaign directly to `LIVE` (skips review queue).

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "LIVE" }
}
```

---

### PATCH `/admin/campaigns/:id`

Update any field on any campaign (admin override, no ownership check).

**Request Body** — same as `UpdateCampaignDto` (see [campaigns.md](./campaigns.md))

---

### POST `/admin/campaigns/:id/pause`

Pause a live campaign.

**Request Body**

| Field  | Type   | Required |
| ------ | ------ | -------- |
| `note` | string | false    |

**Response** `200`

```json
{
  "success": true,
  "data": { "status": "PAUSED" }
}
```

---

### POST `/admin/campaigns/:id/resume`

Resume a paused campaign.

**Request Body**

| Field  | Type   | Required |
| ------ | ------ | -------- |
| `note` | string | false    |

---

### POST `/admin/campaigns/:id/archive`

Archive a campaign (any status).

**Request Body**

| Field  | Type   | Required |
| ------ | ------ | -------- |
| `note` | string | false    |

---

### Donation account provisioning & rotation

`POST /admin/campaigns/:id/donation-account/provision` (backfill) and
`POST /admin/campaigns/:id/donation-account/regenerate` (rotate, `SUPER_ADMIN` only) — see
[admin-donation-account.md](./admin-donation-account.md) for full request/response details.

---

### POST `/admin/campaigns/:id/updates`

Post a campaign update. Notifies opted-in donors via email.

**Request Body**

| Field      | Type   | Required | Description    |
| ---------- | ------ | -------- | -------------- |
| `title`    | string | true     | Min 3 chars    |
| `body`     | string | true     | Min 10 chars   |
| `imageUrl` | string | false    | Cloudinary URL |

**Response** `201`

---

### GET `/admin/campaigns/:id/donors/export`

Export the donor list for a campaign as a CSV file.

**Response** — `text/csv` file download

```
Content-Disposition: attachment; filename="donors-<id>.csv"
```

---

## User management (SUPER_ADMIN only)

See [rbac.md](./rbac.md) for the full role model.

### PATCH `/admin/users/:userId/role`

Change a user's role.

**Request Body**

| Field  | Type                                 | Required |
| ------ | ------------------------------------ | -------- |
| `role` | enum `DONOR`, `ADMIN`, `SUPER_ADMIN` | true     |

Immediately invalidates all of the target user's existing sessions/tokens — they must log in
again. Rejects changing your own role or demoting/deactivating the last active `SUPER_ADMIN`.

---

### POST `/admin/users/:userId/deactivate`

Soft-deletes the target user's account (`deletedAt`) and invalidates their sessions/tokens.

---

### POST `/admin/users/:userId/reactivate`

Clears `deletedAt` on a previously deactivated account.
