# Uploads

Base path: `/api/v1/uploads`

---

## POST `/uploads/signed-url`

Generate a Cloudinary signed upload URL. The client uses this URL to upload files directly to Cloudinary without exposing API secrets.

- Auth: Bearer token (required)

**Request Body**

| Field        | Type                                                                   | Required | Description                                               |
| ------------ | ---------------------------------------------------------------------- | -------- | --------------------------------------------------------- |
| `type`       | `cover` \| `update` \| `document` \| `kyc` \| `org-document` \| `blog` | true     | Type of upload                                            |
| `campaignId` | string                                                                 | false    | Required for `update` and `document` types (unless admin) |

**Permissions**

| Type       | Who can upload                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `cover`    | Any authenticated user                                                                                         |
| `update`   | Campaigner (must own campaign) or Admin                                                                        |
| `document` | Campaigner (must own campaign) or Admin                                                                        |
| `blog`     | Admins, blog editors and campaigners — uploads to `blog/images`. Blog posts reject images hosted anywhere else |

**Response** `200`

```json
{
  "success": true,
  "data": {
    "url": "https://api.cloudinary.com/v1_1/.../upload",
    "signature": "...",
    "timestamp": 1716000000,
    "apiKey": "...",
    "folder": "campaigns/covers"
  }
}
```

**Upload Flow**

1. Call `POST /uploads/signed-url` with the desired `type` and `campaignId`.
2. Use the returned `url`, `signature`, `timestamp`, and `apiKey` to POST the file directly to Cloudinary from the frontend.
3. Cloudinary returns a `secure_url` and `public_id`.
4. Pass the `secure_url` and `public_id` to the relevant campaign endpoint:
   - Cover image → `PATCH /campaigns/:id` with `coverImages`
   - Document → `POST /campaigns/:id/documents`

**Folder Mapping**

| Type       | Cloudinary Folder             |
| ---------- | ----------------------------- |
| `cover`    | `campaigns/covers`            |
| `update`   | `campaigns/updates`           |
| `document` | `campaigns/documents/private` |
