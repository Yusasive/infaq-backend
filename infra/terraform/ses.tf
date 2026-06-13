# ── SES domain identity ───────────────────────────────────────────────────────
# Verifies infaq.ng as a sending domain and generates DKIM keys.
# After `terraform apply`, add the CNAME records it outputs to your DNS.
#
# SES is a per-account, per-region resource shared between staging and
# production. Production owns (creates) the resource; staging reads it via a
# data source so both environments can output the DKIM tokens without conflict.

resource "aws_sesv2_email_identity" "domain" {
  count          = local.is_production ? 1 : 0
  email_identity = "infaq.ng"

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }

  tags = { Name = "infaq.ng-ses-identity" }
}

data "aws_sesv2_email_identity" "domain" {
  count          = local.is_production ? 0 : 1
  email_identity = "infaq.ng"
}

# ── DKIM DNS records output ───────────────────────────────────────────────────
# Add these three CNAMEs to your infaq.ng DNS zone (Route 53, Cloudflare, etc.)
# to complete domain verification and enable DKIM signing.

locals {
  ses_dkim_tokens = local.is_production ? (
    aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens
  ) : (
    data.aws_sesv2_email_identity.domain[0].dkim_signing_attributes[0].tokens
  )
}

output "ses_dkim_cname_records" {
  description = "Add these 3 CNAMEs to infaq.ng DNS to verify SES domain and enable DKIM"
  value = {
    for token in local.ses_dkim_tokens :
    "${token}._domainkey.infaq.ng" => "${token}.dkim.amazonses.com"
  }
}
