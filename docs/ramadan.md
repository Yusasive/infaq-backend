# Ramadan Seasons API (INF-105 Expanded)

Base paths:

- Public: `/api/v1/ramadan`
- Admin (`ADMIN` / `SUPER_ADMIN`): `/api/v1/admin/ramadan`

---

## 1. How the Season Milestone Total Is Calculated

Each Ramadan season's `totalRaisedKobo` is computed directly from immutable per-donation season attribution (`Donation.ramadanSeasonId`):

```sql
SELECT COALESCE(SUM("amountKobo"), 0)
FROM "Donation"
WHERE "ramadanSeasonId" = :seasonId
  AND "status" = 'SUCCESSFUL';
```

### Key Guarantees

1. **Immutable attribution:** When a donation is created (online Paystack checkout via `/donations/initiate`, Paystack Dedicated Virtual Account bank transfer webhook, recurring subscription charge, or admin manual adjustment), the backend checks whether the target campaign is currently assigned to a `PUBLISHED` `RamadanSeason` and stamps `Donation.ramadanSeasonId` once on the donation row.
2. **Later campaign edits cannot change past totals:** Unassigning a campaign from a season, moving a campaign to a future year's season, editing campaign metadata, or archiving a season **never** modifies `Donation.ramadanSeasonId`. Past seasons always retain their exact historical results.
3. **Refunds and reversals are accounted for:**
   - Only `status = 'SUCCESSFUL'` donations are included — `PENDING` and `FAILED` donations are excluded.
   - When a donation is refunded, its status changes to `REFUNDED`, automatically excluding it from the season total.
   - Negative manual admin adjustments (`PaymentGateway.MANUAL`, negative `amountKobo`, `status = 'SUCCESSFUL'`) also carry `ramadanSeasonId`, so reversals subtract directly from the sum. Display totals are clamped to `>= 0`.
4. **Donor count:** Counts distinct non-null `donorEmail` values plus individual null-`donorEmail` `SUCCESSFUL` donations attributed to the season (matching platform stats semantics).
5. **Percent funded:** `goalAmountKobo > 0 ? Math.floor((totalRaisedKobo * 100) / goalAmountKobo) : 0`.
6. **Webinars are isolated:** `RamadanWebinar` records have no relation to `Campaign` or `Donation`, cannot enter donation checkout, and never affect fundraising totals.

---

## 2. Public Endpoints

### `GET /api/v1/ramadan/active`

Returns the currently `PUBLISHED` Ramadan season (cached 30s), its approved `LIVE` campaigns ordered by `displayOrder ASC, assignedAt ASC` with their card badge (`badge.name`), season goal, raised milestone, and published webinars.

**When no season is published (clear inactive state):**

```json
{
  "success": true,
  "data": {
    "active": false,
    "season": null,
    "campaigns": [],
    "webinars": []
  }
}
```

**When a season is published:**

```json
{
  "success": true,
  "data": {
    "active": true,
    "season": {
      "id": "cuid_season",
      "year": 2027,
      "name": "Ramadan 1448 AH (2027)",
      "slug": "ramadan-2027",
      "description": "Multiply your charity this Ramadan.",
      "startDate": "2027-02-08T00:00:00.000Z",
      "endDate": "2027-03-10T23:59:59.000Z",
      "status": "PUBLISHED",
      "currency": "NGN",
      "goalAmountKobo": "5000000000",
      "publishedAt": "2027-02-01T12:00:00.000Z",
      "totalRaisedKobo": "1250000000",
      "percentFunded": 25,
      "donorCount": 142,
      "campaignCount": 6
    },
    "campaigns": [
      {
        "assignmentId": "cuid_assignment",
        "displayOrder": 0,
        "badge": { "id": "cuid_type", "name": "Iftar", "slug": "iftar" },
        "campaign": {
          "id": "cuid_campaign",
          "slug": "ab3it",
          "title": "Feed 1,000 Families This Ramadan",
          "status": "LIVE",
          "goalAmountKobo": "500000000",
          "amountRaisedKobo": "180000000",
          "organizerName": "Al-Noor Relief Foundation"
        }
      }
    ],
    "webinars": [
      {
        "id": "cuid_webinar",
        "title": "Maximizing the Last 10 Nights",
        "description": "Live reflections session.",
        "scheduledAt": "2027-02-28T19:00:00.000Z",
        "endAt": "2027-02-28T20:30:00.000Z",
        "speakers": ["Sheikh Abdullah Ibrahim", "Dr. Amina Bello"],
        "attendanceUrl": "https://zoom.us/j/1234567890",
        "displayOrder": 0
      }
    ]
  }
}
```

### `GET /api/v1/ramadan/seasons`

Lists all `PUBLISHED` and `ARCHIVED` seasons (newest year first) with their preserved fundraising totals.

### `GET /api/v1/ramadan/seasons/:slug`

Returns a specific `PUBLISHED` or `ARCHIVED` season with its preserved totals, campaigns (`LIVE` and `COMPLETED`), and published webinars.

---

## 3. Admin Endpoints (`ADMIN` / `SUPER_ADMIN`)

| Method   | Path                                                      | Description                                                                                      |
| -------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET`    | `/api/v1/admin/ramadan/seasons`                           | List all seasons (`DRAFT`, `PUBLISHED`, `ARCHIVED`) with totals                                  |
| `POST`   | `/api/v1/admin/ramadan/seasons`                           | Create a yearly season (`year`, `name`, `startDate`, `endDate`, `goalAmountKobo`, `status`)      |
| `GET`    | `/api/v1/admin/ramadan/seasons/:id`                       | Full season detail including all assigned campaigns (any status), badges, and webinars           |
| `PATCH`  | `/api/v1/admin/ramadan/seasons/:id`                       | Update season or transition `DRAFT` / `PUBLISHED` / `ARCHIVED` (at most one `PUBLISHED` allowed) |
| `POST`   | `/api/v1/admin/ramadan/seasons/:id/campaigns`             | Assign existing campaign with optional `campaignTypeId` (badge) and `displayOrder`               |
| `PATCH`  | `/api/v1/admin/ramadan/seasons/:id/campaigns/reorder`     | Bulk update `displayOrder` (and optional `campaignTypeId`)                                       |
| `DELETE` | `/api/v1/admin/ramadan/seasons/:id/campaigns/:campaignId` | Unassign campaign (preserves past donation attribution)                                          |
| `GET`    | `/api/v1/admin/ramadan/campaign-types`                    | List admin-managed campaign badges (e.g., _Ramadan Waqf_, _Iftar_)                               |
| `POST`   | `/api/v1/admin/ramadan/campaign-types`                    | Create a campaign badge                                                                          |
| `PATCH`  | `/api/v1/admin/ramadan/campaign-types/:id`                | Rename or toggle `isActive` on a badge                                                           |
| `DELETE` | `/api/v1/admin/ramadan/campaign-types/:id`                | Delete a badge                                                                                   |
| `POST`   | `/api/v1/admin/ramadan/seasons/:id/webinars`              | Add a webinar event to a season                                                                  |
| `PATCH`  | `/api/v1/admin/ramadan/webinars/:id`                      | Update a webinar event                                                                           |
| `DELETE` | `/api/v1/admin/ramadan/webinars/:id`                      | Delete a webinar event                                                                           |
