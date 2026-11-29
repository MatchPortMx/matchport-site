CREATE VIEW confirmed_leads AS
  SELECT id, email, full_name, company_name, phone, role_hint,
         tractocamiones, gps, volumen, consent_aviso_version, confirmed_at
  FROM pre_registrations
  WHERE status = 'confirmed';
-- non-security_invoker view runs with owner privileges → app_ro reads confirmed rows WITHOUT base-table access
--> statement-breakpoint
-- LOGIN roles are created in the Neon console (passwords there, not in SQL/repo); this file:
-- 1) strips default PUBLIC privileges (🔐M4) so least privilege is actually guaranteed
REVOKE ALL ON pre_registrations, consent_evidence FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON confirmed_leads FROM PUBLIC;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, app_ro, landing_cron;--> statement-breakpoint
-- 2) grants the explicit least-privilege set
GRANT USAGE ON SCHEMA public TO landing_rw, landing_cron, app_ro;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON pre_registrations TO landing_rw;--> statement-breakpoint
GRANT INSERT ON consent_evidence TO landing_rw;--> statement-breakpoint
GRANT SELECT, DELETE ON pre_registrations TO landing_cron;--> statement-breakpoint
GRANT SELECT ON confirmed_leads TO app_ro;--> statement-breakpoint
-- app_ro gets NO privilege on pre_registrations / consent_evidence base tables
