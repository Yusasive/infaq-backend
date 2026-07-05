# Audit Logs

Immutable, append-only record of security-relevant and business-critical actions across the platform (auth events, admin actions, donations adjustments, withdrawal approvals, KYC decisions, etc.). Entries are written internally by other modules via `AuditLogsService.log()` — there is no public write endpoint.

Base paths:

- `/api/v1/audit-logs` — user-facing, own activity only
- `/api/v1/admin/audit-logs` — admin-facing, system-wide

---

## GET `/audit-logs/me`

Returns the authenticated user's own activity log (e.g. their logins, password changes, MFA events).

**Auth:** Bearer token (required). Any authenticated role.

**Query Params**

| Param      | Type                 | Required | Description                           |
| ---------- | -------------------- | -------- | ------------------------------------- |
| `category` | enum `AuditCategory` | false    | Filter by category                    |
| `action`   | string               | false    | Exact action value, e.g. `AUTH_LOGIN` |
| `status`   | enum `AuditStatus`   | false    | `SUCCESS` or `FAILURE`                |
| `dateFrom` | ISO 8601 date        | false    | Inclusive lower bound on `createdAt`  |
| `dateTo`   | ISO 8601 date        | false    | Inclusive upper bound on `createdAt`  |
| `page`     | number               | false    | Default: `1`                          |
| `limit`    | number               | false    | Default: `20`, max `100`              |

Results are scoped to `actorId = <current user>` regardless of query params — a user cannot see other users' entries through this endpoint.

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "cuid_example",
      "category": "AUTH",
      "action": "AUTH_LOGIN",
      "status": "SUCCESS",
      "description": "Logged in successfully",
      "createdAt": "2026-07-02T12:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

---

## GET `/admin/audit-logs`

List all system-wide audit log entries.

**Auth:** Bearer token + `SUPER_ADMIN` role only (guarded by `JwtAuthGuard`, `AdminIdentityGuard`, `RolesGuard`).

**Query Params**

Same as `/audit-logs/me`, plus:

| Param        | Type   | Required | Description                                         |
| ------------ | ------ | -------- | --------------------------------------------------- |
| `actorId`    | string | false    | Filter by the user who performed the action         |
| `targetType` | string | false    | Entity type affected, e.g. `Withdrawal`, `Campaign` |
| `targetId`   | string | false    | Entity id affected                                  |

**Response** `200`

```json
{
  "success": true,
  "data": [
    {
      "id": "cuid_example",
      "actorId": "cuid_admin",
      "actorEmail": "admin@infaq.ng",
      "actorRole": "SUPER_ADMIN",
      "category": "WITHDRAWAL",
      "action": "WITHDRAWAL_APPROVED",
      "status": "SUCCESS",
      "targetType": "Withdrawal",
      "targetId": "cuid_withdrawal",
      "description": "Approved withdrawal of ₦50,000 for campaign \"1000 Quran Rally\"",
      "createdAt": "2026-07-02T12:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

Includes the `actor` relation (`id`, `email`, `firstName`, `lastName`, `role`) that the `/me` endpoint omits.

---

## GET `/admin/audit-logs/:id`

Fetch a single audit log entry by id.

**Auth:** Bearer token + `SUPER_ADMIN` role only.

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "cuid_example",
    "actorId": "cuid_admin",
    "category": "WITHDRAWAL",
    "action": "WITHDRAWAL_APPROVED",
    "status": "SUCCESS",
    "description": "Approved withdrawal of ₦50,000 for campaign \"1000 Quran Rally\"",
    "createdAt": "2026-07-02T12:00:00.000Z"
  }
}
```

`404 NOT_FOUND` if the id doesn't exist.

---

## Data Model

```prisma
model AuditLog {
  id          String        @id @default(cuid())
  actorId     String?
  actorEmail  String?
  actorRole   UserRole?
  category    AuditCategory
  action      String
  status      AuditStatus   @default(SUCCESS)
  targetType  String?
  targetId    String?
  description String
  metadata    Json?
  ipAddress   String?
  userAgent   String?
  requestId   String?
  createdAt   DateTime      @default(now())
}
```

`actorId` is nullable to cover system-initiated entries and pre-auth failures (e.g. `AUTH_LOGIN_FAILED` for an unrecognized email). `actorEmail`/`actorRole` are denormalized snapshots at write time, so entries stay meaningful even if the user is later deleted or their role changes.

### `AuditCategory`

`AUTH` · `ADMIN` · `CAMPAIGN` · `DONATION` · `WITHDRAWAL` · `KYC` · `TICKET` · `CONTACT` · `NOTIFICATION`

