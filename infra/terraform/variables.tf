variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "app_name" {
  description = "Application name used to namespace all resources"
  type        = string
  default     = "infaq"
}

variable "environment" {
  description = "Deployment environment (staging | production)"
  type        = string
  default     = "production"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production"
  }
}

variable "db_password" {
  description = "Master password for the RDS PostgreSQL instance"
  type        = string
  sensitive   = true
}

variable "fargate_cpu" {
  description = "CPU units for the Fargate task (256 | 512 | 1024 | 2048 | 4096)"
  type        = number
  default     = 512
}

variable "fargate_memory" {
  description = "Memory (MiB) for the Fargate task — must be compatible with fargate_cpu"
  type        = number
  default     = 1024
}

variable "desired_count" {
  description = "Number of ECS task replicas to run"
  type        = number
  default     = 1
}

variable "app_image_tag" {
  description = "Docker image tag to use in the initial task definition (GitHub Actions overrides this on each deploy)"
  type        = string
  default     = "latest"
}

variable "db_instance_class" {
  description = "RDS instance class (db.t3.micro = ~$13/month)"
  type        = string
  default     = "db.t3.micro"
}

variable "redis_node_type" {
  description = "ElastiCache node type (cache.t3.micro = ~$12/month)"
  type        = string
  default     = "cache.t3.micro"
}

variable "ses_from_email" {
  description = "Verified sender address for SES (must match a verified identity in your account)"
  type        = string
  default     = "noreply@infaq.ng"
}

variable "vpc_cidr" {
  description = "VPC CIDR block — use different ranges per environment to avoid overlap (staging: 10.1.0.0/16, production: 10.0.0.0/16)"
  type        = string
  default     = "10.0.0.0/16"
}

variable "acm_certificate_arn" {
  description = "ARN of the ACM certificate to attach to the HTTPS ALB listener"
  type        = string
  default     = ""
}

variable "ecs_max_capacity" {
  description = "Maximum number of ECS Fargate tasks for auto-scaling"
  type        = number
  default     = 6
}

variable "db_max_allocated_storage" {
  description = "Maximum storage (GiB) for RDS storage autoscaling"
  type        = number
  default     = 100
}

variable "alert_email" {
  description = "Optional email address subscribed to the CloudWatch operational alerts SNS topic"
  type        = string
  default     = ""
}
