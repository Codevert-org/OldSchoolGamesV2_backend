-- AlterTable
ALTER TABLE "GameMatch" ADD COLUMN     "player1Id" INTEGER,
ADD COLUMN     "player2Id" INTEGER;

-- AddForeignKey
ALTER TABLE "GameMatch" ADD CONSTRAINT "GameMatch_player1Id_fkey" FOREIGN KEY ("player1Id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameMatch" ADD CONSTRAINT "GameMatch_player2Id_fkey" FOREIGN KEY ("player2Id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Keep the existing wins and losses in the statistics.
-- Past draws were saved without their players: they cannot be attributed.
UPDATE "GameMatch" SET "player1Id" = "winnerId", "player2Id" = "loserId" WHERE "draw" = false;
