-- ADR-0016 §4: the audit log is read and exported by time. Expand only: one index; no row changes.
CREATE INDEX "audit_event_workspace_at_idx" ON "audit_event" USING btree ("workspace_id","at","id");