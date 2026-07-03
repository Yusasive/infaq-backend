# Auth

Base path: `/api/v1/auth`

---

## POST `/auth/register`

Register a new user account.

- Auth: Public
- Rate limit: `auth` (5 req/60s)

**Request Body**

| Field          | Type    | Required | Description               |
| -------------- | ------- | -------- | ------------------------- |
| `email`        | string  | true     | Valid email address       |
| `password`     | string  | true     | Min 8, max 128 characters |
| `firstName`    | string  | false    | Max 100 characters        |
| `lastName`     | string  | false    | Max 100 characters        |
| `isCampaigner` | boolean | false    | Default: `false`          |

**Response** `201`

```json
{
  "success": true,
  "data": {
    "message": "Registration successful. Please verify your email."
  }
}
```

---

## POST `/auth/login`

Login and receive an access token + refresh token cookie.

- Auth: Public
- Rate limit: `auth` (5 req/60s)

**Request Body**

| Field      | Type   | Required |
| ---------- | ------ | -------- |
| `email`    | string | true     |
| `password` | string | true     |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "accessToken": "<jwt>",
    "user": { "id": "...", "email": "...", "role": "DONOR" }
  }
}
```

> Admin accounts with MFA enabled will receive a `tempToken` instead and must complete `/auth/mfa/verify`.

---

## POST `/auth/mfa/verify`

Complete admin login by verifying a TOTP code.

- Auth: Public
- Rate limit: `auth` (5 req/60s)

**Request Body**

| Field       | Type   | Required | Description                               |
| ----------- | ------ | -------- | ----------------------------------------- |
| `tempToken` | string | true     | Temporary JWT issued after password check |
| `totpCode`  | string | true     | 6-digit TOTP code                         |

**Response** `200` — same shape as `/auth/login`

---

## POST `/auth/refresh`

Rotate the refresh token and receive a new access token.

- Auth: Cookie `refresh_token`

**Response** `200`

```json
{
  "success": true,
  "data": { "accessToken": "<new_jwt>" }
}
```

---

## POST `/auth/logout`

Logout, blacklist the access token, and clear the refresh cookie.

- Auth: Bearer token (required)

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Logged out successfully" }
}
```

---

## POST `/auth/forgot-password`

Send a password reset email.

- Auth: Public
- Rate limit: `auth` (5 req/60s)

**Request Body**

| Field   | Type   | Required |
| ------- | ------ | -------- |
| `email` | string | true     |

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Password reset email sent" }
}
```

---

## POST `/auth/reset-password`

Reset password using the token from the email.

- Auth: Public

**Request Body**

| Field         | Type   | Required | Description               |
| ------------- | ------ | -------- | ------------------------- |
| `token`       | string | true     | Reset token from email    |
| `newPassword` | string | true     | Min 8, max 128 characters |

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Password reset successful" }
}
```

---

## GET `/auth/verify-email?token=`

Verify email address using the token from the verification email.

- Auth: Public

**Query Params**

| Param   | Required |
| ------- | -------- |
| `token` | true     |

**Response** `200`

```json
{
  "success": true,
  "data": { "message": "Email verified successfully" }
}
```

---

## POST `/auth/resend-verification`

Resend the email verification link.

- Auth: Public
- Rate limit: `auth` (3 req/60s)

**Request Body**

| Field   | Type   | Required |
| ------- | ------ | -------- |
| `email` | string | true     |

---

## POST `/auth/mfa/setup`

Initiate MFA setup for an admin account. Returns a QR code URI.

- Auth: Bearer token (required) — Admin only

**Response** `200`

```json
{
  "success": true,
  "data": { "qrCodeUri": "otpauth://totp/..." }
}
```

---

## POST `/auth/mfa/confirm`

Confirm MFA is working by submitting a TOTP code.

- Auth: Bearer token (required) — Admin only

**Request Body**

| Field      | Type   | Required |
| ---------- | ------ | -------- |
| `totpCode` | string | true     |

---

## GET `/auth/me`

Get the currently authenticated user's profile.

- Auth: Bearer token (required)

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "...",
    "email": "...",
    "role": "DONOR",
    "isCampaigner": false,
    "firstName": "Yusuf",
    "lastName": "Abdullahi",
    "phone": "+2348012345678",
    "avatarUrl": "https://example.com/avatar.jpg",
    "bio": "A passionate donor.",
    "dateOfBirth": "1995-06-15T00:00:00.000Z",
    "gender": "MALE",
    "country": "Nigeria",
    "city": "Lagos",
    "emailVerified": "2026-06-27T10:56:27.507Z",
    "lastLoginAt": "2026-06-30T10:00:00.000Z",
    "mfaEnabled": false,
    "campaignerTier": "UNVERIFIED",
    "createdAt": "2026-06-27T10:56:27.509Z",
    "updatedAt": "2026-06-30T10:00:00.000Z",
    "deletedAt": null
  }
}
```

---

## PATCH `/auth/profile`

Update the authenticated user's profile. All fields are optional — omitted fields are left unchanged.

- Auth: Bearer token (required)

**Request Body**

| Field         | Type   | Required | Validation                                               |
| ------------- | ------ | -------- | -------------------------------------------------------- |
| `firstName`   | string | false    | Max 100 characters                                       |
| `lastName`    | string | false    | Max 100 characters                                       |
| `phone`       | string | false    | Valid international phone number (e.g. `+2348012345678`) |
| `avatarUrl`   | string | false    | Valid URL                                                |
| `bio`         | string | false    | Max 500 characters                                       |
| `dateOfBirth` | string | false    | ISO 8601 date string (e.g. `"1995-06-15"`)               |
| `gender`      | string | false    | One of: `MALE`, `FEMALE`, `OTHER`, `PREFER_NOT_TO_SAY`   |
| `country`     | string | false    | Max 100 characters                                       |
| `city`        | string | false    | Max 100 characters                                       |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "id": "...",
    "email": "...",
    "role": "DONOR",
    "isCampaigner": false,
    "firstName": "Yusuf",
    "lastName": "Abdullahi",
    "phone": "+2348012345678",
    "avatarUrl": "https://example.com/avatar.jpg",
    "bio": "A passionate donor.",
    "dateOfBirth": "1995-06-15T00:00:00.000Z",
    "gender": "MALE",
    "country": "Nigeria",
    "city": "Lagos",
    "emailVerified": "2026-06-27T10:56:27.507Z",
    "mfaEnabled": false,
    "campaignerTier": "UNVERIFIED",
    "createdAt": "...",
    "updatedAt": "..."
  }
}
```

---

## POST `/auth/change-password`

Change password. Invalidates all active sessions.

- Auth: Bearer token (required)

**Request Body**

| Field             | Type   | Required |
| ----------------- | ------ | -------- |
| `currentPassword` | string | true     |
| `newPassword`     | string | true     |
