import { describe, it, expect } from 'vitest';
import { generateSlug } from '../slug.util';

describe('generateSlug', () => {
  it('generates a 5-character slug', () => {
    expect(generateSlug()).toHaveLength(5);
  });

  it('never returns a reserved top-level route name', () => {
    const reserved = new Set([
      'about',
      'admin',
      'api',
      'blog',
      'campaigner',
      'campaigns',
      'contact',
      'cookies',
      'dashboard',
      'donate',
      'donations',
      'donor',
      'faqs',
      'login',
      'privacy',
      'register',
      'terms',
    ]);

    for (let i = 0; i < 5_000; i++) {
      expect(reserved.has(generateSlug())).toBe(false);
    }
  });
});
