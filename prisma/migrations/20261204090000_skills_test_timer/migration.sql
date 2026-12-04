-- Basic IT skills test: 45-minute timer kept on the server, pause between categories, saved answers.
ALTER TABLE `BasicSkillsTestAttempt`
  ADD COLUMN `startedAt` DATETIME(3) NULL,
  ADD COLUMN `timerRunningSince` DATETIME(3) NULL,
  ADD COLUMN `usedSeconds` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `timeLimitSeconds` INTEGER NULL,
  ADD COLUMN `pauseCount` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `timedOut` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `draftAnswers` JSON NULL;
