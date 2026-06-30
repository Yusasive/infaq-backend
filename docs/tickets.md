# Support Tickets

Base path: `/api/v1`

Users can raise support tickets for any issue — especially refund requests. Admins manage the ticket lifecycle from `OPEN` through to `RESOLVED` or `CLOSED`.

---

## Enums

### `TicketCategory`

| Value       | Use case                            |
| ----------- | ----------------------------------- |
| `REFUND`    | Request a refund on a donation      |
| `TECHNICAL` | App or platform technical problems  |
| `GENERAL`   | General enquiries                   |
| `OTHER`     | Anything that doesn't fit the above |

### `TicketStatus`

| Value       | Description                                      |
| ----------- | ------------------------------------------------ |
| `OPEN`      | Newly raised — awaiting admin action             |
| `IN_REVIEW` | Admin has picked it up and is investigating      |
| `RESOLVED`  | Admin has closed it with a resolution note       |
| `CLOSED`    | Administratively closed without a formal resolve |

---

## User Endpoints

### POST `/tickets`

Raise a new support ticket.

- Auth: Bearer token (required)

**Request Body**

| Field         | Type             | Required | Constraints                                                     |
| ------------- | ---------------- | -------- | --------------------------------------------------------------- |
| `category`    | `TicketCategory` | yes      | One of `REFUND`, `TECHNICAL`, `GENERAL`, `OTHER`                |
| `subject`     | string           | yes      | 5–150 characters                                                |
| `description` | string           | yes      | 20–2000 characters                                              |
| `donationId`  | string           | no\*     | Required when `category` is `REFUND`; must belong to the caller |

**Rules**

- `donationId` is mandatory when `category = REFUND` and is blocked for all other categories.
- The referenced donation must belong to the authenticated user.

**Example — General enquiry**

```json
{
  "category": "GENERAL",
  "subject": "How long does a campaign stay live?",
  "description": "I launched a campaign two weeks ago and am wondering how long it will remain visible on the platform before it is archived."
}
```

**Example — Refund request**

```json
{
  "category": "REFUND",
  "subject": "Refund request for failed campaign",
  "description": "The campaign I donated to did not meet its goal and has since been taken down. I would like to request a full refund of my donation.",
  "donationId": "clxxx"
}
```

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clticket1",
    "userId": "clyyy",
    "category": "REFUND",
    "subject": "Refund request for failed campaign",
    "description": "The campaign I donated to did not meet its goal...",
    "donationId": "clxxx",
    "status": "OPEN",
    "resolvedById": null,
    "resolvedAt": null,
    "resolution": null,
    "createdAt": "2026-06-30T12:00:00.000Z",
    "updatedAt": "2026-06-30T12:00:00.000Z"
  }
}
```

**Errors**

| Status | Reason                                            |
| ------ | ------------------------------------------------- |
| `400`  | `donationId` is required for REFUND category      |
| `400`  | `donationId` must not be provided for non-REFUND  |
| `404`  | Referenced donation not found or not owned by you |

---

### GET `/tickets/my`

List your own tickets (paginated, newest first).

- Auth: Bearer token (required)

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
        "id": "clticket1",
        "category": "REFUND",
        "subject": "Refund request for failed campaign",
        "status": "OPEN",
        "donationId": "clxxx",
        "createdAt": "2026-06-30T12:00:00.000Z"
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20
  }
}
```

---

### GET `/tickets/my/:id`

View a single ticket you own.

- Auth: Bearer token (required)

**Rules**

