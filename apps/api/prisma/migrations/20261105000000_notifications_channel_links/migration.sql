CREATE TABLE "channel_links" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "channel" "Channel" NOT NULL,
  "external_id" VARCHAR(255) NOT NULL,
  "linked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "channel_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "channel_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "channel_links_channel_external_id_key" ON "channel_links"("channel", "external_id");
CREATE INDEX "channel_links_user_id_channel_idx" ON "channel_links"("user_id", "channel");

CREATE TABLE "notifications" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "channel" "Channel" NOT NULL,
  "template" VARCHAR(80) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "sent_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "notifications_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "notifications_status_created_at_idx" ON "notifications"("status", "created_at");
CREATE INDEX "notifications_user_id_case_id_created_at_idx" ON "notifications"("user_id", "case_id", "created_at");
