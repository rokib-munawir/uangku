ALTER TABLE `transactions` ADD `bukti_pembayaran` text;--> statement-breakpoint
ALTER TABLE `users` ADD `weekly_expense_limit` double DEFAULT 0;--> statement-breakpoint
ALTER TABLE `users` ADD `yearly_expense_limit` double DEFAULT 0;--> statement-breakpoint
ALTER TABLE `users` ADD `expense_limit_period` varchar(20) DEFAULT 'bulanan';--> statement-breakpoint
ALTER TABLE `users` ADD `telegram_chat_id` varchar(64);--> statement-breakpoint
ALTER TABLE `users` ADD `telegram_username` varchar(255);--> statement-breakpoint
ALTER TABLE `users` ADD `telegram_link_code` varchar(32);--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_telegram_chat_id_unique` UNIQUE(`telegram_chat_id`);