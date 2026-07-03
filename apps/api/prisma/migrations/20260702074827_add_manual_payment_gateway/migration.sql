-- Add MANUAL as a valid payment gateway for admin-created adjustment donations
ALTER TYPE "PaymentGateway" ADD VALUE 'MANUAL';
