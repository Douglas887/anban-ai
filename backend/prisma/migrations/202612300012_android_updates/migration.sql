-- CreateTable
CREATE TABLE `app_release` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `platform` VARCHAR(16) NOT NULL,
    `channel` VARCHAR(16) NOT NULL,
    `version_code` INTEGER NOT NULL,
    `version_name` VARCHAR(128) NOT NULL,
    `notes` JSON NOT NULL,
    `size_bytes` BIGINT NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `signer_sha256` CHAR(64) NOT NULL,
    `artifact_path` VARCHAR(160) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `published_at` DATETIME(3) NULL,

    UNIQUE INDEX `app_release_platform_channel_version_code_key`(`platform`, `channel`, `version_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `app_update_policy` (
    `platform` VARCHAR(16) NOT NULL,
    `channel` VARCHAR(16) NOT NULL,
    `active_code` INTEGER NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `min_supported_code` INTEGER NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `app_update_policy_platform_channel_active_code_idx`(`platform`, `channel`, `active_code`),
    PRIMARY KEY (`platform`, `channel`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `app_release_audit` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `platform` VARCHAR(16) NOT NULL,
    `channel` VARCHAR(16) NOT NULL,
    `actor` VARCHAR(128) NOT NULL,
    `action` VARCHAR(16) NOT NULL,
    `reason` VARCHAR(512) NOT NULL,
    `before_state` JSON NOT NULL,
    `after_state` JSON NOT NULL,
    `revision` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `app_release_audit_platform_channel_revision_idx`(`platform`, `channel`, `revision`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `app_update_policy` ADD CONSTRAINT `app_update_policy_platform_channel_active_code_fkey` FOREIGN KEY (`platform`, `channel`, `active_code`) REFERENCES `app_release`(`platform`, `channel`, `version_code`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `app_update_policy` (`platform`, `channel`) VALUES ('android','direct');
