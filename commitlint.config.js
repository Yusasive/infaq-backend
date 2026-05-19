module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      1,
      'always',
      [
        'auth',
        'campaigns',
        'campaign-verification',
        'donations',
        'payments',
        'withdrawals',
        'admin',
        'notifications',
        'queue',
        'uploads',
        'common',
        'prisma',
        'config',
        'deps',
        'ci',
      ],
    ],
  },
};
