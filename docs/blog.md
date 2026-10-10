# Blog

Base path: `/api/v1`

Blog for impact stories, announcements and Islamic giving guides. Admins publish; blog editors
and campaigners can write posts that go through admin review; anyone can read; signed-in users
can comment, react and save posts; anyone can subscribe to new-post emails.

The frontend should serve posts at `/blog/:slug` — `blog` is reserved so no campaign short-slug
can ever claim it.

---

## Enums

### `BlogPostStatus`

| Value            | Description                                                                 |
| ---------------- | --------------------------------------------------------------------------- |
| `DRAFT`          | Being written — visible only to its author and admins                       |
| `PENDING_REVIEW` | Submitted by an editor/campaigner, waiting for an admin                     |
| `PUBLISHED`      | Live once `publishedAt <= now`. A future `publishedAt` means **scheduled**. |
| `ARCHIVED`       | Taken off the public blog but kept for reference                            |

### `BlogCommentStatus`

`PENDING` (awaiting moderation) · `APPROVED` (public) · `REJECTED` (hidden; still visible to its author)

### `BlogReactionType`

`LIKE` · `JAZAKALLAH_KHAYR` · `INSIGHTFUL`

### `BlogSubscriberStatus`

`PENDING` (awaiting email confirmation) · `ACTIVE` · `UNSUBSCRIBED`

---

## Behaviour worth knowing

- **Scheduling** needs no background job: public queries only return `PUBLISHED` posts whose
  `publishedAt` has passed.
- **Caching.** Public reads (lists, posts, related, categories, tags, series, feed, sitemap) are
  cached in Redis for 5 minutes and invalidated on every admin write, so edits show
  immediately. A **scheduled** post appears within 5 minutes of its publish time.
  Reactions/engagement are never cached.
- **Old slugs keep working.** Renaming a published post's slug records the old one. Requesting
  it returns the post with `redirectFrom` set — the frontend should **301 redirect** to
  `/blog/{slug}` whenever `redirectFrom` is non-null. Old slugs can't be reused by other posts.
- **View counts** count one view per visitor (IP + user agent, hashed) per post per UTC day and
  ignore known bots, so `sort=popular` reflects real readers.
- **Images** in posts (cover and inline `<img>`) and series covers must be hosted on infaq.ng's
  Cloudinary account — upload via `POST /uploads/signed-url` with `type: "blog"`. Anything else
  is rejected with `400` and a `rejectedImages` list.
- **Donation attribution.** A post's `campaign` CTA includes a `referralSource`
  (`blog-<postId>`). Append it to the campaign page link as `?ref={referralSource}` and send it as
  `referralSource` in `POST /donations/initiate`. Attribution survives slug renames.

---

## Public Endpoints (no auth)

### GET `/blog/posts`

Paginated list of published posts (card data only — no `content`).

| Query      | Type                  | Default  | Description                                         |
| ---------- | --------------------- | -------- | --------------------------------------------------- |
| `category` | string                |          | Category **slug**                                   |
| `tag`      | string                |          | Tag **slug**                                        |
| `search`   | string                |          | Full-text search — see below                        |
| `featured` | boolean               |          | `true` for the hero/featured rail                   |
| `sort`     | `latest` \| `popular` | `latest` | Ignored when `search` is set (results by relevance) |
| `page`     | number                | 1        |                                                     |
| `limit`    | number (max 50)       | 12       |                                                     |

**Search** uses Postgres full-text search over title (highest weight), excerpt and body, with
English stemming ("delivering" matches "delivered"). It accepts web-style syntax: `"exact phrase"`,
`-exclude`, `or`. Partial words in titles also match (useful for search-as-you-type).

Items: `id, slug, title, excerpt, coverImageUrl, coverImageAlt, isFeatured, readingTimeMinutes,
viewCount, publishedAt, seriesOrder, author{id, firstName, lastName, avatarUrl},
category{id, slug, name} | null, series{id, slug, title} | null, tags[{id, slug, name}]`.

### GET `/blog/posts/:slug`

