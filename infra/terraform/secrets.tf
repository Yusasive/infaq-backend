# ── Infrastructure secrets (Terraform-managed) ───────────────────────────────
# DATABASE_URL and REDIS_URL are computed from RDS/ElastiCache endpoints.
# They are stored in Secrets Manager so the plaintext password never appears
# in the ECS task definition JSON.

resource "aws_secretsmanager_secret" "infra" {
  name                    = "${var.app_name}/${var.environment}/infra"
  description             = "Database and cache connection strings — managed by Terraform"
  recovery_window_in_days = local.is_production ? 7 : 0
}

resource "aws_secretsmanager_secret_version" "infra" {
  secret_id = aws_secretsmanager_secret.infra.id

  # aws_db_instance.endpoint returns "hostname:port"
  secret_string = jsonencode({
    DATABASE_URL = "postgresql://infaq:${var.db_password}@${aws_db_instance.postgres.endpoint}/infaq"
    REDIS_URL    = "redis://${aws_elasticache_replication_group.redis.primary_endpoint_address}:6379"
  })
}

# ── Application secrets (user-managed) ───────────────────────────────────────
# Terraform creates the secret container. Fill the actual values via the
# AWS Console or CLI after `terraform apply`.
#
# Email is sent via Zoho SMTP — SMTP_USER and SMTP_PASS must be set below.
# SMTP_USER = your Zoho sender address (must match EMAIL_FROM in ecs.tf)
# SMTP_PASS = Zoho app-specific password (Zoho Mail → Settings → Security → App Passwords)
#
# Staging:
#   aws secretsmanager put-secret-value \
#     --secret-id infaq/staging/app \
#     --secret-string '{
#       "JWT_SECRET":              "...",
#       "JWT_REFRESH_SECRET":      "...",
#       "JWT_MFA_SECRET":          "...",
#       "ENCRYPTION_KEY":          "...",
#       "PAYSTACK_SECRET_KEY":     "sk_test_...",
#       "PAYSTACK_PUBLIC_KEY":     "pk_test_...",
#       "PAYSTACK_WEBHOOK_SECRET": "...",
#       "CLOUDINARY_URL":          "cloudinary://...",
#       "SMTP_USER":               "support@infaq.ng",
#       "SMTP_PASS":               "your_zoho_app_password",
#       "SENTRY_DSN":              "https://...@sentry.io/...",
#       "APP_URL":                 "https://staging.infaq.ng",
#       "API_URL":                 "https://api.staging.infaq.ng",
#       "BLOG_PREVIEW_SECRET":     "..."   (openssl rand -hex 32)
#     }'
#
# NOTE: put-secret-value REPLACES the whole JSON. To add one key to an existing secret, merge:
#   aws secretsmanager get-secret-value --secret-id infaq/production/app \
#     --query SecretString --output text \
#   | jq --arg v "$(openssl rand -hex 32)" '. + {BLOG_PREVIEW_SECRET: $v}' > /tmp/app.json \
#   && aws secretsmanager put-secret-value --secret-id infaq/production/app \
#        --secret-string file:///tmp/app.json && rm /tmp/app.json
#
# Production:
#   aws secretsmanager put-secret-value \
#     --secret-id infaq/production/app \
#     --secret-string '{
#       "JWT_SECRET":              "...",
#       "JWT_REFRESH_SECRET":      "...",
#       "JWT_MFA_SECRET":          "...",
#       "ENCRYPTION_KEY":          "...",
#       "PAYSTACK_SECRET_KEY":     "sk_live_...",
#       "PAYSTACK_PUBLIC_KEY":     "pk_live_...",
#       "PAYSTACK_WEBHOOK_SECRET": "...",
#       "CLOUDINARY_URL":          "cloudinary://...",
#       "SMTP_USER":               "support@infaq.ng",
#       "SMTP_PASS":               "your_zoho_app_password",
#       "SENTRY_DSN":              "https://...@sentry.io/...",
#       "APP_URL":                 "https://infaq.ng",
#       "API_URL":                 "https://api.infaq.ng",
#       "BLOG_PREVIEW_SECRET":     "..."   (openssl rand -hex 32)
#     }'

resource "aws_secretsmanager_secret" "app" {
  name                    = "${var.app_name}/${var.environment}/app"
  description             = "Application secrets — fill manually after first terraform apply"
  recovery_window_in_days = local.is_production ? 7 : 0
}
