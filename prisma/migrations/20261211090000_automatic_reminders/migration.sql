-- Automatic reminders every 24 hours: unfinished applications, Basic IT Skills Tests and participant registrations.
ALTER TABLE `RegistrationDraft` ADD COLUMN `reminderCount` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `BasicSkillsTestInvitation` ADD COLUMN `reminderSentAt` DATETIME(3) NULL;
ALTER TABLE `BasicSkillsTestInvitation` ADD COLUMN `reminderCount` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `ParticipantRegistrationInvitation` ADD COLUMN `invitationUrl` TEXT NULL;
ALTER TABLE `ParticipantRegistrationInvitation` ADD COLUMN `reminderSentAt` DATETIME(3) NULL;
ALTER TABLE `ParticipantRegistrationInvitation` ADD COLUMN `reminderCount` INTEGER NOT NULL DEFAULT 0;

-- A registration draft that was already reminded once has a count of at least one.
UPDATE `RegistrationDraft` SET `reminderCount` = 1 WHERE `reminderSentAt` IS NOT NULL;
