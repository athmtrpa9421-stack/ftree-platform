-- FTREE Initial Database Schema Design
-- STATUS: DESIGN DRAFT - NOT YET EXECUTED
-- Target: Supabase PostgreSQL
-- Security: Authenticated owner-only access through RLS

begin;

create table public.domains (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    slug text not null,
    name text not null,
    description text,
    created_at timestamptz not null default now(),
    unique (user_id, slug),
    unique (id, user_id)
);

create table public.technologies (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    domain_id uuid,
    name text not null,
    description text,
    lifecycle_status text not null default 'research'
        check (lifecycle_status in
        ('research', 'design', 'implementation', 'validated', 'deprecated')),
    created_at timestamptz not null default now(),
    unique (id, user_id),
    foreign key (domain_id, user_id)
        references public.domains(id, user_id)
        on delete restrict
);

create table public.research_sources (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    source_type text not null
        check (source_type in
        ('standard', 'rfc', 'paper', 'book', 'official_docs', 'website', 'other')),
    title text not null,
    publisher text,
    source_url text,
    version_label text,
    published_at timestamptz,
    accessed_at timestamptz not null default now(),
    content_hash text,
    metadata jsonb not null default '{}'::jsonb
        check (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz not null default now(),
    unique (id, user_id)
);

create table public.technical_claims (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    technology_id uuid,
    statement text not null,
    claim_status text not null default 'proposed'
        check (claim_status in
        ('proposed', 'supported', 'verified', 'disputed', 'rejected')),
    limitations text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, user_id),
    foreign key (technology_id, user_id)
        references public.technologies(id, user_id)
        on delete restrict
);

create table public.evidence_records (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    claim_id uuid not null,
    source_id uuid not null,
    evidence_kind text not null
        check (evidence_kind in
        ('supports', 'contradicts', 'contextualizes')),
    excerpt text,
    locator text,
    assessment_notes text,
    collected_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    unique (id, user_id),
    foreign key (claim_id, user_id)
        references public.technical_claims(id, user_id)
        on delete cascade,
    foreign key (source_id, user_id)
        references public.research_sources(id, user_id)
        on delete restrict
);

create table public.experiments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    technology_id uuid,
    title text not null,
    hypothesis text,
    method text,
    protocol text,
    status text not null default 'planned'
        check (status in
        ('planned', 'running', 'completed', 'failed', 'cancelled')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, user_id),
    foreign key (technology_id, user_id)
        references public.technologies(id, user_id)
        on delete restrict
);

create table public.experiment_runs (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    experiment_id uuid not null,
    run_number integer not null check (run_number > 0),
    started_at timestamptz,
    ended_at timestamptz,
    environment jsonb not null default '{}'::jsonb
        check (jsonb_typeof(environment) = 'object'),
    result_summary text,
    outcome text not null default 'pending'
        check (outcome in
        ('pending', 'passed', 'failed', 'inconclusive')),
    artifact_metadata jsonb not null default '{}'::jsonb
        check (jsonb_typeof(artifact_metadata) = 'object'),
    created_at timestamptz not null default now(),
    unique (experiment_id, run_number),
    unique (id, user_id),
    foreign key (experiment_id, user_id)
        references public.experiments(id, user_id)
        on delete cascade
);

create table public.architecture_decisions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    title text not null,
    status text not null default 'proposed'
        check (status in ('proposed', 'accepted', 'superseded', 'rejected')),
    context text not null,
    decision text not null,
    consequences text,
    decided_at timestamptz,
    supersedes_decision_id uuid,
    created_at timestamptz not null default now(),
    unique (id, user_id),
    foreign key (supersedes_decision_id, user_id)
        references public.architecture_decisions(id, user_id)
        on delete restrict
);

-- Indexes for ownership filters and common relationships.
create index technologies_user_id_idx
    on public.technologies(user_id);
create index technologies_domain_owner_idx
    on public.technologies(domain_id, user_id);
create index sources_user_id_idx
    on public.research_sources(user_id);
create index claims_user_id_idx
    on public.technical_claims(user_id);
create index claims_technology_owner_idx
    on public.technical_claims(technology_id, user_id);
create index evidence_claim_owner_idx
    on public.evidence_records(claim_id, user_id);
create index evidence_source_owner_idx
    on public.evidence_records(source_id, user_id);
create index experiments_user_id_idx
    on public.experiments(user_id);
create index runs_experiment_owner_idx
    on public.experiment_runs(experiment_id, user_id);
create index decisions_user_id_idx
    on public.architecture_decisions(user_id);

-- RLS and least-privilege grants.
do $$
declare
    table_name text;
begin
    foreach table_name in array array[
        'domains',
        'technologies',
        'research_sources',
        'technical_claims',
        'evidence_records',
        'experiments',
        'experiment_runs',
        'architecture_decisions'
    ]
    loop
        execute format(
            'alter table public.%I enable row level security',
            table_name
        );
        execute format(
            'revoke all on table public.%I from anon, authenticated',
            table_name
        );
        execute format(
            'grant select, insert, update, delete on table public.%I to authenticated',
            table_name
        );

        execute format(
            'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
            table_name || '_select_own',
            table_name
        );
        execute format(
            'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
            table_name || '_insert_own',
            table_name
        );
        execute format(
            'create policy %I on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
            table_name || '_update_own',
            table_name
        );
        execute format(
            'create policy %I on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
            table_name || '_delete_own',
            table_name
        );
    end loop;
end
$$;

commit;
