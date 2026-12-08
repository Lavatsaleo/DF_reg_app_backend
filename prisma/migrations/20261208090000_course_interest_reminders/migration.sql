-- The course and training centre each academy applicant chose, as its own column for reports.
ALTER TABLE `Applicant` ADD COLUMN `preferredCourse` VARCHAR(300) NULL;
CREATE INDEX `Applicant_preferredCourse_idx` ON `Applicant`(`preferredCourse`);

-- Fill it in for applications already submitted, from their saved answer.
UPDATE `Applicant` a
  JOIN (
    SELECT `applicantId`, MAX(`valueText`) AS `course`
    FROM `RegistrationResponse`
    WHERE `questionCode` = 'PREFERRED_COURSE' AND `valueText` IS NOT NULL AND `valueText` <> ''
    GROUP BY `applicantId`
  ) r ON r.`applicantId` = a.`id`
SET a.`preferredCourse` = LEFT(TRIM(r.`course`), 300)
WHERE a.`preferredCourse` IS NULL;

-- When the "finish your application" reminder was last emailed for an unfinished application.
ALTER TABLE `RegistrationDraft` ADD COLUMN `reminderSentAt` DATETIME(3) NULL;

-- People waiting for applications to open in their country.
CREATE TABLE `ApplicationInterest` (
  `id` VARCHAR(191) NOT NULL,
  `country` VARCHAR(191) NOT NULL,
  `pathway` VARCHAR(191) NULL,
  `fullName` VARCHAR(191) NULL,
  `email` VARCHAR(191) NULL,
  `phone` VARCHAR(191) NULL,
  `normalizedEmail` VARCHAR(191) NULL,
  `normalizedPhone` VARCHAR(191) NULL,
  `consentToContact` BOOLEAN NOT NULL DEFAULT true,
  `notifiedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  UNIQUE INDEX `ApplicationInterest_country_normalizedEmail_key`(`country`, `normalizedEmail`),
  UNIQUE INDEX `ApplicationInterest_country_normalizedPhone_key`(`country`, `normalizedPhone`),
  INDEX `ApplicationInterest_country_createdAt_idx`(`country`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
