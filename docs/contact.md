# Contact Us

Base path: `/api/v1`

The public contact form lets anyone send a message to the infaq.ng team. Admins can view all messages on their dashboard and reply directly — the reply is emailed to the original sender.

---

## Enums

### `ContactMessageStatus`

| Value     | Description                                    |
| --------- | ---------------------------------------------- |
| `UNREAD`  | Message submitted, not yet opened by any admin |
| `READ`    | An admin has opened the message                |
| `REPLIED` | An admin has sent a reply                      |

---

## Public Endpoints

### POST `/contact`

Submit a contact message.

- Auth: Public (no token required)
- Rate limit: 3 requests per 5 minutes per IP

**Request Body**

| Field     | Type   | Required | Constraints         |
| --------- | ------ | -------- | ------------------- |
| `name`    | string | yes      | 2–100 characters    |
| `email`   | string | yes      | Valid email address |
| `subject` | string | yes      | 5–150 characters    |
| `message` | string | yes      | 20–2000 characters  |

**Example**

```json
{
  "name": "Yusuf Abdullahi",
  "email": "yusuf@example.com",
  "subject": "Question about donation refund",
  "message": "I donated to a campaign last week and would like to understand the refund process if the campaign goal is not met."
}
```

**Side effects**

- Message saved to the database with status `UNREAD`.
- All admin users receive an email notification with the sender details and a link to the admin dashboard.

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clcontact1",
    "name": "Yusuf Abdullahi",
    "email": "yusuf@example.com",
    "subject": "Question about donation refund",
    "message": "I donated to a campaign last week...",
    "status": "UNREAD",
    "repliedById": null,
    "repliedAt": null,
    "replyMessage": null,
    "createdAt": "2026-06-30T12:00:00.000Z"
  }
}
```

**Errors**

| Status | Reason                                   |
| ------ | ---------------------------------------- |
| `429`  | Rate limit exceeded (3 per 5 min per IP) |

---

## Admin Endpoints

All admin contact routes require `ADMIN` or `SUPER_ADMIN` role with MFA verified.

---

### GET `/admin/contact`

List all contact messages, optionally filtered by status.

- Auth: Bearer token (admin + MFA)

**Query Params**

| Param    | Type                   | Required | Description      |
| -------- | ---------------------- | -------- | ---------------- |
| `status` | `ContactMessageStatus` | no       | Filter by status |

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "clcontact1",
      "name": "Yusuf Abdullahi",
      "email": "yusuf@example.com",
      "subject": "Question about donation refund",
      "status": "UNREAD",
      "createdAt": "2026-06-30T12:00:00.000Z"
    }
  ]
}
```

> The list view returns summary fields only (`id`, `name`, `email`, `subject`, `status`, `createdAt`). Use `GET /admin/contact/:id` for the full message.

---

### GET `/admin/contact/unread-count`

Get the count of unread contact messages.

- Auth: Bearer token (admin + MFA)

**Response** `200`

```json
{
  "success": true,
  "data": { "count": 3 }
}
```

---

### GET `/admin/contact/:id`

View a single contact message in full.

- Auth: Bearer token (admin + MFA)

**Side effects**

- If the message status is `UNREAD`, it is automatically updated to `READ` on open.

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clcontact1",
    "name": "Yusuf Abdullahi",
    "email": "yusuf@example.com",
    "subject": "Question about donation refund",
    "message": "I donated to a campaign last week...",
    "status": "READ",
    "repliedById": null,
    "repliedAt": null,
    "replyMessage": null,
    "repliedBy": null,
    "createdAt": "2026-06-30T12:00:00.000Z",
    "updatedAt": "2026-06-30T12:01:00.000Z"
  }
}
```

**Errors**

| Status | Reason            |
| ------ | ----------------- |
| `404`  | Message not found |

---

### POST `/admin/contact/:id/reply`

Reply to a contact message. The reply is emailed to the original sender.

- Auth: Bearer token (admin + MFA)

**Request Body**

| Field          | Type   | Required | Constraints       |
| -------------- | ------ | -------- | ----------------- |
| `replyMessage` | string | yes      | Min 10 characters |

**Rules**

- A message can only be replied to once. Attempting to reply again returns `400`.

**Example**

```json
{
  "replyMessage": "Thank you for contacting us. Donations to campaigns that do not meet their goal are eligible for a full refund. Please raise a support ticket and our team will process it within 3–5 business days."
}
```

**Side effects**

- Message status → `REPLIED`, `repliedById` and `repliedAt` set.
- The original sender receives an email with the admin's reply quoted below their original message.

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clcontact1",
    "status": "REPLIED",
    "repliedAt": "2026-06-30T14:00:00.000Z",
    "replyMessage": "Thank you for contacting us. Donations to campaigns...",
    "repliedBy": {
      "id": "cladmin1",
      "firstName": "Admin",
      "lastName": "User",
      "email": "admin@infaq.ng"
    }
  }
}
```

**Errors**

| Status | Reason                              |
| ------ | ----------------------------------- |
| `400`  | Message has already been replied to |
| `404`  | Message not found                   |

---

## Message Lifecycle

```
UNREAD ──► READ ──► REPLIED
```

- Status changes to `READ` automatically when an admin opens the message.
- `REPLIED` is a terminal state — a message cannot be replied to more than once.