### `AuditStatus`

`SUCCESS` (default) · `FAILURE`

### `action` values

Free-text `String` column, but every write site sources it from the `AUDIT_ACTIONS` const map (`apps/api/src/modules/audit-logs/audit-log-actions.constant.ts`) for compile-time safety without a schema migration per new action:

| Category       | Actions                                                                                                                                                                                                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH`         | `AUTH_REGISTER`, `AUTH_LOGIN`, `AUTH_LOGIN_FAILED`, `AUTH_MFA_CHALLENGE_ISSUED`, `AUTH_MFA_VERIFIED`, `AUTH_MFA_VERIFY_FAILED`, `AUTH_MFA_SETUP`, `AUTH_MFA_CONFIRMED`, `AUTH_LOGOUT`, `AUTH_TOKEN_REFRESHED`, `AUTH_TOKEN_THEFT_DETECTED`, `AUTH_PASSWORD_FORGOT_REQUESTED`, `AUTH_PASSWORD_RESET`, `AUTH_PASSWORD_CHANGED` |
| `ADMIN`        | `ADMIN_INVITE_SENT`, `ADMIN_SESSIONS_INVALIDATED`, `ADMIN_MFA_RESET`, `ADMIN_ROLE_CHANGED`, `ADMIN_USER_DEACTIVATED`, `ADMIN_USER_REACTIVATED`                                                                                                                                                                               |
| `CAMPAIGN`     | `CAMPAIGN_STATUS_CHANGED`                                                                                                                                                                                                                                                                                                    |
| `DONATION`     | `DONATION_MANUAL_ADJUSTMENT`, `DONATION_MANUAL_DELETED`, `DONATION_RECONCILED`, `DONATION_HISTORICAL_IMPORTED`                                                                                                                                                                                                               |
| `WITHDRAWAL`   | `WITHDRAWAL_CREATED`, `WITHDRAWAL_APPROVED`, `WITHDRAWAL_REJECTED`                                                                                                                                                                                                                                                           |
| `KYC`          | `KYC_SUBMITTED`, `KYC_APPROVED`, `KYC_DECLINED`                                                                                                                                                                                                                                                                              |
| `TICKET`       | `TICKET_CREATED`, `TICKET_IN_REVIEW`, `TICKET_RESOLVED`, `TICKET_CLOSED`                                                                                                                                                                                                                                                     |
| `CONTACT`      | `CONTACT_MESSAGE_SUBMITTED`, `CONTACT_MESSAGE_REPLIED`                                                                                                                                                                                                                                                                       |
| `NOTIFICATION` | `NOTIFICATION_PREFERENCES_UPDATED`                                                                                                                                                                                                                                                                                           |

New actions are added by extending this const map; no migration needed since `action` is a plain string column.

---

## Writing entries (internal — for backend contributors)

Other modules write entries through `AuditLogsService.log()`. There is no HTTP endpoint for creating entries.

```ts
await this.auditLogs.log(
  {
    actorId,
    actorRole,
    category: AuditCategory.WITHDRAWAL,
    action: AUDIT_ACTIONS.WITHDRAWAL_APPROVED,
    targetType: 'Withdrawal',
    targetId: withdrawalId,
    description: `Approved withdrawal of ${formatKoboToNaira(amountKobo)} for campaign "${campaign.title}"`,
    metadata: { amountKobo: amountKobo.toString(), transferRef },
    ...clientInfo, // { ipAddress, userAgent, requestId } — from the @ClientInfo() param decorator
  },
  tx, // optional Prisma.TransactionClient
);
```

**Transaction behavior:**

- Pass `tx` when the call site is already inside a `$transaction(async (tx) => ...)` block. The audit write becomes part of that transaction, so if it fails, the primary action (e.g. the withdrawal approval) rolls back too. Use this for actions where losing the audit trail would be unacceptable (matches the `WithdrawalAuditLog` / `CampaignReviewLog` precedent).
- Omit `tx` for standalone calls. A write failure is caught, logged via `Logger.warn`, and swallowed — it never breaks the business action the audit entry is describing.

**Current call sites:** `auth.service.ts`, `admin.service.ts`, `donations.service.ts`, `withdrawals.service.ts`, `kyc.service.ts`, `tickets.service.ts`, `contact.service.ts`, `notifications.service.ts`, `campaign-verification.service.ts`.

---

## Indexes

`actorId`, `category`, `action`, `[targetType, targetId]`, `createdAt` are all indexed to keep the filtered/paginated list queries fast as the table grows unbounded (it's append-only — no delete/update path exists).
