-- Enforce append-only immutability on AuditLog at the database layer.
CREATE TRIGGER IF NOT EXISTS prevent_audit_log_update
BEFORE UPDATE ON "AuditLog"
BEGIN
  SELECT RAISE(ABORT, 'AuditLog is immutable and cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS prevent_audit_log_delete
BEFORE DELETE ON "AuditLog"
BEGIN
  SELECT RAISE(ABORT, 'AuditLog is immutable and cannot be deleted');
END;
