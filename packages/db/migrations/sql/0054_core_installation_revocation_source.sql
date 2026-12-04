-- Preserve the authority that revoked an installation so owners cannot
-- silently re-register a device revoked by an administrator.
ALTER TABLE core_installations
  ADD COLUMN IF NOT EXISTS revocation_source text NOT NULL DEFAULT 'none'
  CHECK (revocation_source IN ('none','owner','admin','unknown'));
UPDATE core_installations
SET revocation_source='unknown'
WHERE status='revoked' AND revocation_source='none';
