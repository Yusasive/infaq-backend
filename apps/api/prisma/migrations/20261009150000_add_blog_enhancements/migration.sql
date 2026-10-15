-- CreateEnum
CREATE TYPE "BlogReactionType" AS ENUM ('LIKE', 'JAZAKALLAH_KHAYR', 'INSIGHTFUL');

-- CreateEnum
CREATE TYPE "BlogSubscriberStatus" AS ENUM ('PENDING', 'ACTIVE', 'UNSUBSCRIBED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'BLOG_COMMENT_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_COMMENT_REPLY';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_POST_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_POST_REVIEWED';

-- AlterEnum
ALTER TYPE "BlogPostStatus" ADD VALUE 'PENDING_REVIEW';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "isBlogEditor" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Donation" ADD COLUMN     "referralSource" TEXT;

-- AlterTable
ALTER TABLE "BlogPost" ADD COLUMN     "newsletterSentAt" TIMESTAMP(3),
ADD COLUMN     "previewTokenVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "previousSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "sendNewsletter" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "seriesId" TEXT,
ADD COLUMN     "seriesOrder" INTEGER,
ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- Full-text search vector, maintained by Postgres (hand-written: Prisma cannot express
-- generated columns — the schema declares it as Unsupported("tsvector") so it is never
-- written by the client). HTML tags in "content" are dropped by the default parser's
-- tag token type, which the english configuration does not index.
ALTER TABLE "BlogPost" ADD COLUMN "searchVector" tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
    setweight(to_tsvector('english', coalesce("excerpt", '')), 'B') ||
    setweight(to_tsvector('english', coalesce("content", '')), 'C')
) STORED;

-- AlterTable
ALTER TABLE "BlogComment" ADD COLUMN     "flaggedReason" TEXT;

-- CreateTable
CREATE TABLE "BlogSeries" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "coverImageUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BlogSeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlogPostRevision" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "editedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlogPostRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlogPostReaction" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "BlogReactionType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlogPostReaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlogBookmark" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlogBookmark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlogPostDailyStat" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "BlogPostDailyStat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlogSubscriber" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" "BlogSubscriberStatus" NOT NULL DEFAULT 'PENDING',
    "token" TEXT NOT NULL,
    "userId" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BlogSubscriber_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlogSeries_slug_key" ON "BlogSeries"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "BlogSeries_title_key" ON "BlogSeries"("title");

-- CreateIndex
CREATE UNIQUE INDEX "BlogPostRevision_postId_version_key" ON "BlogPostRevision"("postId", "version");

-- CreateIndex
CREATE INDEX "BlogPostReaction_userId_idx" ON "BlogPostReaction"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BlogPostReaction_postId_userId_type_key" ON "BlogPostReaction"("postId", "userId", "type");

-- CreateIndex
CREATE INDEX "BlogBookmark_postId_idx" ON "BlogBookmark"("postId");

-- CreateIndex
CREATE UNIQUE INDEX "BlogBookmark_userId_postId_key" ON "BlogBookmark"("userId", "postId");

-- CreateIndex
CREATE INDEX "BlogPostDailyStat_date_idx" ON "BlogPostDailyStat"("date");

-- CreateIndex
CREATE UNIQUE INDEX "BlogPostDailyStat_postId_date_key" ON "BlogPostDailyStat"("postId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "BlogSubscriber_email_key" ON "BlogSubscriber"("email");

-- CreateIndex
CREATE UNIQUE INDEX "BlogSubscriber_token_key" ON "BlogSubscriber"("token");

-- CreateIndex
CREATE UNIQUE INDEX "BlogSubscriber_userId_key" ON "BlogSubscriber"("userId");

-- CreateIndex
CREATE INDEX "BlogSubscriber_status_idx" ON "BlogSubscriber"("status");

-- CreateIndex
CREATE INDEX "Donation_referralSource_idx" ON "Donation"("referralSource");

-- CreateIndex
CREATE INDEX "BlogPost_seriesId_seriesOrder_idx" ON "BlogPost"("seriesId", "seriesOrder");

-- CreateIndex
CREATE INDEX "BlogPost_previousSlugs_idx" ON "BlogPost" USING GIN ("previousSlugs");

-- CreateIndex
CREATE INDEX "BlogPost_searchVector_idx" ON "BlogPost" USING GIN ("searchVector");

-- AddForeignKey
ALTER TABLE "BlogPost" ADD CONSTRAINT "BlogPost_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPost" ADD CONSTRAINT "BlogPost_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "BlogSeries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPostRevision" ADD CONSTRAINT "BlogPostRevision_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BlogPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPostRevision" ADD CONSTRAINT "BlogPostRevision_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPostReaction" ADD CONSTRAINT "BlogPostReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BlogPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPostReaction" ADD CONSTRAINT "BlogPostReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogBookmark" ADD CONSTRAINT "BlogBookmark_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BlogPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogBookmark" ADD CONSTRAINT "BlogBookmark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogPostDailyStat" ADD CONSTRAINT "BlogPostDailyStat_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BlogPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlogSubscriber" ADD CONSTRAINT "BlogSubscriber_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