- Returns `403 Forbidden` if the ticket exists but belongs to another user.

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clticket1",
    "category": "REFUND",
    "subject": "Refund request for failed campaign",
    "description": "The campaign I donated to did not meet its goal...",
    "status": "OPEN",
    "donationId": "clxxx",
    "donation": {
      "id": "clxxx",
      "amountKobo": 500000,
      "currency": "NGN",
      "status": "SUCCESSFUL"
    },
    "resolvedById": null,
    "resolvedAt": null,
    "resolution": null,
    "createdAt": "2026-06-30T12:00:00.000Z",
    "updatedAt": "2026-06-30T12:00:00.000Z"
  }
}
```

**Errors**

| Status | Reason                         |
| ------ | ------------------------------ |
| `403`  | Ticket belongs to another user |
| `404`  | Ticket not found               |

---

## Admin Endpoints

All admin ticket routes require `ADMIN` or `SUPER_ADMIN` role with MFA verified.

---

### GET `/admin/tickets`

List all tickets with optional filters.

- Auth: Bearer token (admin + MFA)

**Query Params**

| Param      | Type             | Required | Description        |
| ---------- | ---------------- | -------- | ------------------ |
| `page`     | number           | no       | Default `1`        |
| `limit`    | number           | no       | Default `20`       |
| `status`   | `TicketStatus`   | no       | Filter by status   |
| `category` | `TicketCategory` | no       | Filter by category |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "clticket1",
        "category": "REFUND",
        "subject": "Refund request for failed campaign",
        "status": "OPEN",
        "createdAt": "2026-06-30T12:00:00.000Z",
        "user": {
          "id": "clyyy",
          "email": "donor@example.com",
          "firstName": "Yusuf",
          "lastName": "Abdullahi"
        }
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20
  }
}
```

---

### GET `/admin/tickets/:id`

View a single ticket in full detail.

- Auth: Bearer token (admin + MFA)

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clticket1",
    "category": "REFUND",
    "subject": "Refund request for failed campaign",
    "description": "The campaign I donated to did not meet its goal...",
    "status": "OPEN",
    "donationId": "clxxx",
    "donation": {
      "id": "clxxx",
      "amountKobo": 500000,
      "currency": "NGN",
      "status": "SUCCESSFUL"
    },
    "user": {
      "id": "clyyy",
      "email": "donor@example.com",
      "firstName": "Yusuf",
      "lastName": "Abdullahi"
    },
    "resolvedBy": null,
    "resolvedAt": null,
    "resolution": null,
    "createdAt": "2026-06-30T12:00:00.000Z",
    "updatedAt": "2026-06-30T12:00:00.000Z"
  }
}
```

**Errors**

| Status | Reason           |
| ------ | ---------------- |
| `404`  | Ticket not found |

---

### PATCH `/admin/tickets/:id/review`

Mark a ticket as `IN_REVIEW`.

- Auth: Bearer token (admin + MFA)

**Rules**

- Ticket must currently be `OPEN`.

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Ticket marked as in review" }
}
```

**Errors**

| Status | Reason                       |
| ------ | ---------------------------- |
| `400`  | Ticket is not in OPEN status |
| `404`  | Ticket not found             |

---

### PATCH `/admin/tickets/:id/resolve`

Resolve a ticket with a resolution note.

- Auth: Bearer token (admin + MFA)

**Request Body**

| Field        | Type   | Required | Constraints        |
| ------------ | ------ | -------- | ------------------ |
| `resolution` | string | yes      | 10–1000 characters |

**Rules**

- Cannot resolve a ticket that is already `RESOLVED` or `CLOSED`.

**Example**

```json
{
  "resolution": "We have reviewed your refund request and have initiated the refund to your original payment method. Please allow 3–5 business days for it to reflect."
}
```

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Ticket resolved" }
}
```

**Errors**

| Status | Reason                               |
| ------ | ------------------------------------ |
| `400`  | Ticket is already resolved or closed |
| `404`  | Ticket not found                     |

---

### PATCH `/admin/tickets/:id/close`

Close a ticket without a formal resolution.

- Auth: Bearer token (admin + MFA)

**Rules**

- Cannot close a ticket that is already `CLOSED`.

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Ticket closed" }
}
```

**Errors**

| Status | Reason                   |
| ------ | ------------------------ |
| `400`  | Ticket is already closed |
| `404`  | Ticket not found         |

---

## Ticket Lifecycle

```
OPEN ──► IN_REVIEW ──► RESOLVED
  │                       │
  └──────────────────► CLOSED
```

- Any `OPEN` ticket can be closed directly without going through `IN_REVIEW`.
- `RESOLVED` and `CLOSED` are terminal states.
