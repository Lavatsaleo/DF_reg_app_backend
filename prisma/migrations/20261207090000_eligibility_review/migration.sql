-- Staff review of applicants found not eligible: continue the application or terminate it.
ALTER TABLE `Applicant`
  ADD COLUMN `eligibilityReviewDecision` VARCHAR(191) NULL,
  ADD COLUMN `eligibilityReviewNote` TEXT NULL,
  ADD COLUMN `eligibilityReviewedAt` DATETIME(3) NULL,
  ADD COLUMN `eligibilityReviewedById` VARCHAR(191) NULL,
  ADD COLUMN `eligibilityReviewedByName` VARCHAR(191) NULL;

CREATE INDEX `Applicant_eligibilityReviewDecision_idx` ON `Applicant`(`eligibilityReviewDecision`);