Full post (accepts current or old slugs). Extra fields beyond the list shape: `content`
(sanitized HTML), `metaTitle`, `metaDescription`, `allowComments`, `author.bio`, `commentCount`,
`redirectFrom`, `previous` / `next` (`{ slug, title }` or `null`), `series` (with its published
`posts[{ slug, title, seriesOrder }]` in reading order, for "Part 2 of 5" navigation), and
`campaign` (`{ id, slug, title, tagline, coverImages, referralSource }` — **only while the linked
campaign is LIVE**, else `null`).

SEO: use `metaTitle ?? title`, `metaDescription ?? excerpt`, `coverImageUrl` for `og:image`.

### GET `/blog/posts/:slug/related`

Up to 3 posts sharing the category or a tag, topped up with the latest posts.

### GET `/blog/categories` · `/blog/categories/:slug` · `/blog/tags`

Categories / tags with `postCount` (published posts only). Tags with no published posts are omitted.

### GET `/blog/series` · GET `/blog/series/:slug`

Series with at least one published post; a single series with its published `posts` in order.

### GET `/blog/feed.xml`

RSS 2.0 feed of the 20 latest posts (`application/rss+xml`). Advertise it in the page head:
`<link rel="alternate" type="application/rss+xml" href="{API_URL}/api/v1/blog/feed.xml">`.

### GET `/blog/sitemap`

Data for the frontend's `sitemap.xml`:
`{ posts[{slug, updatedAt, publishedAt}], categories[{slug, updatedAt}], tags[{slug}], series[{slug, updatedAt}] }`.

### GET `/blog/preview/:token`

A draft opened through a preview link (any status). Returns `404` for invalid, expired or revoked
links. The frontend preview page should send `<meta name="robots" content="noindex">`.

### GET `/blog/posts/:slug/comments`

Approved top-level comments (newest first, paginated) each with approved `replies` (oldest first).

### GET `/blog/posts/:slug/engagement`

`{ postId, reactions: { LIKE, JAZAKALLAH_KHAYR, INSIGHTFUL }, viewer }`. With a Bearer token,
`viewer` is `{ reactions: [...mine], bookmarked }`; anonymously it's `null`.

### Newsletter (double opt-in)

| Method | Path                           | Body        | Notes                                                                       |
| ------ | ------------------------------ | ----------- | --------------------------------------------------------------------------- |
| POST   | `/blog/newsletter/subscribe`   | `{ email }` | 3 per 5 min. Same response whether or not the address is already subscribed |
| POST   | `/blog/newsletter/confirm`     | `{ token }` | Returns `{ confirmed }`                                                     |
| POST   | `/blog/newsletter/unsubscribe` | `{ token }` | Always `{ unsubscribed: true }`                                             |

Emails link to the frontend pages `/blog/newsletter/confirm?token=…` and
`/blog/newsletter/unsubscribe?token=…`, which should POST the token to the endpoints above.

Subscribers are emailed each post once it goes live (scheduled posts within 10 minutes of their
publish time), unless the post's `sendNewsletter` is `false`. Posts older than 7 days are never sent.

---

## Reader Endpoints (Bearer token)

### POST `/blog/posts/:slug/comments`

Rate limit: 5 per minute.

| Field      | Type   | Required | Constraints                                                     |
| ---------- | ------ | -------- | --------------------------------------------------------------- |
| `body`     | string | yes      | 2–1000 chars, plain text (markup is stripped)                   |
| `parentId` | string | no       | An approved **top-level** comment on this post                  |
| `website`  | string | no       | **Honeypot** — render as a visually hidden field; never fill it |

Returns the comment with its `status`. Moderation rules:

- Admins' comments, and comments from **trusted commenters** (3+ approved comments, none
  rejected), are approved immediately. Everyone else's are `PENDING`.
- Accounts younger than 7 days can't post links (`400`).
- Comments containing links or blocklisted terms are held and **flagged** for moderators.
- The commenter is notified (in-app) when their comment is approved and when someone replies.
- Admins get at most one "comments awaiting moderation" email per hour.

`400` if comments are closed on the post (`allowComments: false`).

