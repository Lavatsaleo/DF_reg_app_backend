-- Issue log for country offices: issues about the live system, with status, priority and history.
CREATE TABLE `IssueReport` (
    `id` VARCHAR(191) NOT NULL,
    `issueNumber` INTEGER NOT NULL AUTO_INCREMENT,
    `country` VARCHAR(191) NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `description` TEXT NOT NULL,
    `category` VARCHAR(191) NOT NULL DEFAULT 'OTHER',
    `priority` VARCHAR(191) NOT NULL DEFAULT 'MEDIUM',
    `status` VARCHAR(191) NOT NULL DEFAULT 'NOT_STARTED',
    `applicationReference` VARCHAR(60) NULL,
    `reportedById` VARCHAR(191) NULL,
    `reportedByName` VARCHAR(191) NOT NULL,
    `resolvedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `IssueReport_issueNumber_key`(`issueNumber`),
    INDEX `IssueReport_country_idx`(`country`),
    INDEX `IssueReport_status_idx`(`status`),
    INDEX `IssueReport_priority_idx`(`priority`),
    INDEX `IssueReport_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `IssueUpdate` (
    `id` VARCHAR(191) NOT NULL,
    `issueId` VARCHAR(191) NOT NULL,
    `authorId` VARCHAR(191) NULL,
    `authorName` VARCHAR(191) NOT NULL,
    `note` TEXT NULL,
    `changes` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `IssueUpdate_issueId_createdAt_idx`(`issueId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `IssueUpdate` ADD CONSTRAINT `IssueUpdate_issueId_fkey` FOREIGN KEY (`issueId`) REFERENCES `IssueReport`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
