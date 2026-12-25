-- AlterTable
ALTER TABLE `users` ADD COLUMN `onboarding_step` VARCHAR(40) NULL;

-- CreateTable
CREATE TABLE `user_profiles` (
    `user_id` VARCHAR(36) NOT NULL,
    `nickname` VARCHAR(64) NULL,
    `avatar_file_id` VARCHAR(36) NULL,
    `grade` VARCHAR(32) NULL,
    `bio` TEXT NULL,
    `wake_time` VARCHAR(5) NULL,
    `sleep_time` VARCHAR(5) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `user_profiles_avatar_file_id_idx`(`avatar_file_id`),
    PRIMARY KEY (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `interest_categories` (
    `id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(64) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `interests` (
    `id` VARCHAR(64) NOT NULL,
    `category_id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(80) NOT NULL,

    UNIQUE INDEX `interests_category_id_name_key`(`category_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_interests` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `interest_id` VARCHAR(64) NULL,
    `custom_name` VARCHAR(80) NULL,
    `normalized_name` VARCHAR(80) NOT NULL,

    INDEX `user_interests_interest_id_idx`(`interest_id`),
    UNIQUE INDEX `user_interests_user_id_normalized_name_key`(`user_id`, `normalized_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `goals` (
    `id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(160) NOT NULL,

    UNIQUE INDEX `goals_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_goals` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `goal_id` VARCHAR(64) NULL,
    `custom_text` VARCHAR(160) NULL,
    `normalized_name` VARCHAR(160) NOT NULL,

    INDEX `user_goals_goal_id_idx`(`goal_id`),
    UNIQUE INDEX `user_goals_user_id_normalized_name_key`(`user_id`, `normalized_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_settings` (
    `user_id` VARCHAR(36) NOT NULL,
    `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
    `preview` VARCHAR(16) NOT NULL DEFAULT 'summary',
    `push_enabled` BOOLEAN NOT NULL DEFAULT false,
    `feedback_use` BOOLEAN NOT NULL DEFAULT false,
    `care_enabled` BOOLEAN NOT NULL DEFAULT false,
    `care_types` JSON NOT NULL,
    `care_configured` BOOLEAN NOT NULL DEFAULT false,
    `daily_limit` INTEGER NOT NULL DEFAULT 3,
    `min_gap_min` INTEGER NOT NULL DEFAULT 120,
    `quiet_start` VARCHAR(5) NULL DEFAULT '23:00',
    `quiet_end` VARCHAR(5) NULL DEFAULT '07:00',
    `paused_until` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `files` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `storage` VARCHAR(16) NOT NULL,
    `object_key` VARCHAR(255) NOT NULL,
    `mime` VARCHAR(100) NOT NULL,
    `size_bytes` BIGINT NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'temporary',
    `purpose` VARCHAR(24) NOT NULL,
    `keep_original` BOOLEAN NOT NULL DEFAULT false,
    `expires_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `files_user_id_status_idx`(`user_id`, `status`),
    UNIQUE INDEX `files_storage_object_key_key`(`storage`, `object_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `idempotency_records` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NOT NULL,
    `operation` VARCHAR(96) NOT NULL,
    `idem_key` VARCHAR(36) NOT NULL,
    `request_digest` VARCHAR(64) NOT NULL,
    `result` JSON NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `idempotency_records_expires_at_idx`(`expires_at`),
    UNIQUE INDEX `idempotency_records_user_id_operation_idem_key_key`(`user_id`, `operation`, `idem_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `user_profiles` ADD CONSTRAINT `user_profiles_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_profiles` ADD CONSTRAINT `user_profiles_avatar_file_id_fkey` FOREIGN KEY (`avatar_file_id`) REFERENCES `files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `interests` ADD CONSTRAINT `interests_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `interest_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_interests` ADD CONSTRAINT `user_interests_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_interests` ADD CONSTRAINT `user_interests_interest_id_fkey` FOREIGN KEY (`interest_id`) REFERENCES `interests`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_goals` ADD CONSTRAINT `user_goals_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_goals` ADD CONSTRAINT `user_goals_goal_id_fkey` FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_settings` ADD CONSTRAINT `user_settings_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `files` ADD CONSTRAINT `files_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `idempotency_records` ADD CONSTRAINT `idempotency_records_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Names are canonicalized by the service; binary collation preserves the same equality semantics.
ALTER TABLE user_interests MODIFY normalized_name VARCHAR(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE user_goals MODIFY normalized_name VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE user_interests ADD CONSTRAINT user_interest_choice CHECK ((interest_id IS NOT NULL AND custom_name IS NULL) OR (interest_id IS NULL AND custom_name IS NOT NULL));
ALTER TABLE user_goals ADD CONSTRAINT user_goal_choice CHECK ((goal_id IS NOT NULL AND custom_text IS NULL) OR (goal_id IS NULL AND custom_text IS NOT NULL));

-- Versioned reference catalog only. No users or personal data.
INSERT INTO interest_categories (id,name) VALUES
('sports','运动健身'),('arts','音乐艺术'),('learning','阅读学习'),('technology','科技探索'),('nature','户外自然'),('leisure','生活休闲'),('social','社交实践');
INSERT INTO interests (id,category_id,name) VALUES
('running','sports','跑步'),('basketball','sports','篮球'),('cycling','sports','骑行'),
('music','arts','音乐'),('drawing','arts','绘画'),('photography','arts','摄影'),
('reading','learning','阅读'),('writing','learning','写作'),('languages','learning','外语'),
('programming','technology','编程'),('robotics','technology','机器人'),('digital','technology','数码'),
('hiking','nature','徒步'),('camping','nature','露营'),('travel','nature','旅行'),
('cooking','leisure','美食'),('movies','leisure','电影'),('games','leisure','游戏'),
('volunteering','social','志愿服务'),('clubs','social','社团活动');
INSERT INTO goals (id,name) VALUES
('regular_sleep','规律作息'),('daily_activity','增加日常活动'),('explore_interests','探索兴趣'),
('reading_habit','培养阅读习惯'),('relaxation','学会放松'),('campus_life','丰富校园生活');
