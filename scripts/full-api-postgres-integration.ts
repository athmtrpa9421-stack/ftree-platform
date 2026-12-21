import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT
} from "jose";

const host = "127.0.0.1";
const port = 55439;
const database = "ftree_full_api_it";
const loginRole = "ftree_app_login";
const databaseUrl = `postgresql://${loginRole}@${host}:${port}/${database}`;
const issuer = "http://localhost:55440/";
const audience = "ftree-full-api-integration";
const accessIssuer = "https://team.example.cloudflareaccess.com";
const accessAudience = "ftree-cloudflare-worker-integration";
const userId = randomUUID();
const otherUserId = randomUUID();
const externalSubject = `ftree-test-${randomUUID()}`;
const otherExternalSubject = `ftree-unmapped-${randomUUID()}`;
const suffix = randomUUID().replaceAll("-", "").slice(0, 12);

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_LOGIN_ROLE = loginRole;
process.env.DATABASE_SSL = "false";
process.env.DATABASE_POOL_MAX = "4";
process.env.AUTH_JWKS_URL = "http://localhost:55440/jwks";
process.env.AUTH_ISSUER = issuer;
process.env.AUTH_AUDIENCE = audience;

const admin = new Pool({ host, port, database, user: "postgres", max: 2 });
let app: Awaited<ReturnType<typeof import("../src/app.js").buildApp>> | undefined;
let jwksServer: ReturnType<typeof createServer> | undefined;
let closePool: (() => Promise<void>) | undefined;

function report(label: string): void {
  console.log(`PASS: ${label}`);
}

async function expectStatus(response: { statusCode: number; body: string }, expected: number, label: string) {
  assert.equal(response.statusCode, expected, `${label}: expected ${expected}, got ${response.statusCode}; body=${response.body}`);
}

