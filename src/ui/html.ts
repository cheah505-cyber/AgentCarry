/**
 * Self-contained zero-dependency local dashboard HTML for `ac ui` (AC-010).
 * Escapes all dynamic text via DOM textContent (never innerHTML for untrusted data).
 * Security invariant: approvalSecret is NEVER embedded in HTML; it is printed only
 * to the human operator's terminal when `--enable-approvals` is explicitly passed.
 */
export function renderLocalUiHtml(sessionToken: string, approvalsEnabled: boolean): string {
  const safeToken = JSON.stringify(sessionToken);
  const safeApprovalsEnabled = approvalsEnabled ? "true" : "false";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AgentCarry Local Console</title>
  <style>
    :root {
      --bg: #0d1117; --panel: #161b22; --border: #30363d; --text: #e6edf3;
      --muted: #8b949e; --accent: #58a6ff; --ok: #3fb950; --warn: #d29922; --err: #f85149;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header { display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--panel); gap: 10px; flex-wrap: wrap; }
    header h1 { margin: 0; font-size: 16px; letter-spacing: 0.3px; }
    header .badge { font-size: 12px; color: var(--ok); border: 1px solid var(--ok); padding: 2px 8px; border-radius: 999px; }
    header .badge.ro { color: var(--accent); border-color: var(--accent); }
    main { display: grid; grid-template-columns: 300px 1fr; min-height: calc(100vh - 53px); }
    aside { border-right: 1px solid var(--border); padding: 16px; overflow-y: auto; }
    section { padding: 20px; overflow-y: auto; }
    h2 { margin: 0 0 12px; font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; }
    .proj-item { cursor: pointer; transition: border-color 0.15s; }
    .proj-item:hover, .proj-item.active { border-color: var(--accent); }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .pill { font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
    .pill.ok { color: var(--ok); border-color: var(--ok); }
    .pill.warn { color: var(--warn); border-color: var(--warn); }
    .pill.err { color: var(--err); border-color: var(--err); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--muted); }
    button { background: #21262d; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 12px; }
    button:hover { border-color: var(--accent); }
    button.approve { border-color: var(--ok); color: var(--ok); }
    button.danger { border-color: var(--err); color: var(--err); }
    pre { white-space: pre-wrap; word-break: break-word; background: #090c10; border: 1px solid var(--border); padding: 10px; border-radius: 6px; font-size: 12px; margin: 8px 0; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-top: 10px; }
    .stat-box { background: #090c10; border: 1px solid var(--border); border-radius: 6px; padding: 10px; }
    .stat-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.4px; }
    .stat-val { font-size: 15px; font-weight: 600; margin-top: 4px; }
    select { background: #21262d; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
    @media (max-width: 900px) { main { grid-template-columns: 1fr; } .grid2 { grid-template-columns: 1fr; } .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  </style>
</head>
<body>
  <header>
    <h1>AgentCarry（智续）Local Governance Console</h1>
    <div class="row">
      <span class="badge">127.0.0.1 Loopback Only</span>
      <span id="modeBadge" class="badge ro"></span>
      <button id="refreshBtn">Refresh</button>
    </div>
  </header>
  <main>
    <aside>
      <h2>Registered Projects</h2>
      <div id="projectList"></div>
      <h2 style="margin-top:20px;">Doctor Snapshot</h2>
      <div id="doctorBox" class="card mono">Loading...</div>
    </aside>
    <section id="detailPane">
      <div class="card mono">Select a project on the left to inspect proposals, tasks, capsules, and append-only audit trail.</div>
    </section>
  </main>
  <script>
    const SESSION_TOKEN = ${safeToken};
    const APPROVALS_ENABLED = ${safeApprovalsEnabled};
    let selectedProjectId = null;
    let cachedApprovalSecret = "";
    let detailRequestSeq = 0;

    document.getElementById("modeBadge").textContent = APPROVALS_ENABLED ? "Approvals Enabled (Out-of-Band Secret)" : "Read-Only Mode";

    function el(tag, props = {}, ...children) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === "className") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, String(v));
      }
      for (const child of children) {
        if (child != null) node.append(typeof child === "string" ? document.createTextNode(child) : child);
      }
      return node;
    }

    async function apiGet(path) {
      const res = await fetch(path, { credentials: "same-origin" });
      if (!res.ok) {
        const text = await res.text();
        let message = text || ("HTTP " + res.status);
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed.error === "string") message = parsed.error;
          else if (parsed && parsed.error && typeof parsed.error.message === "string") message = parsed.error.message;
        } catch {}
        throw new Error(message);
      }
      return res.json();
    }

    function ensureApprovalSecret() {
      if (cachedApprovalSecret) return cachedApprovalSecret;
      const entered = prompt("Paste the out-of-band Approval Secret printed in your ac ui terminal:");
      if (!entered || !entered.trim()) return "";
      cachedApprovalSecret = entered.trim();
      return cachedApprovalSecret;
    }

    async function apiPost(path, body) {
      const secret = ensureApprovalSecret();
      if (!secret) throw new Error("Approval secret required");
      const res = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-AgentCarry-Token": SESSION_TOKEN,
          "X-AgentCarry-Approval-Secret": secret
        },
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 403) cachedApprovalSecret = "";
        throw new Error(data.error || ("HTTP " + res.status));
      }
      return data;
    }

    async function loadProjects() {
      const list = document.getElementById("projectList");
      list.textContent = "Loading...";
      const data = await apiGet("/api/projects");
      list.textContent = "";
      if (!data.projects.length) {
        list.append(el("div", { className: "card mono", text: "No initialized projects found under AGENTCARRY_HOME." }));
        return;
      }
      for (const p of data.projects) {
        const card = el("div", {
          className: "card proj-item" + (p.projectId === selectedProjectId ? " active" : ""),
          onClick: () => { selectedProjectId = p.projectId; loadProjects(); loadProjectDetail(p.projectId); }
        },
          el("div", { className: "row" },
            el("strong", { text: p.slug }),
            el("span", { className: "pill " + (p.state === "ACTIVE" ? "ok" : "warn"), text: p.state })
          ),
          el("div", { className: "mono", text: p.projectId }),
          el("div", { className: "row", style: "margin-top:6px;" },
            el("span", { className: "pill", text: "tasks: " + p.taskCounts.done + "/" + p.taskCounts.total }),
            el("span", { className: "pill " + (p.proposedMemoryCount > 0 ? "warn" : ""), text: "proposed: " + p.proposedMemoryCount }),
            el("span", { className: "pill " + (p.quarantinedMemoryCount > 0 ? "err" : ""), text: "quarantined: " + p.quarantinedMemoryCount })
          )
        );
        list.append(card);
      }
      if (!selectedProjectId && data.projects.length > 0) {
        selectedProjectId = data.projects[0].projectId;
        loadProjects();
        loadProjectDetail(selectedProjectId);
      }
    }

    async function loadDoctor() {
      const box = document.getElementById("doctorBox");
      try {
        const doc = await apiGet("/api/doctor");
        box.textContent = (doc.ok ? "OK" : "ISSUES") + " | err=" + doc.errorCount + " warn=" + doc.warnCount + " info=" + doc.infoCount;
      } catch (e) {
        box.textContent = "Doctor unavailable: " + e.message;
      }
    }

    async function handlePromote(projectId, entry) {
      const previewBody = String(entry.body || "").slice(0, 200);
      const globs = Array.isArray(entry.pathGlobs) ? entry.pathGlobs : [];
      const targetTier = globs.length > 0 ? "L2_WARM" : "L1_HOT";
      const globLine = globs.length > 0 ? "\\nPaths: " + globs.join(", ") : "\\nPaths: (global L1_HOT)";
      const phrase = prompt(
        "Approve promoting proposal (" + entry.tier + " -> " + targetTier + ")\\n\\nTitle: " + entry.title +
        globLine +
        "\\nOrigin: " + entry.originWhy +
        "\\nBody: " + previewBody +
        "\\nRevision: " + entry.revision +
        "\\nHash: " + entry.contentHash.slice(0, 16) + "..." +
        "\\n\\nType exact word APPROVE to confirm:"
      );
      if (phrase !== "APPROVE") return;
      try {
        await apiPost("/api/projects/" + encodeURIComponent(projectId) + "/memory/promote", {
          entryId: entry.entryId,
          expectedRevision: entry.revision,
          expectedContentHash: entry.contentHash,
          confirmPhrase: phrase
        });
        await loadProjects();
        await loadProjectDetail(projectId);
      } catch (e) {
        alert("Promote failed: " + e.message);
      }
    }

    async function handleQuarantine(projectId, entry) {
      const reason = prompt("Reason for quarantining " + entry.entryId + ":", "Manual rollback via Web UI");
      if (!reason) return;
      const phrase = prompt("Type exact word APPROVE to quarantine " + entry.entryId + " (" + entry.title + "):");
      if (phrase !== "APPROVE") return;
      try {
        await apiPost("/api/projects/" + encodeURIComponent(projectId) + "/memory/quarantine", {
          entryId: entry.entryId,
          expectedRevision: entry.revision,
          expectedContentHash: entry.contentHash,
          reason,
          confirmPhrase: phrase
        });
        await loadProjects();
        await loadProjectDetail(projectId);
      } catch (e) {
        alert("Quarantine failed: " + e.message);
      }
    }

    function renderStatsCard(stats) {
      const box = el("div", { className: "card" });
      if (!stats) {
        box.append(el("div", { className: "mono", text: "Read-only stats unavailable for this project." }));
        return box;
      }
      const pb = stats.primeBudget;
      let pbClass = "pill";
      let pbBadge = "n/a";
      let pbDetail = "";
      if (pb.status === "ok") {
        pbClass = pb.activeHandoffDropped ? "pill err" : (pb.budgetUsagePct >= 85 || pb.prunedItemCount > 0 ? "pill warn" : "pill ok");
        pbBadge = pb.estimatedTotalTokens + "/" + pb.tokenBudget + " tok (" + pb.budgetUsagePct + "%)";
        pbDetail = "static_prefix=" + pb.estimatedStaticPrefixTokens +
          " | L1=" + pb.l1ActiveSlots + "/" + pb.l1MaxSlots + " (" + pb.l1EstimatedTokens + "/" + pb.l1MaxTokens + " tok)" +
          " | L2_stored=" + pb.l2ScopedActiveSlots + "/" + pb.l2MaxSlots + " (cap=" + pb.l2PerPrimeBudget + ", paths_not_evaluated)" +
          " | pruned=" + pb.prunedItemCount +
          (pb.activeHandoffDropped ? " | WARNING: ACTIVE HANDOFF DROPPED" : "");
      } else if (pb.status === "over_budget") {
        pbClass = "pill err";
        pbBadge = "OVER BUDGET (" + pb.requiredTokens + "/" + pb.tokenBudget + " tok)";
        pbDetail = "WARNING: PRIME COULD NOT BE COMPILED" + (pb.activeHandoffDropped ? "; ACTIVE HANDOFF NOT DELIVERED" : "") +
          " | static_prefix=" + pb.estimatedStaticPrefixTokens +
          " | L1=" + pb.l1ActiveSlots + "/" + pb.l1MaxSlots + " (" + pb.l1EstimatedTokens + "/" + pb.l1MaxTokens + " tok)";
      } else {
        pbBadge = pb.status + " (" + pb.reason + ")";
        pbDetail = "Prime budget preview is evaluated for a single live worktree scope.";
      }

      const passRateText = stats.verification.passRatePct === null ? "n/a" : (stats.verification.passRatePct + "%");
      const rejEntries = Object.entries(stats.verification.completeRejectionReasons || {});
      const rejSummary = rejEntries.length > 0 ? rejEntries.map(([k, v]) => k + "=" + v).join(", ") : "none";

      box.append(
        el("div", { className: "row" },
          el("strong", { text: "Governance Stats & Prime Budget (" + (stats.scopeMode === "all_scopes" ? "all scopes" : (stats.scope.scopeId + " · " + stats.scope.gitRef)) + (stats.windowDays ? " · events: last " + stats.windowDays + "d" : " · events: all time") + ")" }),
          el("span", { className: pbClass, text: "Prime: " + pbBadge })
        ),
        el("div", { className: "mono", style: "margin-top:6px;", text: pbDetail }),
        el("div", { className: "stat-grid" },
          el("div", { className: "stat-box" },
            el("div", { className: "stat-label", text: "Tasks (current)" }),
            el("div", { className: "stat-val", text: stats.tasks.done + "/" + stats.tasks.total + " done" }),
            el("div", { className: "mono", text: "in_prog=" + stats.tasks.inProgress + " ready=" + stats.tasks.ready + " susp=" + stats.tasks.suspended })
          ),
          el("div", { className: "stat-box" },
            el("div", { className: "stat-label", text: "Verification (events)" }),
            el("div", { className: "stat-val", text: passRateText + " (" + stats.verification.passed + "P/" + stats.verification.failed + "F)" }),
            el("div", { className: "mono", text: "done=" + stats.verification.completed + " rej=" + stats.verification.completeRejected + " (" + rejSummary + ")" })
          ),
          el("div", { className: "stat-box" },
            el("div", { className: "stat-label", text: "Memory (current) & Handoffs" }),
            el("div", { className: "stat-val", text: "L1=" + stats.memories.l1Active + " · L2=" + stats.memories.l2ScopedActive }),
            el("div", { className: "mono", text: "prop=" + stats.memories.proposed + " quar=" + stats.memories.quarantined + " hoff=" + stats.handoffs.active + " (" + stats.handoffs.savedEvents + " saved)" })
          ),
          el("div", { className: "stat-box" },
            el("div", { className: "stat-label", text: "Security & Audit (events)" }),
            el("div", { className: "stat-val", text: stats.totalAuditEvents + " events" }),
            el("div", { className: "mono", text: "secret_blk=" + stats.security.secretBlocks + " mem_quar=" + stats.security.memoryQuarantines + " trap=" + stats.security.promptInjectionQuarantines })
          )
        )
      );
      return box;
    }

    async function loadProjectDetail(projectId) {
      const detailSeq = ++detailRequestSeq;
      const pane = document.getElementById("detailPane");
      pane.textContent = "Loading...";
      const d = await apiGet("/api/projects/" + encodeURIComponent(projectId));
      if (detailSeq !== detailRequestSeq) return;
      pane.textContent = "";

      pane.append(el("div", { className: "card" },
        el("div", { className: "row" },
          el("strong", { text: d.project.slug + " (" + d.project.projectId + ")" }),
          el("span", { className: "pill " + (d.project.state === "ACTIVE" ? "ok" : "warn"), text: d.project.state + " rev=" + d.project.revision })
        ),
        el("div", { className: "mono", text: "Root: " + d.project.canonicalRootPath + " | Budget: " + d.project.tokenBudget + " tokens | Scopes: " + d.scopes.length })
      ));

      const statsHost = el("div", {});
      const scopeSelect = el("select", {});
      for (const s of d.scopes) {
        const opt = el("option", { value: s.scopeId, text: s.scopeId + " (" + s.gitRef + ")" });
        if (d.stats && d.stats.scopeMode === "current_scope" && d.stats.scope.scopeId === s.scopeId) {
          opt.selected = true;
        }
        scopeSelect.append(opt);
      }
      const allOpt = el("option", { value: "__ALL__", text: "All Scopes" });
      if (!d.stats || d.stats.scopeMode === "all_scopes") allOpt.selected = true;
      scopeSelect.append(allOpt);

      const daysSelect = el("select", {});
      for (const [val, label] of [["", "Events: All Time"], ["7", "Events: Last 7d"], ["14", "Events: Last 14d"], ["30", "Events: Last 30d"]]) {
        daysSelect.append(el("option", { value: val, text: label }));
      }

      let statsRequestSeq = 0;
      async function reloadStats() {
        const seq = ++statsRequestSeq;
        const qs = new URLSearchParams();
        if (scopeSelect.value === "__ALL__") qs.set("allScopes", "1");
        else if (scopeSelect.value) qs.set("scopeId", scopeSelect.value);
        if (daysSelect.value) qs.set("days", daysSelect.value);
        try {
          const fresh = await apiGet("/api/projects/" + encodeURIComponent(projectId) + "/stats?" + qs.toString());
          if (seq !== statsRequestSeq || detailSeq !== detailRequestSeq) return;
          statsHost.textContent = "";
          statsHost.append(renderStatsCard(fresh));
        } catch (err) {
          if (seq !== statsRequestSeq || detailSeq !== detailRequestSeq) return;
          statsHost.textContent = "";
          statsHost.append(el("div", { className: "card mono", text: "Stats error: " + err.message }));
        }
      }
      scopeSelect.addEventListener("change", reloadStats);
      daysSelect.addEventListener("change", reloadStats);

      pane.append(
        el("div", { className: "row", style: "margin-bottom:8px;" },
          el("h2", { style: "margin:0;", text: "Read-Only Governance Stats & Prime Budget" }),
          el("div", { className: "row" }, scopeSelect, daysSelect)
        ),
        statsHost
      );
      statsHost.append(renderStatsCard(d.stats));

      pane.append(el("h2", { text: "Memory Proposals & L1 Governance (" + d.memories.length + ")" }));
      if (!d.memories.length) {
        pane.append(el("div", { className: "card mono", text: "No memory entries in this project." }));
      } else {
        for (const m of d.memories) {
          const actions = el("div", { className: "row" });
          if (APPROVALS_ENABLED && m.state === "proposed") {
            actions.append(el("button", { className: "approve", text: "Approve & Promote", onClick: () => handlePromote(projectId, m) }));
          }
          if (APPROVALS_ENABLED && (m.state === "active" || m.state === "proposed")) {
            actions.append(el("button", { className: "danger", text: "Quarantine / Rollback", onClick: () => handleQuarantine(projectId, m) }));
          }
          pane.append(el("div", { className: "card" },
            el("div", { className: "row" },
              el("strong", { text: "[" + m.tier + "][" + m.state + "] " + m.title }),
              actions
            ),
            el("div", { className: "mono", text: m.entryId + " | rev=" + m.revision + " | trust=" + m.trustLevel + " | tokens=" + m.tokenCount + " | hash=" + m.contentHash.slice(0, 12) + (Array.isArray(m.pathGlobs) && m.pathGlobs.length > 0 ? " | paths=" + m.pathGlobs.join(", ") : "") }),
            el("pre", { text: m.body }),
            el("div", { className: "mono", text: "origin_why: " + m.originWhy + " | trigger: " + m.triggerCond })
          ));
        }
      }

      const lower = el("div", { className: "grid2" });
      const capCol = el("div", {}, el("h2", { text: "Hibernation Capsules (" + d.capsules.length + ")" }));
      for (const c of d.capsules.slice(0, 5)) {
        capCol.append(el("div", { className: "card" },
          el("div", { className: "row" }, el("strong", { text: c.capsuleId }), el("span", { className: "pill", text: c.state })),
          el("div", { className: "mono", text: c.gitRef + " @ " + c.gitHeadSha.slice(0, 12) + " (dirty=" + c.gitDirtyCount + ")" }),
          el("pre", { text: c.summaryText })
        ));
      }
      const auditCol = el("div", {}, el("h2", { text: "Recent Append-Only Audit Events (" + d.auditEvents.length + ")" }));
      for (const ev of d.auditEvents.slice(0, 15)) {
        auditCol.append(el("div", { className: "card mono", text: "#" + ev.seq + " [" + ev.eventType + "] " + ev.entityType + ":" + ev.entityId + " by " + ev.actorId + " @ " + ev.createdAt }));
      }
      lower.append(capCol, auditCol);
      pane.append(lower);
    }

    document.getElementById("refreshBtn").addEventListener("click", () => {
      loadProjects();
      loadDoctor();
      if (selectedProjectId) loadProjectDetail(selectedProjectId);
    });

    loadProjects();
    loadDoctor();
  </script>
</body>
</html>`;
}
