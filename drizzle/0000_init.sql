CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid()--> statement-breakpoint
CREATE TABLE "consent_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email_sha256" "bytea" NOT NULL,
	"consent_aviso_version" text NOT NULL,
	"consent_terms_version" text NOT NULL,
	"consent_marketing" boolean NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"consent_ip" "inet" NOT NULL,
	"consent_user_agent" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pre_registrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" "citext" NOT NULL,
	"full_name" text NOT NULL,
	"company_name" text,
	"phone" text NOT NULL,
	"role_hint" text NOT NULL,
	"tractocamiones" integer,
	"gps" boolean,
	"volumen" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"confirmation_token_hash" "bytea",
	"confirmation_sent_at" timestamp with time zone,
	"confirmation_expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"consent_aviso_version" text NOT NULL,
	"consent_terms_version" text NOT NULL,
	"consent_marketing" boolean DEFAULT false NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"consent_ip" "inet" NOT NULL,
	"consent_user_agent" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pre_registrations_email_unique" UNIQUE("email"),
	CONSTRAINT "pre_registrations_role_hint_check" CHECK ("pre_registrations"."role_hint" IN ('transportista_empresa','transportista_independiente','forwarder','agencia_aduanal')),
	CONSTRAINT "pre_registrations_tractocamiones_check" CHECK ("pre_registrations"."tractocamiones" IS NULL OR ("pre_registrations"."tractocamiones" >= 0 AND "pre_registrations"."tractocamiones" <= 100000)),
	CONSTRAINT "pre_registrations_volumen_check" CHECK ("pre_registrations"."volumen" IS NULL OR "pre_registrations"."volumen" IN ('1-20','21-80','81-200','200+')),
	CONSTRAINT "pre_registrations_status_check" CHECK ("pre_registrations"."status" IN ('pending','confirmed','suppressed'))
);
--> statement-breakpoint
CREATE INDEX "ix_prereg_status_sent" ON "pre_registrations" USING btree ("status","confirmation_sent_at");--> statement-breakpoint
CREATE INDEX "ix_prereg_status_confirmed" ON "pre_registrations" USING btree ("status","confirmed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_prereg_token" ON "pre_registrations" USING btree ("confirmation_token_hash") WHERE "pre_registrations"."confirmation_token_hash" IS NOT NULL;