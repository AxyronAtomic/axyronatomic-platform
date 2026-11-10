# Incident response runbook — AXYRON ATOMIC

**Status:** operational template; not yet exercised.  
**Owner/on-call/provider contacts:** must be completed by the operator before production. Do not store personal phone numbers, credentials or secret values in this repository.

## 1. Activation and severity

Activate this runbook for suspected account takeover, leaked credentials, unauthorized admin/worker activity, payment or credit-ledger inconsistency, cross-tenant data access, malware/dependency compromise, data loss, or service-wide availability incident.

- **SEV-1 / Critical:** active privileged compromise, broad data exposure, confirmed payment/ledger corruption, destructive data loss, or ongoing remote code execution.
- **SEV-2 / High:** confirmed account/admin compromise, targeted cross-tenant exposure, leaked production secret, or material service degradation.
- **SEV-3 / Medium:** contained abuse, isolated suspicious activity, recoverable partial outage.
- **SEV-4 / Low:** security weakness without evidence of exploitation.

Record detection time in UTC, reporter, affected services, incident commander and secure case reference. Do not put tokens, passwords, payment secrets, raw session IDs or sensitive user content in the incident record.

## 2. First 15 minutes

1. Assign an incident commander and a separate technical investigator where staffing permits.
2. Preserve evidence: relevant timestamps, request/correlation IDs, deployment/commit IDs, sanitized logs, provider event IDs and audit-event references.
3. Determine affected trust boundaries, accounts, tenants, jobs, payment references and data stores.
4. Stop ongoing harm using the narrowest reversible control: disable the affected integration, revoke the affected credential/session/worker, pause new jobs or disable the affected admin action.
5. Do not delete logs, rewrite history, rotate unrelated credentials or make unreviewed production database edits.
6. Escalate to the service owner and relevant provider using the organization's verified contact path.

## 3. Containment playbooks

### Credential or session compromise
- Revoke affected sessions and worker credentials.
- Rotate only the affected secret through the approved secret manager.
- Review authentication, admin, worker and CI audit events from the earliest suspected exposure.
- Require password reset/MFA recovery only through verified account procedures.
- Never copy secret values into GitHub issues, chat, logs or this runbook.

### Payment/webhook or credit-ledger anomaly
- Disable the affected webhook integration or payment mutation path if integrity is uncertain.
- Preserve provider event IDs and sanitized signature-verification outcomes.
- Do not manually credit balances or trust browser redirects.
- Reconcile provider events against durable idempotency records and ledger entries in an isolated review.
- Require two-person approval for any corrective ledger operation.

### Data exposure
- Restrict affected API routes/storage permissions.
- Preserve access logs and identify the smallest affected account/time window.
- Assess legal and contractual notification obligations with qualified counsel; do not invent notification deadlines.
- Avoid reproducing exposed personal data in tickets or incident reports.

### Supply-chain/CI compromise
- Pause releases and revoke compromised CI credentials.
- Identify affected workflow runs, action revisions, dependency versions and artifacts.
- Rebuild from a reviewed commit on a trusted runner after remediation.
- Verify artifact digests before any release.

## 4. Recovery and return to service

1. Identify a known-good code/configuration and verified data recovery point.
2. Restore only into an isolated environment first.
3. Verify checksums, schema/migration compatibility, account/ledger invariants and application health.
4. Obtain service-owner approval before production recovery.
5. Re-enable components gradually; monitor authentication failures, authorization denials, webhook replay, queue depth, error rate, latency and spend.
6. Record recovery time, data-loss window, remaining risk and follow-up actions.

## 5. Communications and post-incident

- Use verified internal/provider/legal communication channels.
- Share only minimum necessary information.
- Maintain a timeline of decisions and approvals.
- Complete a blameless post-incident review with root cause, impact, detection gap, containment, recovery, control changes and owners/dates.
- Track remediation to closure; do not close an incident solely because service is online.

## 6. Operator completion checklist

Before production, populate and verify in the organization's controlled operations system:
- Incident commander and backup/on-call coverage.
- Provider support contacts and account ownership.
- Secret manager, credential revocation and break-glass access procedure.
- Logging/monitoring locations and retention.
- Backup location, restore permissions and escalation authority.
- Legal/privacy escalation contact and jurisdiction-specific notification process.
- RTO/RPO targets approved by the owner.
- Tabletop exercise date, participants, findings and remediation.

This template is not evidence that an incident response capability has been operationally tested.
