# Infaq.ng API — Developer Documentation

Base URL: `http://localhost:3001/api/v1`  
Swagger UI: `http://localhost:3001/api/docs`

---

## Authentication

All protected routes require a Bearer token in the `Authorization` header:

```
Authorization: Bearer <access_token>
```

Refresh tokens are stored in an `HttpOnly` cookie named `refresh_token`.

---

## Modules

| File                                                   | Description                                   |
| ------------------------------------------------------ | --------------------------------------------- |
| [auth.md](./auth.md)                                   | Registration, login, MFA, tokens, profile     |
| [rbac.md](./rbac.md)                                   | Roles, guard chain, permission matrix         |
| [campaigns.md](./campaigns.md)                         | Campaign CRUD, submission, milestones         |
| [donations.md](./donations.md)                         | Initiate donations, receipts, recurring plans |
| [payments.md](./payments.md)                           | Paystack webhook receiver                     |
| [withdrawals.md](./withdrawals.md)                     | Withdrawal requests, approval, rejection      |
| [uploads.md](./uploads.md)                             | Cloudinary signed upload URLs                 |
| [admin.md](./admin.md)                                 | Admin dashboard, campaign management, exports |
| [campaign-verification.md](./campaign-verification.md) | Review queue, approve/reject campaigns        |
| [kyc.md](./kyc.md)                                     | KYC tier system, submission, admin review     |
| [tickets.md](./tickets.md)                             | Support tickets & refund requests             |
| [contact.md](./contact.md)                             | Contact us form, admin inbox & reply          |
| [admin-messages.md](./admin-messages.md)               | Admin emails to users & audiences, history    |
| [audit-logs.md](./audit-logs.md)                       | Activity log, system-wide admin audit trail   |
| [blog.md](./blog.md)                                   | Blog posts, categories, tags, comments        |

---

## Response Format

All responses are wrapped by the global `ResponseTransformInterceptor`:

```json
{
  "success": true,
  "data": { ... }
}
```

Errors are shaped by the global `HttpExceptionFilter`:

```json
{
  "success": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "Campaign not found",
    "statusCode": 404,
    "timestamp": "2026-05-19T14:00:00.000Z",
    "path": "/api/v1/campaigns/xyz"
  }
}
```

---

## Rate Limits

| Throttle Name | Window | Max Requests |
| ------------- | ------ | ------------ |
| `default`     | 60s    | 100          |
| `auth`        | 60s    | 5            |
| `donation`    | 60s    | 10           |
| `submit`      | 24h    | 3            |
