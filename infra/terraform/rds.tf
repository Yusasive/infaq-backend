resource "aws_db_subnet_group" "main" {
  name       = "${local.prefix}-db-subnet-group"
  subnet_ids = aws_subnet.private[*].id

  tags = { Name = "${local.prefix}-db-subnet-group" }
}

resource "aws_db_instance" "postgres" {
  identifier            = "${local.prefix}-postgres"
  engine                = "postgres"
  engine_version        = "16"
  instance_class        = var.db_instance_class
  allocated_storage     = 20
  max_allocated_storage = var.db_max_allocated_storage
  storage_type          = "gp3"
  # NOTE: Do not set `storage_encrypted = true` in-place on an existing unencrypted RDS
  # instance — AWS forces destroy + recreate. To enable encryption on an existing DB,
  # take a manual snapshot, copy it with KMS encryption, and restore from that snapshot.
  multi_az = local.is_production

  db_name  = "infaq"
  username = "infaq"
  password = var.db_password

  vpc_security_group_ids = [aws_security_group.rds.id]
  db_subnet_group_name   = aws_db_subnet_group.main.name
  publicly_accessible    = false

  backup_retention_period      = local.is_production ? 14 : 7
  skip_final_snapshot          = false
  final_snapshot_identifier    = "${local.prefix}-final-snapshot"
  deletion_protection          = local.is_production
  auto_minor_version_upgrade   = true
  performance_insights_enabled = local.is_production

  tags = { Name = "${local.prefix}-postgres" }
}
