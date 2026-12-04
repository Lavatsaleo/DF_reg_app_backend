-- Basic IT skills test: an applicant may ask for one new link themselves, valid for 24 hours.
ALTER TABLE `BasicSkillsTestInvitation` ADD COLUMN `requestedByApplicant` BOOLEAN NOT NULL DEFAULT false;
