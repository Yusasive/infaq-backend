# RBAC & Permissions

This is the single source of truth for "who can do what." Route-level enforcement lives in
NestJS Guards; this doc explains how they fit together and lists what each role/tier unlocks.

---

## Roles

Three roles, stored on `User.role` and embedded in the access-token JWT (`JwtPayload.role`):

| Role          | Assigned                                                                                                   | Can do                                                                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DONOR`       | Default on registration                                                                                    | Own profile, own donations, public campaign browsing. Becomes a campaigner (see below) on first campaign submission.                                                                                                              |
| `ADMIN`       | Invited by a `SUPER_ADMIN` (`POST /admin/users/invite`), or promoted via `PATCH /admin/users/:userId/role` | Admin dashboard: campaign moderation, KYC review, tickets, contact inbox, withdrawal approval up to `ADMIN_WITHDRAWAL_THRESHOLD_KOBO`. Requires MFA.                                                                              |
| `SUPER_ADMIN` | Same invite/role-change endpoints, `SUPER_ADMIN`-only                                                      | Everything `ADMIN` has, plus: inviting admins, changing any user's role, deactivating/reactivating accounts, session invalidation, MFA resets, audit logs, high-value withdrawal approval, Paystack reconciliation. Requires MFA. |

There is no permission-matrix engine (no "can view but not resolve tickets" granularity) — the
team is small enough that the 3-role model is deliberately kept flat. If sub-roles become
necessary, revisit this doc first.

### Changing a role or deactivating an account (`SUPER_ADMIN` only)

- `PATCH /admin/users/:userId/role` — body `{ role: 'DONOR' | 'ADMIN' | 'SUPER_ADMIN' }`
- `POST /admin/users/:userId/deactivate`
- `POST /admin/users/:userId/reactivate`

All three call `AuthService.invalidateAllUserTokens(userId)`, which deletes the target's refresh
tokens and sets a Redis revocation fence that `JwtStrategy.validate()` checks on every request —
so the change takes effect immediately, not at the access token's natural expiry (up to 15 min).
None of the three let a `SUPER_ADMIN` act on their own account (self-lockout guard), or remove the
last active `SUPER_ADMIN`.

---

## The two axes beyond `role`

- **`isCampaigner`** (boolean) — set the first time a `DONOR` submits a campaign. Gated by
  `IsCampaignerGuard` on campaign/upload write endpoints. This is a first-class guard, same
  pattern as `RolesGuard`.
- **`campaignerTier`** (`UNVERIFIED` / `BASIC` / `VERIFIED`) — set via KYC review. Caps the goal
  amount a campaigner can set (`KYC_GOAL_CAP_KOBO`). This is a value-dependent business rule (the
  cap is compared against the request body's `goalAmountKobo`), not a binary route gate, so it
  lives in `CampaignsService.assertGoalWithinTierCap()` rather than a guard — called from both
  `create()` and `update()`.

Both axes are orthogonal to `role`: a `DONOR` can be a `VERIFIED` campaigner; an `ADMIN` is never
subject to either.

---

## Guard chain

Three guards are registered globally (`APP_GUARD` in `app.module.ts`), in this order, so every
route is protected by default — a new controller that forgets `@UseGuards(...)` no longer falls
open:

1. **`JwtAuthGuard`** — validates the Bearer JWT (Passport `jwt` strategy), unless the route or
   controller has `@Public()`.
2. **`RolesGuard`** — reads `@Roles(...UserRole[])` metadata; no-ops if a route has no `@Roles()`.
3. **`AdminIdentityGuard`** — for `ADMIN`/`SUPER_ADMIN` actors only (immediate no-op for `DONOR`,
   no DB hit), re-fetches the user row on every request and rejects if: the account was
   deactivated, MFA isn't enabled, or the DB role no longer matches the role embedded in the JWT
   (catches a demotion that happened after the token was issued, before it naturally expires).

Existing per-controller `@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)` declarations
are left in place — they're redundant now but harmless (belt-and-suspenders for auth-critical
code), and leaving them avoids a mass edit across 13+ controllers.

### Adding a new protected route

Routes are protected by default now. You only need to:

- Add `@Public()` if the route should have no auth at all (health checks, webhooks — webhooks
  additionally verify an HMAC signature instead of a JWT).
- Add `@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)` (or `SUPER_ADMIN` alone) to narrow beyond
  "any authenticated user."
- Add `IsCampaignerGuard` if the route requires an active campaigner.

## Route groups → required role

| Route group                            | Required role(s)                        | Notes                                                                                                                                                         |
| -------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/**`                            | `ADMIN`, `SUPER_ADMIN`                  | Class-level; several sub-routes (invite, role change, deactivate, sessions, MFA reset, reconciliation, donation deletion) are narrowed to `SUPER_ADMIN` only. |
| `/admin/audit-logs`                    | `SUPER_ADMIN`                           |                                                                                                                                                               |
| `/withdrawals` (admin actions)         | `ADMIN`, `SUPER_ADMIN`                  | Approvals above `ADMIN_WITHDRAWAL_THRESHOLD_KOBO` require `SUPER_ADMIN`.                                                                                      |
| `/kyc` (admin review)                  | `ADMIN`, `SUPER_ADMIN`                  |                                                                                                                                                               |
| `/tickets` (admin actions)             | `ADMIN`, `SUPER_ADMIN`                  |                                                                                                                                                               |
| `/contact` (admin inbox)               | `ADMIN`, `SUPER_ADMIN`                  |                                                                                                                                                               |
| `/campaign-verification`               | `ADMIN`, `SUPER_ADMIN`                  |                                                                                                                                                               |
| `/campaigns` (write)                   | any authenticated + `IsCampaignerGuard` | Ownership enforced in the service layer (`createdById`).                                                                                                      |
| `/campaigns` (read)                    | `@Public()`                             |                                                                                                                                                               |
| `/donations`                           | any authenticated / `@Public()` mix     | Ownership enforced via `donorId`.                                                                                                                             |
| `/uploads/signed-url`                  | any authenticated                       | Fine-grained check in `UploadsController.assertCanUpload()` — depends on upload `type` and campaign ownership, not just role.                                 |
| `/notifications`, `/audit-logs` (self) | any authenticated                       | Scoped to `user.sub`.                                                                                                                                         |
| `/payments/webhooks`                   | `@Public()` + HMAC signature            | Not JWT-based by design.                                                                                                                                      |
| `/health`, `/` (root)                  | `@Public()`                             |                                                                                                                                                               |
