-- Each committee member ranks their own assigned applicants on the Review and ranking table.
ALTER TABLE `CommitteeAssignment`
  ADD COLUMN `reviewerRank` INTEGER NULL,
  ADD COLUMN `rankedAt` DATETIME(3) NULL;
