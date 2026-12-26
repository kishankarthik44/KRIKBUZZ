-- AlterTable
ALTER TABLE "ai_commentaries" ADD COLUMN     "cacheHit" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "errorReason" TEXT,
ADD COLUMN     "isFallback" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "provider" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "innings_summaries" ADD COLUMN     "aiModel" TEXT,
ADD COLUMN     "aiProvider" TEXT,
ADD COLUMN     "aiStatus" TEXT NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "highlights" JSONB,
ADD COLUMN     "isFallback" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "matchId" TEXT NOT NULL DEFAULT 'demo',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "ai_commentaries_matchId_status_idx" ON "ai_commentaries"("matchId", "status");

-- CreateIndex
CREATE INDEX "innings_summaries_matchId_createdAt_idx" ON "innings_summaries"("matchId", "createdAt");

-- AddForeignKey
ALTER TABLE "innings_summaries" ADD CONSTRAINT "innings_summaries_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
