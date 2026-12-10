-- Failed attempts to submit a saved application, so staff can see who is stuck at the last step.
ALTER TABLE `RegistrationDraft` ADD COLUMN `submitFailedAt` DATETIME(3) NULL;
ALTER TABLE `RegistrationDraft` ADD COLUMN `submitFailureReason` VARCHAR(300) NULL;
ALTER TABLE `RegistrationDraft` ADD COLUMN `submitFailureCount` INTEGER NOT NULL DEFAULT 0;
