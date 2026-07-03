import { describe, it, expect } from 'vitest';
import { sanitizePlainText, sanitizeHtml } from '../sanitize.util';

describe('sanitizePlainText', () => {
  it('strips all markup, keeping only the text content', () => {
    expect(sanitizePlainText('<b>hello</b> world')).toBe('hello world');
  });

  it('removes <script> tags and their content entirely', () => {
    expect(sanitizePlainText('<script>alert(1)</script>hi')).toBe('hi');
  });

  it('strips an <img> XSS payload down to nothing', () => {
    expect(sanitizePlainText('<img src=x onerror=alert(1)>')).toBe('');
  });

  it('leaves ordinary plain text untouched', () => {
    expect(sanitizePlainText('Refund request for donation #123')).toBe(
      'Refund request for donation #123',
    );
  });

  it('strips anchor tags (allowed by sanitizeHtml, but not for plain-text fields)', () => {
    expect(sanitizePlainText('<a href="javascript:alert(1)">click</a>')).toBe('click');
  });
});

describe('sanitizeHtml (unchanged rich-content behaviour)', () => {
  it('still allows the rich-content tag subset for campaign story/update fields', () => {
    expect(sanitizeHtml('<p>Hello <strong>world</strong></p>')).toBe(
      '<p>Hello <strong>world</strong></p>',
    );
  });
});