### Other reader endpoints

| Method     | Path                                | Description                                              |
| ---------- | ----------------------------------- | -------------------------------------------------------- |
| GET        | `/blog/comments/me`                 | My comments (any status) with `post{id, slug, title}`    |
| DELETE     | `/blog/comments/:id`                | Delete my comment (and its replies)                      |
| PUT/DELETE | `/blog/posts/:slug/reactions/:type` | Add / remove a reaction (idempotent). Returns engagement |
| PUT/DELETE | `/blog/posts/:slug/bookmark`        | Save / unsave a post (idempotent)                        |
| GET        | `/blog/bookmarks`                   | My saved posts (card shape + `bookmarkedAt`), paginated  |

---

## Contributor Endpoints — editors & campaigners (Bearer token)

Who can write: users an admin has made **blog editors** (any topic), and **campaigners** (stories
about their own campaigns only — `campaignId` is required and must be theirs). Editor access is a
separate flag, not a role: it gives no admin-dashboard access. Contributors can never feature
posts, control newsletter sends, or publish.

Base path `/blog/contributor/posts`:

| Method | Path                | Description                                                             |
| ------ | ------------------- | ----------------------------------------------------------------------- |
| GET    | `/`                 | My posts; filter `status`. Includes `reviewNote` feedback               |
| GET    | `/:id`              | One of my posts                                                         |
| POST   | `/`                 | Create a draft (same body as admin create)                              |
| PATCH  | `/:id`              | Edit — only while `DRAFT`                                               |
| POST   | `/:id/submit`       | `DRAFT → PENDING_REVIEW`; admins are notified                           |
| POST   | `/:id/withdraw`     | `PENDING_REVIEW → DRAFT` to keep editing                                |
| POST   | `/:id/preview-link` | `{ expiresInHours? }` (1–168, default 48) → `{ token, url, expiresAt }` |
| DELETE | `/:id`              | Delete my unpublished post                                              |

Flow: write → submit → admin either **publishes** it or **requests changes** (back to `DRAFT`
with a `reviewNote`); the author is notified in-app either way.

---

## Admin Endpoints (`ADMIN` / `SUPER_ADMIN`)

All under `/admin/blog`. Every write is recorded in the audit log under category `BLOG`.

### Posts

| Method | Path                                       | Description                                                                                                |
| ------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| GET    | `/posts`                                   | All posts; filter `status`, `categoryId`, `search`                                                         |
| GET    | `/posts/:id`                               | Any post by id                                                                                             |
| POST   | `/posts`                                   | Create (starts as `DRAFT`)                                                                                 |
| PATCH  | `/posts/:id`                               | Partial update; `null` clears optional fields                                                              |
| PATCH  | `/posts/:id/publish`                       | `{ publishedAt?, sendNewsletter? }` — now, scheduled, or reschedule. Also approves a `PENDING_REVIEW` post |
| PATCH  | `/posts/:id/request-changes`               | `{ note }` — `PENDING_REVIEW → DRAFT`, author notified                                                     |
| PATCH  | `/posts/:id/unpublish`                     | Back to `DRAFT`                                                                                            |
| PATCH  | `/posts/:id/archive`                       | Archive (also un-features)                                                                                 |
| DELETE | `/posts/:id`                               | Delete (soft; slug and old slugs freed)                                                                    |
| POST   | `/posts/:id/preview-link`                  | `{ expiresInHours? }` → shareable preview `{ token, url, expiresAt }`                                      |
| DELETE | `/posts/:id/preview-links`                 | Revoke every preview link for the post                                                                     |
| GET    | `/posts/:id/revisions`                     | Revision history, newest first (last 50 kept)                                                              |
| GET    | `/posts/:id/revisions/:revisionId`         | Full title/excerpt/content of a revision — diff on the client                                              |
| POST   | `/posts/:id/revisions/:revisionId/restore` | Roll back (recorded as a new revision)                                                                     |
| GET    | `/posts/:id/stats?days=30`                 | Daily unique views (zero-filled), reactions, bookmarks, comments, donations via its CTA                    |

