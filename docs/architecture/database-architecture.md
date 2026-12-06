# FTREE Database Architecture v1.0

Status: Design Draft — Not deployed

## Database
PostgreSQL, with Supabase Auth as the proposed identity provider.

## Core Tables
- domains
- technologies
- research_sources
- technical_claims
- evidence_records
- experiments
- experiment_runs
- architecture_decisions

## Data Integrity
- UUID primary keys
- Foreign keys
- Composite owner-aware foreign keys
- Controlled status values
- JSONB validation for metadata objects
- Timestamps for provenance

## Security Model
- Every user-owned record has user_id.
- Foreign keys prevent linking records across owners.
- RLS is enabled on all application tables.
- Authenticated users can access only their own records.
- Anonymous role receives no table privileges.
- UPDATE policies enforce both USING and WITH CHECK.
- No service-role key is used by the client.

## Important Limitations
- This is a first design draft.
- No hosted database has been modified.
- No RLS tests have passed yet.
- No multi-user sharing model is implemented.
- Storage policies and audit-event tables remain future work.

## Required Validation Before Deployment
1. Review the schema and relationships.
2. Test anonymous access denial.
3. Test owner access.
4. Test cross-user read/write denial.
5. Test foreign-key ownership isolation.
6. Run Supabase database advisors.
7. Confirm Data API exposure and grants.
8. Review backups and recovery plan.
