-- AlterTable
ALTER TABLE "predictions" ADD COLUMN     "actualBucket" TEXT,
ADD COLUMN     "actualRuns" INTEGER,
ADD COLUMN     "matchId" TEXT NOT NULL DEFAULT 'demo',
ALTER COLUMN "predictionType" SET DEFAULT 'OVER_RUNS_BUCKET';

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "username" DROP NOT NULL,
ALTER COLUMN "role" SET DEFAULT 'fan';

-- CreateIndex
CREATE INDEX "predictions_matchId_userId_status_idx" ON "predictions"("matchId", "userId", "status");

-- AddForeignKey
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
