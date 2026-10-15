import { describe, it, expect, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { BlogReactionType, Prisma } from '@prisma/client';

import { BlogEngagementService } from '../blog-engagement.service';
import { makeCommonMocks } from './helpers';

describe('BlogEngagementService', () => {
  let service: BlogEngagementService;
  let mocks: ReturnType<typeof makeCommonMocks>;

  beforeEach(() => {
    mocks = makeCommonMocks();
    mocks.prisma.blogPost.findFirst.mockResolvedValue({ id: 'p1' } as any);
    mocks.prisma.blogPostReaction.groupBy.mockResolvedValue([
      { type: BlogReactionType.LIKE, _count: { _all: 4 } },
    ] as any);
    mocks.prisma.blogPostReaction.findMany.mockResolvedValue([
      { type: BlogReactionType.LIKE },
    ] as any);
    mocks.prisma.blogBookmark.findUnique.mockResolvedValue(null);
    service = new BlogEngagementService(mocks.prisma as any);
  });

  it('returns zero-filled counts for anonymous readers, with no viewer state', async () => {
    const result = await service.getEngagement('hello');
    expect(result).toEqual({
      postId: 'p1',
      reactions: { LIKE: 4, JAZAKALLAH_KHAYR: 0, INSIGHTFUL: 0 },
      viewer: null,
    });
  });

  it('treats a duplicate reaction as a no-op', async () => {
    mocks.prisma.blogPostReaction.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5' }),
    );

    const result = await service.react('hello', 'u1', BlogReactionType.LIKE);

    expect(result.viewer).toEqual({ reactions: ['LIKE'], bookmarked: false });
  });

  it('only engages with publicly readable posts', async () => {
    mocks.prisma.blogPost.findFirst.mockResolvedValue(null);
    await expect(service.bookmark('draft', 'u1')).rejects.toThrow(NotFoundException);
  });
});