async function main(): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "ftree-sandbox-integration-key";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  jwksServer = createServer((request, response) => {
    if (request.url !== "/jwks") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "public, max-age=60"
    });
    response.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve, reject) => {
    jwksServer!.once("error", reject);
    jwksServer!.listen(55440, "::", resolve);
  });

  await admin.query("INSERT INTO auth.users(id) VALUES ($1),($2) ON CONFLICT (id) DO NOTHING", [userId, otherUserId]);
  await admin.query(
    "INSERT INTO ftree_private.external_identities(provider,issuer,subject,user_id) VALUES ('cloudflare_access',$1,$2,$3)",
    [accessIssuer, externalSubject, userId]
  );

  const oidcToken = await new SignJWT({ purpose: "sandbox-integration" })
    .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid as string })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  const appModule = await import("../src/app.js");
  const poolModule = await import("../src/db/pool.js");
  closePool = poolModule.closePool;
  app = appModule.buildApp({ logger: false });
  await app.ready();

  const authHeaders = { authorization: `Bearer ${oidcToken}` };
  const call = async (method: "GET" | "POST", url: string, payload?: unknown) => app!.inject({
    method,
    url,
    headers: authHeaders,
    ...(payload === undefined ? {} : { payload })
  });
  const post = async (url: string, payload: unknown) => {
    const response = await call("POST", url, payload);
    await expectStatus(response, 201, `POST ${url}`);
    const body = response.json() as { item?: { id?: string } };
    assert.ok(body.item?.id, `POST ${url} did not return item.id: ${response.body}`);
    return body.item;
  };

  const live = await app.inject({ method: "GET", url: "/health/live" });
  await expectStatus(live, 200, "liveness");
  report("backend liveness endpoint");

  const ready = await app.inject({ method: "GET", url: "/health/ready" });
  await expectStatus(ready, 200, "readiness");
  assert.equal(ready.json().dependencies.database, "connected");
  report("readiness confirms a real PostgreSQL connection");

  const me = await call("GET", "/api/v1/me");
  await expectStatus(me, 200, "OIDC /api/v1/me");
  assert.equal(me.json().user.id, userId);
  report("OIDC RS256 signature, issuer, audience, UUID subject and authenticated identity");

  const domain = await post("/api/v1/domains", {
    slug: `ftree-integration-${suffix}`,
    name: "FTREE Full API Integration",
    description: "Disposable integration fixture",
    user_id: otherUserId
  });
  const domainId = domain.id!;

  const technology = await post("/api/v1/technologies", {
    domain_id: domainId,
    name: `Integration Technology ${suffix}`,
    description: "Disposable integration fixture",
    lifecycle_status: "research"
  });
  const technologyId = technology.id!;

  const claimA = await post("/api/v1/technical-claims", {
    technology_id: technologyId,
    statement: `Integration claim A ${suffix}`,
    claim_status: "proposed"
  });
  const claimB = await post("/api/v1/technical-claims", {
    technology_id: technologyId,
    statement: `Integration claim B ${suffix}`,
    claim_status: "proposed"
  });
  const claimAId = claimA.id!;
  const claimBId = claimB.id!;

  const decision = await post("/api/v1/architecture-decisions", {
    title: `Integration decision ${suffix}`,
    context: "Verify architecture decision persistence against the restored schema.",
    decision: "Use the isolated sandbox database for this integration run.",
    consequences: "No production resources are affected."
  });

  const decisionEventResponse = await call("POST", "/api/v1/decision-events", {
    decision_id: decision.id,
    event_type: "reviewed",
    payload: { fixture: true, result: "passed" }
  });
  await expectStatus(decisionEventResponse, 201, "POST /api/v1/decision-events");
  assert.equal(decisionEventResponse.json().item.actor_id, userId);
  report("decision event stored function derives tenant and actor identity");

  await post("/api/v1/decision-claim-links", {
    decision_id: decision.id,
    claim_id: claimAId,
    relationship: "informs",
    rationale: "The decision is informed by the integration claim."
  });

  const experiment = await post("/api/v1/experiments", {
    technology_id: technologyId,
    title: `Integration experiment ${suffix}`,
    hypothesis: "The API writes will pass under the authenticated RLS role.",
    method: "Run the HTTP API against a disposable PostgreSQL clone.",
    protocol: "Record every returned HTTP status.",
    status: "planned"
  });

  const sourceA = await post("/api/v1/research-sources", {
    source_type: "official_docs",
    title: `Integration source A ${suffix}`,
    publisher: "FTREE sandbox fixture",
    source_url: `https://example.com/ftree-test-a-${suffix}`,
    content_hash: `sha256-test-a-${suffix}`,
    metadata: { fixture: true, source: "A" }
  });
  const sourceB = await post("/api/v1/research-sources", {
    source_type: "official_docs",
    title: `Integration source B ${suffix}`,
    publisher: "FTREE sandbox fixture",
    source_url: `https://example.com/ftree-test-b-${suffix}`,
    content_hash: `sha256-test-b-${suffix}`,
    metadata: { fixture: true, source: "B" }
  });
  const sourceAId = sourceA.id!;
  const sourceBId = sourceB.id!;

  const evidence = await post("/api/v1/evidence-records", {
    claim_id: claimAId,
    source_id: sourceAId,
    evidence_kind: "supports",
    excerpt: "Disposable full API integration evidence excerpt.",
    locator: "integration-test:section-1",
    assessment_notes: "Synthetic fixture only."
  });
  const evidenceId = evidence.id!;

  const governanceResponse = await call("POST", "/api/v1/claim-governance-transitions", {
    claim_id: claimAId,
    new_status: "supported",
    rationale: "The linked evidence supports this lifecycle transition.",
    evidence_ids: [evidenceId]
  });
  await expectStatus(governanceResponse, 201, "POST /api/v1/claim-governance-transitions");
  assert.equal(governanceResponse.json().item.event.previous_status, "proposed");
  assert.equal(governanceResponse.json().item.event.new_status, "supported");
  assert.equal(governanceResponse.json().item.evidence.length, 1);
  report("claim governance stored function enforces lifecycle transition and writes immutable evidence snapshot");

  const provenanceSnapshot = await post("/api/v1/evidence-provenance-snapshots", {
    evidence_id: evidenceId
  });
  assert.equal(provenanceSnapshot.evidence_id, evidenceId);
  assert.equal(provenanceSnapshot.source_id, sourceAId);
  assert.equal(provenanceSnapshot.source_content_hash, `sha256-test-a-${suffix}`);
  assert.equal(provenanceSnapshot.snapshot_hash, `sha256-test-a-${suffix}`);
  assert.deepEqual(provenanceSnapshot.source_metadata, { fixture: true, source: "A" });
  assert.equal(provenanceSnapshot.evidence_excerpt, "Disposable full API integration evidence excerpt.");
  report("evidence provenance snapshot captures tenant-owned evidence/source fields and historical content-hash convention");

  await post("/api/v1/decision-evidence-links", {
    decision_id: decision.id,
    evidence_id: evidenceId,
    provenance_snapshot_id: provenanceSnapshot.id,
    rationale: "The decision uses the captured evidence provenance snapshot."
  });

  const assessmentResponse = await call("POST", "/api/v1/claim-assessments", { claim_id: claimAId });
  await expectStatus(assessmentResponse, 201, "POST /api/v1/claim-assessments");
  const assessmentItem = assessmentResponse.json().item;
  assert.equal(assessmentItem.assessment.methodology_version, "1.0");
  assert.equal(Number(assessmentItem.assessment.supporting_weight), 0.575);
  assert.equal(Number(assessmentItem.assessment.average_quality_score), 0.575);
  assert.equal(Number(assessmentItem.assessment.confidence_score), 57.5);
  assert.equal(Number(assessmentItem.assessment.evidence_coverage_score), 100);
  assert.equal(Number(assessmentItem.assessment.uncertainty_score), 42.5);
  assert.equal(assessmentItem.assessment.direction, "supporting");
  assert.equal(assessmentItem.assessment.outcome, "supporting");
  assert.equal(assessmentItem.evidence.length, 1);
  assert.equal(assessmentItem.evidence[0].evidence_id, evidenceId);
  assert.equal(Number(assessmentItem.evidence[0].quality_score), 0.575);
  report("historical ftree_assess_claim_v1 v1.0 function + claim assessment API + evidence snapshots");

  const run = await post("/api/v1/experiment-runs", {
    experiment_id: experiment.id,
    run_number: 1,
    started_at: new Date().toISOString(),
    environment: { platform: "termux", fixture: true },
    result_summary: "PostgreSQL-backed API integration run.",
    outcome: "passed",
    artifact_metadata: { test: "full-api" }
  });

  const observation = await post("/api/v1/uncertainty-observations", {
    claim_id: claimAId,
    observation_type: "evidence_gap",
    severity: 0.25,
    description: "Synthetic integration observation for the full API test."
  });

  await post("/api/v1/decision-uncertainty-links", {
    decision_id: decision.id,
    uncertainty_id: observation.id,
    rationale: "The decision records this uncertainty observation."
  });

  await post("/api/v1/uncertainty-observation-evidence", {
    observation_id: observation.id,
    evidence_id: evidenceId
  });

  await post("/api/v1/source-reliability-assessments", {
    source_id: sourceAId,
    reliability_score: 0.82,
    rationale: "Synthetic source has a documented review process.",
    methodology_version: "integration-v1",
    assessment_basis: { fixture: true }
  });

  await post("/api/v1/source-independence-assertions", {
    source_a_id: sourceBId,
    source_b_id: sourceAId,
    relationship: "partially_dependent",
    rationale: "Synthetic sources share a declared upstream reference.",
    methodology_version: "integration-v1"
  });

  await post("/api/v1/research-source-versions", { source_id: sourceAId });

  const contradiction = await post("/api/v1/claim-contradictions", {
    claim_a_id: claimBId,
    claim_b_id: claimAId,
    contradiction_type: "temporal",
    severity: 0.4,
    description: "Synthetic claims describe different time intervals."
  });

  await post("/api/v1/decision-contradiction-links", {
    decision_id: decision.id,
    contradiction_id: contradiction.id,
    rationale: "The decision records this contradiction for review."
  });

  await post("/api/v1/contradiction-evidence", {
    contradiction_id: contradiction.id,
    evidence_id: evidenceId
  });

  report("all 23 non-graph domain-specific POST routes (24 non-graph POST requests including second source/claim)");

  const { RESOURCE_TABLES } = await import("../src/routes/resources.js");
  const resources = Object.keys(RESOURCE_TABLES);
  for (const resource of resources) {
    const response = await call("GET", `/api/v1/resources/${resource}?limit=5`);
    await expectStatus(response, 200, `GET resource ${resource}`);
    assert.ok(Array.isArray(response.json().items), `GET ${resource} did not return items[]`);
  }
  assert.equal(resources.length, 28);
  report("all 28 tenant read-resource list APIs");

  const itemResponse = await call("GET", `/api/v1/resources/domains/${domainId}`);
  await expectStatus(itemResponse, 200, "GET owned resource by ID");
  assert.equal(itemResponse.json().item.id, domainId);
  report("tenant-owned resource detail API");

  const otherDomainResult = await admin.query<{ id: string }>(
    "INSERT INTO public.domains(user_id,slug,name,description) VALUES ($1,$2,$3,$4) RETURNING id",
    [otherUserId, `ftree-other-tenant-${suffix}`, "Other tenant fixture", "RLS isolation fixture"]
  );
  const otherDomainId = otherDomainResult.rows[0]!.id;
  const hidden = await call("GET", `/api/v1/resources/domains/${otherDomainId}`);
  await expectStatus(hidden, 404, "cross-tenant detail isolation");
  const domainList = await call("GET", "/api/v1/resources/domains?limit=100");
  await expectStatus(domainList, 200, "tenant domain list");
  assert.ok(domainList.json().items.every((row: { user_id: string }) => row.user_id === userId));
  report("cross-tenant rows remain invisible under FORCE RLS");

  const rules = await call("GET", "/api/v1/graph/relationship-rules");
  await expectStatus(rules, 200, "shared graph relationship rules");
  report("shared graph relationship-rules read API");

  const nodeRows = await admin.query<{ id: string; node_type: string }>(
    "SELECT id,node_type FROM public.graph_nodes WHERE user_id=$1 AND (technical_claims_id=$2 OR technologies_id=$3)",
    [userId, claimAId, technologyId]
  );
  const sourceNode = nodeRows.rows.find((row) => row.node_type === "technical_claim");
  const targetNode = nodeRows.rows.find((row) => row.node_type === "technology");
  assert.ok(sourceNode && targetNode, "source/target graph nodes must be trigger-synchronized");
  const allNodeRows = await admin.query<{ id: string; node_type: string; source_id: string }>(
    "SELECT id,node_type,source_id FROM public.graph_nodes WHERE user_id=$1 AND source_id=ANY($2::uuid[])",
    [userId, [domainId, technologyId, claimAId, sourceAId, evidenceId, decision.id]]
  );
  const node = (type: string, sourceId: string) => {
    const found = allNodeRows.rows.find((row) => row.node_type === type && row.source_id === sourceId);
    assert.ok(found, `missing synchronized graph node: ${type}/${sourceId}`);
    return found.id;
  };
  const activeHttpCases = [
    { relationship: "belongs_to", source: node("technology", technologyId), target: node("domain", domainId) },
    { relationship: "about", source: node("technical_claim", claimAId), target: node("technology", technologyId) },
    { relationship: "supports", source: node("evidence_record", evidenceId), target: node("technical_claim", claimAId) },
    { relationship: "sourced_from", source: node("evidence_record", evidenceId), target: node("research_source", sourceAId) },
    { relationship: "decision_informs_claim", source: node("architecture_decision", decision.id!), target: node("technical_claim", claimAId) },
    { relationship: "decision_uses_evidence", source: node("architecture_decision", decision.id!), target: node("evidence_record", evidenceId) }
  ];
  let graphEdgeId = "";
  for (const [index, activeCase] of activeHttpCases.entries()) {
    const graphEdgeResponse = await call("POST", "/api/v1/graph-edges", {
      source_node_id: activeCase.source,
      target_node_id: activeCase.target,
      relationship_type: activeCase.relationship,
      rationale: `Full HTTP API active relationship integration ${activeCase.relationship}`,
      confidence: 0.91
    });
    await expectStatus(graphEdgeResponse, 201, `POST active relationship ${activeCase.relationship}`);
    const createdId = graphEdgeResponse.json().item.id as string;
    assert.ok(createdId, `graph edge API must return an ID for ${activeCase.relationship}`);
    if (index === 1) graphEdgeId = createdId;
    const history = await admin.query<{ user_id: string; actor_id: string | null; event_type: string; snapshot: Record<string, unknown> }>(
      "SELECT user_id,actor_id,event_type,snapshot FROM public.graph_edge_history WHERE edge_id=$1 AND user_id=$2",
      [createdId, userId]
    );
    assert.equal(history.rows.length, 1);
    assert.equal(history.rows[0]?.user_id, userId);
    assert.equal(history.rows[0]?.actor_id, userId);
    assert.equal(history.rows[0]?.event_type, "INSERT");
    assert.equal(history.rows[0]?.snapshot.relationship_type, activeCase.relationship);
  }
  assert.ok(graphEdgeId, "about edge ID must be available for history privilege test");

  const reversed = await call("POST", "/api/v1/graph-edges", {
    source_node_id: targetNode.id,
    target_node_id: sourceNode.id,
    relationship_type: "about"
  });
  await expectStatus(reversed, 400, "reversed graph relationship");

  const reserved = await call("POST", "/api/v1/graph-edges", {
    source_node_id: sourceNode.id,
    target_node_id: targetNode.id,
    relationship_type: "contradicts"
  });
  await expectStatus(reserved, 400, "reserved graph relationship");

  const otherDomainNode = await admin.query<{ id: string }>(
    "SELECT id FROM public.graph_nodes WHERE user_id=$1 AND domains_id=$2 AND node_type='domain' LIMIT 1",
    [otherUserId, otherDomainId]
  );
  assert.ok(otherDomainNode.rows[0]?.id, "other tenant domain must have a synchronized graph node");
  const crossTenantEdge = await call("POST", "/api/v1/graph-edges", {
    source_node_id: targetNode.id,
    target_node_id: otherDomainNode.rows[0]!.id,
    relationship_type: "belongs_to"
  });
  await expectStatus(crossTenantEdge, 404, "cross-tenant graph node reference");

  const appDb = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const { withUserTransaction } = await import("../src/db/tenant.js");
    await assert.rejects(
      withUserTransaction(appDb, userId, (tx) => tx.query(
        "INSERT INTO public.graph_edge_history(user_id,edge_id,actor_id,event_type,snapshot) VALUES($1,$2,$1,'FORGED','{}'::jsonb)",
        [userId, graphEdgeId]
      )),
      (error: unknown) => typeof error === "object" && error !== null && "code" in error &&
        (error as { code?: unknown }).code === "42501"
    );
  } finally {
    await appDb.end();
  }
  report("HTTP graph-edge POST for all six active mappings + per-edge automatic history + semantic direction + reserved-label rejection + cross-tenant node denial + direct-history INSERT denied");

  const directApp = new Pool({ host, port, database, user: loginRole, max: 1 });
  try {
    await assert.rejects(
      directApp.query("SELECT * FROM public.domains LIMIT 1"),
      (error: unknown) => typeof error === "object" && error !== null && "code" in error &&
        (error as { code?: unknown }).code === "42501"
    );
  } finally {
    await directApp.end();
  }
  report("app login cannot bypass SET ROLE to access tenant tables directly");

  const accessVerifier = (await import("../src/cloudflare/access.js")).createCloudflareAccessVerifier({
    teamDomain: accessIssuer,
    audience: accessAudience,
    jwks: createLocalJWKSet({ keys: [publicJwk] })
  });
  const accessToken = await new SignJWT({ type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid as string })
    .setIssuer(accessIssuer)
    .setAudience(accessAudience)
    .setSubject(externalSubject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  const { createCloudflareWorker } = await import("../src/cloudflare/worker.js");
  const worker = createCloudflareWorker({ verifyAccessToken: accessVerifier });
  const workerEnv = {
    ACCESS_TEAM_DOMAIN: accessIssuer,
    ACCESS_AUDIENCE: accessAudience,
    DATABASE_LOGIN_ROLE: loginRole,
    HYPERDRIVE: { connectionString: databaseUrl }
  };
  const workerMe = await worker.fetch(new Request("https://ftree-worker.test/api/v1/me", {
    headers: { "cf-access-jwt-assertion": accessToken }
  }), workerEnv);
  if (workerMe.status !== 200) throw new Error("Worker API response: " + workerMe.status + " " + await workerMe.text());
  const workerBody = await workerMe.json() as { user: { id: string }; tenantContext: string };
  assert.equal(workerBody.user.id, userId);
  assert.equal(workerBody.tenantContext, "verified");
  report("Cloudflare Worker fetch + signed Access JWT + real identity lookup + Hyperdrive pg.Client + RLS DAL");

  const invalidWorker = await worker.fetch(new Request("https://ftree-worker.test/api/v1/me", {
    headers: { "cf-access-jwt-assertion": "invalid.jwt.token" }
  }), workerEnv);
  assert.equal(invalidWorker.status, 401);
  report("Cloudflare Worker rejects an invalid Access JWT");

  const unmappedToken = await new SignJWT({ type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid as string })
    .setIssuer(accessIssuer)
    .setAudience(accessAudience)
    .setSubject(otherExternalSubject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  const unmappedWorker = await worker.fetch(new Request("https://ftree-worker.test/api/v1/me", {
    headers: { "cf-access-jwt-assertion": unmappedToken }
  }), workerEnv);
  assert.equal(unmappedWorker.status, 403);
  report("Cloudflare Worker denies a valid but unmapped external identity");

  console.log(JSON.stringify({
    result: "PASS",
    oidc_identity_checks: 1,
    domain_post_paths: 24,
    non_graph_post_requests: 24,
    claim_governance_event_rows: 1,
    claim_governance_evidence_rows: 1,
    decision_event_rows: 1,
    decision_link_rows: 4,
    graph_edge_relationship_writes: 6,
    tenant_read_resource_lists: resources.length,
    cloudflare_worker_checks: 3,
    test_user_id: userId,
    test_database: database,
    test_port: port
  }, null, 2));
}

try {
  await main();
} finally {
  if (app) await app.close();
  if (closePool) await closePool();
  await admin.end();
  if (jwksServer) await new Promise<void>((resolve) => jwksServer!.close(() => resolve()));
}
