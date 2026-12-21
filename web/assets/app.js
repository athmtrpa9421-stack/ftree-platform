(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = { token: "", user: null, activeView: "overview", resources: new Map(), activeResource: { knowledge: "domains", evidence: "evidence-records", decisions: "architecture-decisions", graph: "graph-edges" }, installPrompt: null };
  const views = { overview: "Overview", knowledge: "Knowledge base", evidence: "Evidence", decisions: "Decisions", graph: "Knowledge graph", settings: "Settings" };
  const resourceLabels = {
    domains: "Domains", technologies: "Technologies", "technical-claims": "Technical claims", "research-sources": "Research sources",
    "evidence-records": "Evidence records", "evidence-provenance-snapshots": "Provenance snapshots", "source-reliability-assessments": "Source reliability", "source-independence-assertions": "Independence assertions",
    "architecture-decisions": "Architecture decisions", "decision-events": "Decision events", "decision-claim-links": "Decision claim links", "decision-evidence-links": "Decision evidence links", "decision-contradiction-links": "Decision contradiction links", "decision-uncertainty-links": "Decision uncertainty links",
    "graph-edges": "Graph relationships", "graph-nodes": "Graph nodes", "graph-edge-history": "Relationship history"
  };
  const resourceRoot = { knowledge: "knowledge-table", evidence: "evidence-table", decisions: "decisions-table", graph: "graph-table" };
  const navItems = [["overview","◫","Home"],["knowledge","◇","Knowledge"],["evidence","▤","Evidence"],["decisions","⌘","Decisions"],["graph","◎","Graph"]];
  let toastTimer;
  function toast(message) {
    const node = $("#toast"); node.textContent = message; node.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove("show"), 2600);
  }
  function hasSession() { return Boolean(state.token || state.user); }
  function apiBase() {
    const raw = $("#api-base").value.trim();
    if (!raw) return window.location.origin;
    const url = new URL(raw, window.location.origin);
    if (!["http:","https:"].includes(url.protocol) || url.origin !== window.location.origin || url.username || url.password) {
      throw new Error("For security, the API must use this same sandbox origin.");
    }
    return url.origin;
  }
  async function apiGet(path, authenticated = true) {
    const headers = { Accept: "application/json" };
    if (authenticated && state.token) headers.Authorization = "Bearer " + state.token;
    const response = await fetch(apiBase() + path, { method: "GET", headers, cache: "no-store", credentials: "same-origin", redirect: "error" });
    let payload = {};
    try { payload = await response.json(); } catch { /* non-JSON response */ }
    if (!response.ok) {
      const error = new Error(payload.error || (response.status === 401 ? "Session expired or invalid." : response.status === 403 ? "This identity is not mapped to an FTREE account." : "Request failed (" + response.status + ")."));
      error.status = response.status; throw error;
    }
    return payload;
  }
  function setStatus(connected, detail) {
    const dot = $("#sidebar-status-dot"); dot.classList.toggle("good", connected);
    $("#sidebar-status").textContent = connected ? "Session connected" : "API workspace";
    $("#sidebar-status-detail").textContent = detail || (connected ? "Verified identity" : "Local sandbox");
    $("#auth-health").textContent = connected ? "Verified" : "Not connected";
    $("#auth-health").classList.toggle("good", connected);
    $("#auth-notice").hidden = connected;
  }
  function showMessage(message, type = "") {
    const node = $("#connection-message"); node.textContent = message; node.className = "connection-message " + type;
  }
  function navigate(view) {
    if (!views[view]) return;
    state.activeView = view;
    $$(".view").forEach((node) => node.classList.toggle("active", node.id === "view-" + view));
    $$(".nav-item[data-view],.mobile-nav button[data-view]").forEach((node) => node.classList.toggle("active", node.dataset.view === view));
    $("#breadcrumb-current").textContent = views[view];
    if (view !== "overview" && view !== "settings" && hasSession()) loadActiveResource(view);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function createMobileNav() {
    const nav = document.createElement("nav"); nav.className = "mobile-nav"; nav.setAttribute("aria-label","Mobile navigation");
    navItems.forEach(([view, icon, label]) => {
      const button = document.createElement("button"); button.type = "button"; button.dataset.view = view;
      const symbol = document.createElement("span"); symbol.textContent = icon;
      const caption = document.createElement("small"); caption.textContent = label;
      button.append(symbol, caption); nav.append(button);
    });
    document.body.append(nav);
  }
  function humanize(value) { return value.replace(/_/g," ").replace(/-/g," ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
  function valueText(value) {
    if (value === null || value === undefined) return "—";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }
  function showEmpty(root, title, description, symbol = "✧") {
    root.replaceChildren();
    const wrap = document.createElement("div"); wrap.className = "empty-state";
    const icon = document.createElement("span"); icon.className = "empty-icon"; icon.textContent = symbol;
    const strong = document.createElement("strong"); strong.textContent = title;
    const p = document.createElement("p"); p.textContent = description;
    wrap.append(icon,strong,p); root.append(wrap);
  }
  function renderTable(root, items, resource) {
    root.replaceChildren();
    if (!items.length) { showEmpty(root,"No records found","This resource currently has no visible records for this account.","◇"); return; }
    const wrapper = document.createElement("div"); wrapper.className = "table-wrap";
    const table = document.createElement("table"); table.className = "data-table";
    const keys = [...new Set(items.flatMap((item) => Object.keys(item || {})))].slice(0,5);
    const preferred = ["name","title","label","status","created_at","updated_at","id"];
    keys.sort((a,b) => {
      const ai = preferred.indexOf(a), bi = preferred.indexOf(b);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
    const thead = document.createElement("thead"), headRow = document.createElement("tr");
    keys.forEach((key) => { const th = document.createElement("th"); th.textContent = humanize(key); headRow.append(th); });
    thead.append(headRow);
    const tbody = document.createElement("tbody");
    items.forEach((item) => {
      const row = document.createElement("tr");
      keys.forEach((key) => { const td = document.createElement("td"); td.textContent = valueText(item[key]); td.title = td.textContent; row.append(td); });
      tbody.append(row);
    });
    table.append(thead,tbody); wrapper.append(table); root.append(wrapper);
  }
  async function loadResource(group, resource) {
    const rootId = resourceRoot[group], root = document.getElementById(rootId);
    if (!root) return;
    if (!hasSession()) { showEmpty(root,"Connect to view private data","FTREE requires a verified identity before showing tenant records."); return; }
    showEmpty(root,"Loading records…","Fetching tenant-scoped data from the sandbox API.","◌");
    try {
      const payload = await apiGet("/api/v1/resources/" + encodeURIComponent(resource) + "?limit=50&offset=0");
      const items = Array.isArray(payload.items) ? payload.items : [];
      state.resources.set(resource, items);
      const filtered = group === "knowledge" ? filterKnowledge(items) : items;
      renderTable(root,filtered,resource);
      const count = payload.pagination?.total ?? items.length;
      const counter = group === "knowledge" ? $("#knowledge-count") : null;
      if (counter) counter.textContent = count + " record" + (count === 1 ? "" : "s");
    } catch (error) {
      showEmpty(root,"Could not load records",error.message,"!");
      if (error.status === 401 || error.status === 403) disconnect(false);
    }
  }
  function filterKnowledge(items) {
    const query = ($("#knowledge-search").value || "").trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) => Object.values(item).some((value) => valueText(value).toLowerCase().includes(query)));
  }
  function loadActiveResource(view) {
    if (view === "overview" || view === "settings") return;
    const resource = state.activeResource[view];
    if (resource) loadResource(view,resource);
  }
  function activateResourceTab(button) {
    const group = button.closest("[data-resource-group]")?.dataset.resourceGroup;
    if (!group) return;
    $$(".resource-tab",button.parentElement).forEach((tab) => tab.classList.toggle("active",tab === button));
    state.activeResource[group] = button.dataset.resource;
    loadResource(group,button.dataset.resource);
  }
  async function refreshDashboard() {
    const metrics = [
      ["domains","Knowledge domains"],["evidence-records","Evidence records"],["architecture-decisions","Architecture decisions"],["graph-edges","Graph relationships"]
    ];
    const grid = $("#metric-grid"); grid.replaceChildren();
    if (!hasSession()) {
      metrics.forEach(([resource,label]) => {
        const card = document.createElement("article"); card.className = "metric-card";
        const top = document.createElement("div"); top.className = "metric-top";
        const name = document.createElement("span"); name.textContent = label;
        const icon = document.createElement("b"); icon.className = "metric-icon purple"; icon.textContent = "◇"; top.append(name,icon);
        const value = document.createElement("strong"); value.className = "metric-value"; value.textContent = "—";
        const note = document.createElement("small"); note.textContent = "Connect to load records";
        card.append(top,value,note); grid.append(card);
      });
      $("#overview-updated").textContent = "No private data loaded";
      showEmpty($("#recent-records"),"Your workspace is ready","Connect a verified session to see your latest records here.");
      return;
    }
    const results = await Promise.all(metrics.map(async ([resource]) => {
      try { const result = await apiGet("/api/v1/resources/" + resource + "?limit=1&offset=0"); return { total: result.pagination?.total ?? result.items?.length ?? 0, ok: true }; }
      catch { return { total: "—", ok: false }; }
    }));
    metrics.forEach(([resource,label],index) => {
      const card = document.createElement("article"); card.className = "metric-card";
      const top = document.createElement("div"); top.className = "metric-top";
      const name = document.createElement("span"); name.textContent = label;
      const icon = document.createElement("b"); icon.className = "metric-icon " + ["purple","blue","teal","orange"][index]; icon.textContent = ["◇","▤","⌘","◎"][index]; top.append(name,icon);
      const value = document.createElement("strong"); value.className = "metric-value"; value.textContent = results[index].total;
      const note = document.createElement("small"); note.textContent = results[index].ok ? "Tenant-owned records" : "Temporarily unavailable";
      card.append(top,value,note); grid.append(card);
    });
    $("#overview-updated").textContent = "Updated " + new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
    try {
      const [domains,evidence,decisions] = await Promise.all([
        apiGet("/api/v1/resources/domains?limit=3"),apiGet("/api/v1/resources/evidence-records?limit=3"),apiGet("/api/v1/resources/architecture-decisions?limit=3")
      ]);
      const records = [...(domains.items||[]),...(evidence.items||[]),...(decisions.items||[])].slice(0,5);
      const root = $("#recent-records"); root.replaceChildren();
      if (!records.length) { showEmpty(root,"No recent records yet","Create and verify records through the approved FTREE workflows."); return; }
      records.forEach((record) => {
        const row = document.createElement("div"); row.className = "activity-row";
        const dot = document.createElement("span"); dot.className = "activity-dot";
        const copy = document.createElement("div"); copy.className = "activity-copy";
        const title = document.createElement("strong"); title.textContent = record.title || record.name || record.label || record.id || "Untitled record";
        const meta = document.createElement("small"); meta.textContent = record.created_at ? new Date(record.created_at).toLocaleString() : "FTREE record";
        copy.append(title,meta); row.append(dot,copy); root.append(row);
      });
    } catch { showEmpty($("#recent-records"),"Activity unavailable","The API did not return recent records."); }
  }
  async function checkHealth() {
    try {
      const payload = await apiGet("/health/live",false);
      $("#api-health").textContent = payload.status === "ok" ? "Online" : "Unavailable";
      $("#api-health").classList.toggle("good",payload.status === "ok");
      $("#db-health").textContent = "Not exposed";
      setStatus(hasSession(), "Local API responding");
    } catch {
      $("#api-health").textContent = "Offline";
      $("#api-health").classList.remove("good");
      $("#db-health").textContent = "Unknown";
      setStatus(hasSession(), "API unavailable");
    }
    try {
      const ready = await apiGet("/health/ready",false);
      $("#db-health").textContent = ready.dependencies?.database === "connected" ? "Connected" : "Not ready";
      $("#db-health").classList.toggle("good",ready.dependencies?.database === "connected");
    } catch { $("#db-health").textContent = "Not configured"; $("#db-health").classList.remove("good"); }
  }
  async function connect() {
    const token = $("#access-token").value.trim();
    if (!token) { showMessage("Paste a short-lived access token to verify the identity.","error"); return; }
    const button = $("#connect-button"); button.disabled = true; button.textContent = "Verifying…";
    try {
      const result = await (async () => {
        const response = await fetch(apiBase() + "/api/v1/me",{headers:{Accept:"application/json",Authorization:"Bearer "+token},cache:"no-store",credentials:"omit",redirect:"error"});
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Identity verification failed ("+response.status+").");
        return body;
      })();
      state.token = token; state.user = result.user || null;
      $("#access-token").value = "";
      setStatus(true,state.user?.id ? "Verified account · "+state.user.id.slice(0,8)+"…" : "Verified identity");
      showMessage("Identity verified. Private tenant reads are now available for this session.","good");
      toast("FTREE session connected");
      await refreshDashboard();
      loadActiveResource(state.activeView);
    } catch (error) {
      state.token = ""; state.user = null; setStatus(false,"Identity not verified");
      showMessage(error.message,"error");
    } finally { button.disabled = false; button.textContent = "Verify & connect"; }
  }
  async function disconnect(showToast = true) {
    try { await fetch(apiBase() + "/auth/logout", { method: "POST", credentials: "same-origin", cache: "no-store" }); } catch { /* local state still clears */ }
    state.token = ""; state.user = null; state.resources.clear(); $("#access-token").value = "";
    setStatus(false,"Session cleared"); showMessage("No identity session connected.");
    refreshDashboard();
    ["knowledge","evidence","decisions","graph"].forEach((group) => {
      const root = document.getElementById(resourceRoot[group]);
      if (root) showEmpty(root,"Session disconnected","Connect a verified identity to view tenant-owned data.");
    });
    if (showToast) toast("Session cleared");
  }
  async function restoreCookieSession() {
    try {
      const response = await fetch(apiBase() + "/api/v1/me", { headers: { Accept: "application/json" }, cache: "no-store", credentials: "same-origin", redirect: "error" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.user?.id) return;
      state.token = ""; state.user = payload.user;
      setStatus(true, "GitHub account · " + String(state.user.id).slice(0,8) + "…");
      showMessage("GitHub identity verified. Your FTREE session is active.", "good");
      await refreshDashboard(); loadActiveResource(state.activeView);
    } catch { /* no cookie session is a normal signed-out state */ }
  }
  function loginWithGitHub() {
    try { window.location.assign(apiBase() + "/auth/github"); }
    catch (error) { showMessage(error.message || "GitHub login is unavailable.", "error"); }
  }
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#f4f5fb" : "#10121b";
    try { localStorage.setItem("ftree-theme",theme); } catch { /* preference is optional */ }
  }
  function toggleTheme() { applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"); }
  function registerInstall() {
    window.addEventListener("beforeinstallprompt",(event) => {
      event.preventDefault(); state.installPrompt = event; $("#install-button").disabled = false;
    });
    $("#install-button").addEventListener("click",async () => {
      if (!state.installPrompt) { toast("Use your browser menu → Add to Home screen."); return; }
      state.installPrompt.prompt(); await state.installPrompt.userChoice; state.installPrompt = null; $("#install-button").disabled = true;
    });
  }
  document.addEventListener("click",(event) => {
    const viewButton = event.target.closest("[data-view]");
    if (viewButton) { event.preventDefault(); navigate(viewButton.dataset.view); return; }
    const tab = event.target.closest(".resource-tab");
    if (tab) activateResourceTab(tab);
  });
  $("#connect-button").addEventListener("click",connect);
  $("#github-login-button").addEventListener("click",loginWithGitHub);
  $("#github-login-banner").addEventListener("click",loginWithGitHub);
  $("#disconnect-button").addEventListener("click",() => disconnect());
  $("#theme-toggle").addEventListener("click",toggleTheme);
  $("#settings-theme-toggle").addEventListener("click",toggleTheme);
  $("#knowledge-search").addEventListener("input",() => renderTable($("#knowledge-table"),filterKnowledge(state.resources.get(state.activeResource.knowledge)||[]),state.activeResource.knowledge));
  $("#today-label").textContent = new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric"}).format(new Date()).toUpperCase();
  createMobileNav(); registerInstall();
  try { applyTheme(localStorage.getItem("ftree-theme") || "dark"); } catch { applyTheme("dark"); }
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("/app/sw.js",{scope:"/app/"}).catch(() => {});
  checkHealth(); refreshDashboard(); restoreCookieSession();
})();