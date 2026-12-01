-- CreateTable
CREATE TABLE `github_oauth_tokens` (
    `github_oauth_token_id` BIGINT NOT NULL AUTO_INCREMENT,
    `created_at` DATETIME(6) NOT NULL,
    `updated_at` DATETIME(6) NOT NULL,
    `encrypted_access_token` VARCHAR(4096) NOT NULL,
    `user_id` BIGINT NOT NULL,

    UNIQUE INDEX `uk_github_oauth_tokens_user`(`user_id`),
    PRIMARY KEY (`github_oauth_token_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- AddForeignKey
ALTER TABLE `github_oauth_tokens` ADD CONSTRAINT `FK_github_oauth_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

