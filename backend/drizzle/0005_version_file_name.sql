ALTER TABLE "document_versions" ADD COLUMN "file_name" text;--> statement-breakpoint
-- Existing versions: the best known name is the document title (the original upload name).
UPDATE "document_versions" v SET "file_name" = d."title" FROM "documents" d WHERE d."id" = v."document_id" AND v."file_name" IS NULL;
