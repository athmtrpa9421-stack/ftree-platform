\set ON_ERROR_STOP on

BEGIN;

-- Fixed test identities; all changes are rolled back.
INSERT INTO auth.users (id) VALUES
('00000000-0000-4000-8000-000000000001'),
('00000000-0000-4000-8000-000000000002');

-- User A seed data
INSERT INTO public.domains (id, user_id, slug, name)
VALUES ('00000000-0000-4000-8000-000000000101',
        '00000000-0000-4000-8000-000000000001',
        'a-domain', 'User A Domain');

INSERT INTO public.technologies (id, user_id, domain_id, name)
VALUES ('00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000101',
        'User A Technology');

INSERT INTO public.research_sources (id, user_id, source_type, title)
VALUES ('00000000-0000-4000-8000-000000000301',
        '00000000-0000-4000-8000-000000000001',
        'other', 'User A Source');

INSERT INTO public.technical_claims (id, user_id, technology_id, statement)
VALUES ('00000000-0000-4000-8000-000000000401',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000201',
        'User A Claim');

INSERT INTO public.evidence_records
(id, user_id, claim_id, source_id, evidence_kind)
VALUES ('00000000-0000-4000-8000-000000000701',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000401',
        '00000000-0000-4000-8000-000000000301',
        'supports');

INSERT INTO public.experiments (id, user_id, technology_id, title)
VALUES ('00000000-0000-4000-8000-000000000501',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000201',
        'User A Experiment');

INSERT INTO public.experiment_runs
(id, user_id, experiment_id, run_number)
VALUES ('00000000-0000-4000-8000-000000000601',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000501',
        1);

INSERT INTO public.architecture_decisions
(id, user_id, title, context, decision)
VALUES ('00000000-0000-4000-8000-000000000801',
        '00000000-0000-4000-8000-000000000001',
        'User A Decision', 'Test context', 'Test decision');

-- User B seed data
INSERT INTO public.domains (id, user_id, slug, name)
VALUES ('00000000-0000-4000-8000-000000000102',
        '00000000-0000-4000-8000-000000000002',
        'b-domain', 'User B Domain');

INSERT INTO public.technologies (id, user_id, domain_id, name)
VALUES ('00000000-0000-4000-8000-000000000202',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000102',
        'User B Technology');

INSERT INTO public.research_sources (id, user_id, source_type, title)
VALUES ('00000000-0000-4000-8000-000000000302',
        '00000000-0000-4000-8000-000000000002',
        'other', 'User B Source');

INSERT INTO public.technical_claims (id, user_id, technology_id, statement)
VALUES ('00000000-0000-4000-8000-000000000402',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000202',
        'User B Claim');

INSERT INTO public.evidence_records
(id, user_id, claim_id, source_id, evidence_kind)
VALUES ('00000000-0000-4000-8000-000000000702',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000402',
        '00000000-0000-4000-8000-000000000302',
        'supports');

INSERT INTO public.experiments (id, user_id, technology_id, title)
VALUES ('00000000-0000-4000-8000-000000000502',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000202',
        'User B Experiment');

INSERT INTO public.experiment_runs
(id, user_id, experiment_id, run_number)
VALUES ('00000000-0000-4000-8000-000000000602',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000502',
        1);

INSERT INTO public.architecture_decisions
(id, user_id, title, context, decision)
VALUES ('00000000-0000-4000-8000-000000000802',
        '00000000-0000-4000-8000-000000000002',
        'User B Decision', 'Test context', 'Test decision');

-- Test as the restricted authenticated role, not the DB owner.
SET LOCAL ROLE authenticated;
SELECT set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-000000000001',
    true
);

DO $$
DECLARE
    n integer;
