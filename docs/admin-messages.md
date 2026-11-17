# Admin Email Messaging

Base path: `/api/v1`

Admins can send an email to individual users or to a whole audience (all users, donors, or campaigners) from the dashboard. Every send is recorded in a history list and written to the audit log.

All routes require `ADMIN` or `SUPER_ADMIN` role with MFA verified.

---

## Enums

### `AdminMessageAudience`

| Value         | Who receives it                           |
| ------------- | ----------------------------------------- |
| `SELECTED`    | Only the users listed in `userIds`        |
| `ALL_USERS`   | Every eligible user                       |
| `DONORS`      | Users who have made at least one donation |
| `CAMPAIGNERS` | Users with `isCampaigner = true`          |

**Eligible user** = active (not deleted) **and** email verified. Everyone else is silently skipped for bulk audiences.

---

## Endpoints

### POST `/admin/messages`

Send an email.

- Auth: Bearer token (admin + MFA)
- Rate limit: 10 requests per minute

**Request Body**

| Field      | Type                   | Required      | Constraints                                        |
| ---------- | ---------------------- | ------------- | -------------------------------------------------- |
| `subject`  | string                 | yes           | 3–150 characters                                   |
| `body`     | string                 | yes           | 10–5000 characters, **plain text**                 |
| `audience` | `AdminMessageAudience` | yes           |                                                    |
| `userIds`  | string[]               | if `SELECTED` | 1–200 unique user ids. Ignored for other audiences |

**Example — specific users**

```json
{
  "subject": "Update on your campaign",
  "body": "We have reviewed your documents and everything looks good.\n\nPlease keep your campaign page updated so donors can see progress.",
  "audience": "SELECTED",
  "userIds": ["cluser1", "cluser2"]
}
```

**Example — audience**

```json
{
  "subject": "Ramadan campaign deadlines",
  "body": "Assalamu alaykum. Please submit any pending campaigns before...",
  "audience": "CAMPAIGNERS"
}
```

**Behaviour**

- `body` is plain text. Any HTML is stripped, so don't offer a rich-text editor. A blank line starts a new paragraph; a single newline becomes a line break.
- The email greets each user by first name and uses the standard infaq.ng template.
- Emails are queued and delivered in the background. A `201` means "queued", not "delivered".
- The send is saved to history and logged in the audit log as `ADMIN_MESSAGE_SENT`.

**Response** `201`

```json
{
  "success": true,
  "data": {
    "id": "clmsg1",
    "audience": "SELECTED",
    "recipientCount": 2,
    "message": "Email queued for 2 recipient(s)."
  }
}
```

**Errors**

| Status | Reason                                                                                           |
| ------ | ------------------------------------------------------------------------------------------------ |
| `400`  | Validation failed (missing/short/long fields, `userIds` missing or over 200 for `SELECTED`)      |
| `400`  | `No eligible recipients for this audience`                                                       |
| `400`  | `Some selected users do not exist, are deactivated, or have no verified email` — nothing is sent |
| `400`  | `Subject or message is empty after removing markup`                                              |
| `401`  | Missing/invalid token                                                                            |
| `403`  | Not an admin, or MFA not verified                                                                |
| `429`  | Rate limit exceeded                                                                              |

---

### GET `/admin/messages`

History of sent emails, newest first.

- Auth: Bearer token (admin + MFA)

**Query Params**

| Param   | Type   | Required | Description             |
| ------- | ------ | -------- | ----------------------- |
| `page`  | number | no       | Default `1`             |
| `limit` | number | no       | Default `20`, max `100` |

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "clmsg1",
      "subject": "Update on your campaign",
      "audience": "SELECTED",
      "recipientCount": 2,
      "createdAt": "2026-11-17T12:00:00.000Z",
      "sentBy": {
        "id": "cladmin1",
        "email": "admin@infaq.ng",
        "firstName": "Aisha",
        "lastName": "Bello"
      }
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

> The list omits `body`. Use `GET /admin/messages/:id` for the full text.

---

### GET `/admin/messages/:id`

Get one sent email including its body.

- Auth: Bearer token (admin + MFA)

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "clmsg1",
    "subject": "Update on your campaign",
    "body": "We have reviewed your documents...",
    "audience": "SELECTED",
    "recipientCount": 2,
    "sentById": "cladmin1",
    "createdAt": "2026-11-17T12:00:00.000Z",
    "sentBy": {
      "id": "cladmin1",
      "email": "admin@infaq.ng",
      "firstName": "Aisha",
      "lastName": "Bello"
    }
  }
}
```

**Errors**

| Status | Reason              |
| ------ | ------------------- |
| `404`  | `Message not found` |

---

## Frontend Guide

### Suggested screens

1. **Compose** — subject input, body textarea (plain text), audience selector.
   - When `SELECTED`, show a user picker backed by `GET /admin/users?search=...` (see [admin.md](./admin.md)); submit the chosen ids as `userIds`. Cap the picker at 200.
   - For bulk audiences, show a confirmation dialog ("This will email every campaigner. Continue?") — there is no undo once queued.
2. **Sent history** — table from `GET /admin/messages` with pagination; row click opens the detail from `GET /admin/messages/:id`.

### Notes

- Disable the send button while the request is in flight to avoid double-sends; the API does not de-duplicate identical sends.
- `recipientCount` is the number of users matched at send time. Show it in the success toast.
- The picker can include users who aren't eligible (deactivated or unverified). If one is selected the whole request fails with a `400` — surface the error message and let the admin adjust.
- There is no per-user delivery status. "Queued" is the final state shown in the UI.
- Recipients can't opt out of these emails, so keep bulk sends for important account or platform communication.

### Example

```ts
const res = await api.post('/admin/messages', {
  subject,
  body,
  audience: 'SELECTED',
  userIds,
});
toast.success(res.data.message); // "Email queued for 2 recipient(s)."
```
