export const QUEUE_NAMES = {
  EMAIL: 'email-queue',
  WEBHOOK: 'webhook-queue',
  RECURRING: 'recurring-charge-queue',
  CAMPAIGN_COMPLETION: 'campaign-completion-queue',
  DLQ: 'dead-letter-queue',
} as const;