BEGIN
    -- User A must see exactly one row in each table.
    SELECT count(*) INTO n FROM domains;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A domains visibility: %', n; END IF;

    SELECT count(*) INTO n FROM technologies;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A technologies visibility: %', n; END IF;

    SELECT count(*) INTO n FROM research_sources;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A research_sources visibility: %', n; END IF;

    SELECT count(*) INTO n FROM technical_claims;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A technical_claims visibility: %', n; END IF;

    SELECT count(*) INTO n FROM evidence_records;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A evidence_records visibility: %', n; END IF;

    SELECT count(*) INTO n FROM experiments;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A experiments visibility: %', n; END IF;

    SELECT count(*) INTO n FROM experiment_runs;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A experiment_runs visibility: %', n; END IF;

    SELECT count(*) INTO n FROM architecture_decisions;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: A architecture_decisions visibility: %', n; END IF;

    RAISE NOTICE 'PASS: User A sees only own rows in all 8 tables';

    -- User A cannot insert a row owned by User B.
    BEGIN
        INSERT INTO domains (user_id, slug, name)
        VALUES ('00000000-0000-4000-8000-000000000002',
                'forbidden-domain', 'Forbidden');
        RAISE EXCEPTION 'FAIL: cross-user INSERT was accepted';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: cross-user INSERT blocked';
    END;

    -- User A cannot transfer ownership of own row to User B.
    BEGIN
        UPDATE domains
        SET user_id = '00000000-0000-4000-8000-000000000002'
        WHERE id = '00000000-0000-4000-8000-000000000101';
        RAISE EXCEPTION 'FAIL: ownership transfer was accepted';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: ownership transfer blocked';
    END;

    -- User B's row is invisible, so UPDATE and DELETE affect zero rows.
    UPDATE domains SET name = 'Tampered'
    WHERE id = '00000000-0000-4000-8000-000000000102';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION 'FAIL: User A updated User B row'; END IF;
    RAISE NOTICE 'PASS: User A cannot update User B row';

    DELETE FROM domains
    WHERE id = '00000000-0000-4000-8000-000000000102';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION 'FAIL: User A deleted User B row'; END IF;
    RAISE NOTICE 'PASS: User A cannot delete User B row';

    -- A-owned child cannot reference B-owned parent.
    BEGIN
        INSERT INTO technologies (user_id, domain_id, name)
        VALUES (
            '00000000-0000-4000-8000-000000000001',
            '00000000-0000-4000-8000-000000000102',
            'Cross User Parent Test'
        );
        RAISE EXCEPTION 'FAIL: cross-user parent reference accepted';
    EXCEPTION WHEN foreign_key_violation THEN
        RAISE NOTICE 'PASS: cross-user composite FK blocked';
    END;
END
$$;

-- Switch identity to User B and verify isolation in reverse.
SELECT set_config(
    'request.jwt.claim.sub',
    '00000000-0000-4000-8000-000000000002',
    true
);

DO $$
DECLARE
    n integer;
BEGIN
    SELECT count(*) INTO n FROM domains;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B domains visibility: %', n; END IF;

    SELECT count(*) INTO n FROM technologies;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B technologies visibility: %', n; END IF;

    SELECT count(*) INTO n FROM research_sources;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B research_sources visibility: %', n; END IF;

    SELECT count(*) INTO n FROM technical_claims;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B technical_claims visibility: %', n; END IF;

    SELECT count(*) INTO n FROM evidence_records;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B evidence_records visibility: %', n; END IF;

    SELECT count(*) INTO n FROM experiments;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B experiments visibility: %', n; END IF;

    SELECT count(*) INTO n FROM experiment_runs;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B experiment_runs visibility: %', n; END IF;

    SELECT count(*) INTO n FROM architecture_decisions;
    IF n <> 1 THEN RAISE EXCEPTION 'FAIL: B architecture_decisions visibility: %', n; END IF;

    RAISE NOTICE 'PASS: User B sees only own rows in all 8 tables';
END
$$;

RESET ROLE;

ROLLBACK;

\echo 'RLS ISOLATION TESTS COMPLETED; ALL TEST DATA ROLLED BACK.'
