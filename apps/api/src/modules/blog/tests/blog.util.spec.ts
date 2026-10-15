import { describe, it, expect } from 'vitest';
import {
  buildExcerpt,
  cloudinaryImagePrefix,
  containsLink,
  escapeXml,
  estimateReadingTime,
  findBlockedTerm,
  findDisallowedImageSources,
  isAllowedImageUrl,
  signPreviewToken,
  toBlogSlug,
  verifyPreviewToken,
} from '../blog.util';

describe('blog.util', () => {
  it('builds a lowercase, url-safe slug from a title', () => {
    expect(toBlogSlug('How your Zakat reached 300 families — Ramadan 2026!')).toBe(
      'how-your-zakat-reached-300-families-ramadan-2026',
    );
  });

  it('caps slug length without leaving a trailing hyphen', () => {
    const slug = toBlogSlug('word '.repeat(40));
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('estimates reading time from text, ignoring markup, with a 1-minute floor', () => {
    expect(estimateReadingTime('<p>short</p>')).toBe(1);
    expect(estimateReadingTime(`<p>${'word '.repeat(450)}</p>`)).toBe(3);
  });

  it('derives a plain-text excerpt cut at a word boundary', () => {
    const excerpt = buildExcerpt(`<h2>Title</h2><p>${'lorem ipsum '.repeat(40)}</p>`, 50);
    expect(excerpt).not.toMatch(/</);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(51);
  });

  it('returns short content unchanged as the excerpt', () => {
    expect(buildExcerpt('<p>Short and sweet.</p>')).toBe('Short and sweet.');
  });
});

describe('blog.util — policy helpers', () => {
  const prefix = cloudinaryImagePrefix('cloudinary://key:secret@infaqcloud');

  it('only allows images from our Cloudinary cloud', () => {
    expect(prefix).toBe('https://res.cloudinary.com/infaqcloud/');
    expect(
      isAllowedImageUrl('https://res.cloudinary.com/infaqcloud/image/upload/a.jpg', prefix),
    ).toBe(true);
    expect(
      isAllowedImageUrl('https://res.cloudinary.com/othercloud/image/upload/a.jpg', prefix),
    ).toBe(false);
    expect(isAllowedImageUrl('https://res.cloudinary.com/infaqcloud.evil.com/a.jpg', prefix)).toBe(
      false,
    );
    expect(isAllowedImageUrl('https://x.com/a.jpg', null)).toBe(false);
    expect(
      findDisallowedImageSources(
        '<img src="https://res.cloudinary.com/infaqcloud/a.jpg"><img alt="x" src="https://t.co/p.gif">',
        prefix,
      ),
    ).toEqual(['https://t.co/p.gif']);
  });

  it('detects links in comment text', () => {
    expect(containsLink('visit https://x.io now')).toBe(true);
    expect(containsLink('go to www.spam.biz')).toBe(true);
    expect(containsLink('check spam-site.com')).toBe(true);
    expect(containsLink('JazakAllahu khayran. May Allah reward you.')).toBe(false);
  });

  it('matches blocked terms as whole words, case-insensitively', () => {
    expect(findBlockedTerm('Best CASINO bonus', ['casino'])).toBe('casino');
    expect(findBlockedTerm('crypto giveaway here', ['crypto giveaway'])).toBe('crypto giveaway');
    expect(findBlockedTerm('occasional reader', ['casino'])).toBeNull();
  });

  it('round-trips preview tokens and rejects forgery, expiry and malformed input', () => {
    const exp = 2_000_000_000;
    const token = signPreviewToken('post_1', 3, exp, 's3cret');
    expect(verifyPreviewToken(token, 's3cret', exp - 1)).toEqual({ postId: 'post_1', version: 3 });
    expect(verifyPreviewToken(token, 'wrong', exp - 1)).toBeNull();
    expect(verifyPreviewToken(token, 's3cret', exp + 1)).toBeNull();
    expect(verifyPreviewToken(token.replace('.3.', '.4.'), 's3cret', exp - 1)).toBeNull();
    expect(verifyPreviewToken('garbage', 's3cret')).toBeNull();
  });

  it('escapes XML special characters', () => {
    expect(escapeXml(`Tom & "Jerry" <b>'s</b>`)).toBe(
      'Tom &amp; &quot;Jerry&quot; &lt;b&gt;&apos;s&lt;/b&gt;',
    );
  });
});
