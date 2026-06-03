# ── SES domain identity ───────────────────────────────────────────────────────
# Verifies infaq.ng as a sending domain and generates DKIM keys.
# After `terraform apply`, add the CNAME records it outputs to your DNS.
#
# SES is a per-account, per-region resource — the domain identity is shared
# between staging and production. We create it only once (in the production
# apply) to avoid a duplicate-resource conflict.
#
# Staging ECS tasks still use the same SES endpoint; they just don't manage
# the identity resource itself.

resource "aws_sesv2_email_identity" "domain" {
  count         = local.is_production ? 1 : 0
  email_identity = "infaq.ng"

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }

  tags = { Name = "infaq.ng-ses-identity" }
}

# ── DKIM DNS records output ───────────────────────────────────────────────────
# Add these three CNAMEs to your infaq.ng DNS zone (Route 53, Cloudflare, etc.)
# to complete domain verification and enable DKIM signing.

output "ses_dkim_cname_records" {
  description = "Add these 3 CNAMEs to infaq.ng DNS to verify SES domain and enable DKIM"
  value = local.is_production ? {
    for token in aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens :
    "${token}._domainkey.infaq.ng" => "${token}.dkim.amazonses.com"
  } : {}
}