A revision is saved whenever title, excerpt or content changes (by admins or contributors); each
records who made it.

**Create / update body**

| Field             | Type      | Notes                                                                            |
| ----------------- | --------- | -------------------------------------------------------------------------------- |
| `title`           | string    | **Required on create.** 5–150 chars                                              |
| `content`         | string    | **Required on create.** Editor HTML, sanitized. Images must be on our Cloudinary |
| `slug`            | string    | lowercase-hyphenated, ≤80; derived from title if omitted. Taken → `409`          |
| `excerpt`         | string    | ≤300; derived from content if omitted                                            |
| `coverImageUrl`   | https URL | Must be on our Cloudinary (upload with `type: "blog"`)                           |
| `coverImageAlt`   | string    | ≤200                                                                             |
| `categoryId`      | string    | Must exist                                                                       |
| `tags`            | string[]  | ≤10 tag names; missing tags are created. On update, replaces the set             |
| `seriesId`        | string    | Must exist                                                                       |
| `seriesOrder`     | int ≥ 1   | Position in the series                                                           |
| `campaignId`      | string    | Campaign to promote as a donate CTA                                              |
| `isFeatured`      | boolean   | default `false` (ignored for contributors)                                       |
| `allowComments`   | boolean   | default `true`                                                                   |
| `sendNewsletter`  | boolean   | default `true` — email subscribers when it goes live (ignored for contributors)  |
| `metaTitle`       | string    | ≤70                                                                              |
| `metaDescription` | string    | ≤160                                                                             |

### Categories, tags, series

| Method       | Path              | Description                                                       |
| ------------ | ----------------- | ----------------------------------------------------------------- |
| GET/POST     | `/categories`     | List (with counts) / create `{ name, description? }`              |
| PATCH/DELETE | `/categories/:id` | Rename re-slugs; delete leaves posts uncategorised                |
| GET/POST     | `/tags`           | List / create `{ name }`                                          |
| PATCH/DELETE | `/tags/:id`       | Rename re-slugs; delete removes it from posts                     |
| GET/POST     | `/series`         | List / create `{ title, description?, coverImageUrl? }`           |
| PATCH/DELETE | `/series/:id`     | Rename re-slugs; delete keeps posts, removes them from the series |

Duplicate names → `409`.

### Comment moderation

| Method | Path                     | Description                                                                                                                     |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/comments`              | Queue; filter `status`, `postId`, `flagged=true`. Flagged comments first; each has `flaggedReason` and the author's `createdAt` |
| PATCH  | `/comments/:id/moderate` | `{ status: "APPROVED" \| "REJECTED" }`                                                                                          |
| DELETE | `/comments/:id`          | Delete a comment and its replies                                                                                                |

### Editors, newsletter, stats

| Method | Path                      | Description                                                                                                                                    |
| ------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/editors`                | Users with blog editor access                                                                                                                  |
| PATCH  | `/editors/:userId`        | `{ isBlogEditor: true \| false }` — grant / revoke                                                                                             |
| GET    | `/newsletter/subscribers` | Subscribers; filter `status`                                                                                                                   |
| GET    | `/newsletter/stats`       | Counts by status                                                                                                                               |
| GET    | `/stats?days=30`          | Overview: posts by status, unique views, top 10 posts, pending/flagged comments, subscribers, donations attributed to posts (total + per post) |

Money amounts in stats (`amountKobo`) are strings, like everywhere else in the API.

---

## Configuration

| Variable                           | Default                   | Purpose                                         |
| ---------------------------------- | ------------------------- | ----------------------------------------------- |
| `BLOG_PREVIEW_SECRET`              | derived from `JWT_SECRET` | Signs preview links; rotate to revoke all links |
| `BLOG_COMMENT_BLOCKLIST`           | —                         | Extra comma-separated terms that flag comments  |
| `BLOG_NEW_ACCOUNT_LINK_DAYS`       | `7`                       | Minimum account age to post links               |
| `BLOG_TRUSTED_COMMENTER_THRESHOLD` | `3`                       | Approved comments needed to skip moderation     |
