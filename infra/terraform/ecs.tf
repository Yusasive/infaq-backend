resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${local.prefix}-api"
  retention_in_days = 30
}

resource "aws_ecs_cluster" "main" {
  name = "${local.prefix}-cluster"

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${local.prefix}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.fargate_cpu
  memory                   = var.fargate_memory
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([{
    name  = "${local.prefix}-api"
    image = "${aws_ecr_repository.api.repository_url}:${var.app_image_tag}"

    portMappings = [{
      containerPort = 3001
      protocol      = "tcp"
    }]

    # Non-sensitive static configuration
    environment = [
      { name = "NODE_ENV", value = "production" },
      { name = "APP_ENV", value = var.environment },
      { name = "PORT", value = "3001" },
      { name = "ENABLE_SWAGGER", value = local.is_production ? "false" : "true" },
      { name = "CLOUDINARY_PRIVATE_FOLDER", value = "campaigns/documents/private" },
      { name = "EMAIL_DRIVER", value = "ses" },
      { name = "AWS_SES_REGION", value = var.aws_region },
      { name = "EMAIL_FROM", value = var.ses_from_email },
      { name = "SMTP_PORT", value = "587" },
      { name = "JWT_ACCESS_EXPIRY", value = "15m" },
      { name = "JWT_REFRESH_EXPIRY_DONOR", value = "7d" },
      { name = "JWT_REFRESH_EXPIRY_ADMIN", value = "8h" },
      { name = "ADMIN_WITHDRAWAL_THRESHOLD_KOBO", value = "50000000" },
      { name = "MAX_CAMPAIGN_RESUBMISSIONS", value = "3" },
      { name = "CAMPAIGN_REVIEW_SLA_HOURS", value = "48" },
      { name = "MIN_DONATION_KOBO", value = "50000" },
      { name = "MAX_DONATION_KOBO", value = "100000000" },
    ]

    # Secrets fetched from Secrets Manager at task startup — never stored in task definition JSON
    secrets = [
      # Infrastructure (Terraform-managed)
      { name = "DATABASE_URL", valueFrom = "${aws_secretsmanager_secret.infra.arn}:DATABASE_URL::" },
      { name = "REDIS_URL", valueFrom = "${aws_secretsmanager_secret.infra.arn}:REDIS_URL::" },
      # Application (user-managed — fill via AWS Console or CLI after first apply)
      { name = "JWT_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:JWT_SECRET::" },
      { name = "JWT_REFRESH_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:JWT_REFRESH_SECRET::" },
      { name = "JWT_MFA_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:JWT_MFA_SECRET::" },
      { name = "ENCRYPTION_KEY", valueFrom = "${aws_secretsmanager_secret.app.arn}:ENCRYPTION_KEY::" },
      { name = "PAYSTACK_SECRET_KEY", valueFrom = "${aws_secretsmanager_secret.app.arn}:PAYSTACK_SECRET_KEY::" },
      { name = "PAYSTACK_PUBLIC_KEY", valueFrom = "${aws_secretsmanager_secret.app.arn}:PAYSTACK_PUBLIC_KEY::" },
      { name = "PAYSTACK_WEBHOOK_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:PAYSTACK_WEBHOOK_SECRET::" },
      { name = "CLOUDINARY_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:CLOUDINARY_URL::" },
      { name = "SMTP_USER", valueFrom = "${aws_secretsmanager_secret.app.arn}:SMTP_USER::" },
      { name = "SMTP_PASS", valueFrom = "${aws_secretsmanager_secret.app.arn}:SMTP_PASS::" },
      { name = "SENTRY_DSN", valueFrom = "${aws_secretsmanager_secret.app.arn}:SENTRY_DSN::" },
      { name = "APP_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:APP_URL::" },
      { name = "API_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:API_URL::" },
      { name = "BLOG_PREVIEW_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:BLOG_PREVIEW_SECRET::" },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.api.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "ecs"
      }
    }

    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO- http://localhost:3001/api/v1/health || exit 1"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 60
    }
  }])

  depends_on = [aws_secretsmanager_secret_version.infra]
}

resource "aws_ecs_service" "api" {
  name            = "${local.prefix}-api-service"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.ecs.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "${local.prefix}-api"
    container_port   = 3001
  }

  depends_on = [aws_lb_listener.http]

  # GitHub Actions manages task_definition after each image push, and
  # Application Auto Scaling manages desired_count at runtime.
  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }
}

# ── ECS Auto Scaling (INF-103) ───────────────────────────────────────────────

resource "aws_appautoscaling_target" "api" {
  max_capacity       = local.is_production ? max(var.ecs_max_capacity, 2) : max(var.desired_count, 2)
  min_capacity       = local.is_production ? max(var.desired_count, 2) : var.desired_count
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}

resource "aws_appautoscaling_policy" "api_cpu" {
  name               = "${local.prefix}-api-cpu-scaling"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  service_namespace  = aws_appautoscaling_target.api.service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    target_value       = 70
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
  }
}

resource "aws_appautoscaling_policy" "api_memory" {
  name               = "${local.prefix}-api-memory-scaling"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  service_namespace  = aws_appautoscaling_target.api.service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageMemoryUtilization"
    }
    target_value       = 80
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
  }
}
