terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Partial backend config — supply the rest at init time:
  #   terraform init -backend-config=backend-staging.hcl
  #   terraform init -backend-config=backend-production.hcl
  #
  # Pre-create the S3 bucket and DynamoDB table once:
  #   aws s3api create-bucket --bucket infaq-terraform-state --region us-east-1
  #   aws dynamodb create-table \
  #     --table-name infaq-terraform-locks \
  #     --attribute-definitions AttributeName=LockID,AttributeType=S \
  #     --key-schema AttributeName=LockID,KeyType=HASH \
  #     --billing-mode PAY_PER_REQUEST
  backend "s3" {
    bucket         = "infaq-terraform-state"
    region         = "us-east-1"
    dynamodb_table = "infaq-terraform-locks"
    encrypt        = true
    # key is supplied by -backend-config (see backend-staging.hcl / backend-production.hcl)
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.app_name
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

locals {
  # Used as a prefix for every resource name so staging and production
  # can coexist in the same AWS account without name collisions.
  prefix        = "${var.app_name}-${var.environment}"
  is_production = var.environment == "production"
}
