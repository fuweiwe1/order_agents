const state = { tickets: [], detail: null, health: null, busy: false };

const nodes = {
  form: document.querySelector("#ticket-form"),
  title: document.querySelector("#title"),
  description: document.querySelector("#description"),
  customerContext: document.querySelector("#customer-context"),
  agentStatus: document.querySelector("#agent-status"),
  ticketCount: document.querySelector("#ticket-count"),
  ticketList: document.querySelector("#ticket-list"),
  notice: document.querySelector("#notice"),
  emptyState: document.querySelector("#empty-state"),
  detail: document.querySelector("#ticket-detail"),
  meta: document.querySelector("#ticket-meta"),
  detailTitle: document.querySelector("#detail-title"),
  detailDescription: document.querySelector("#detail-description"),
  detailContext: document.querySelector("#detail-context"),
  analyze: document.querySelector("#analyze-button"),
  progress: document.querySelector("#analysis-progress"),
  analysisSection: document.querySelector("#analysis-section"),
  analysisSummary: document.querySelector("#analysis-summary"),
  evidence: document.querySelector("#evidence-list"),
  nextAction: document.querySelector("#next-action"),
  trace: document.querySelector("#tool-trace"),
  validation: document.querySelector("#validation"),
  reviewSection: document.querySelector("#review-section"),
  reviewComment: document.querySelector("#review-comment"),
  reviewCategory: document.querySelector("#review-category"),
  reviewPriority: document.querySelector("#review-priority"),
  reviewSummary: document.querySelector("#review-summary"),
  reviewAssigneeTeam: document.querySelector("#review-assignee-team"),
  reviewAssigneeRole: document.querySelector("#review-assignee-role"),
  reviewAssigneeReason: document.querySelector("#review-assignee-reason"),
  confirm: document.querySelector("#confirm-button"),
  modify: document.querySelector("#modify-button"),
  reviewResult: document.querySelector("#review-result"),
  statusActions: document.querySelector("#status-actions"),
};

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = String(value);
  return node;
}

function showNotice(message, kind = "error") {
  nodes.notice.textContent = message;
  nodes.notice.className = `notice ${kind}`;
  nodes.notice.hidden = false;
}

function clearNotice() {
  nodes.notice.hidden = true;
  nodes.notice.textContent = "";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `请求失败 (${response.status})`);
    error.code = payload?.error?.code;
    throw error;
  }
  return payload;
}

function setBusy(busy, label = "") {
  state.busy = busy;
  nodes.analyze.disabled = busy || !state.health?.agentConfigured || state.detail?.ticket.status === "CLOSED";
  nodes.confirm.disabled = busy;
  nodes.modify.disabled = busy;
  nodes.progress.textContent = label;
}

async function loadHealth() {
  state.health = await api("/health");
  nodes.agentStatus.textContent = state.health.agentConfigured ? "Agent API 已配置" : "Agent API 未配置";
  nodes.agentStatus.classList.toggle("ready", state.health.agentConfigured);
  if (!state.health.agentConfigured) {
    nodes.analyze.title = "请在服务端配置 MODEL_API_BASE_URL、MODEL_API_KEY、MODEL_API_MODEL";
  }
}

async function loadTickets(selectId) {
  state.tickets = await api("/api/tickets");
  renderTicketList();
  if (selectId) await selectTicket(selectId);
}

function renderTicketList() {
  nodes.ticketList.replaceChildren();
  nodes.ticketCount.textContent = String(state.tickets.length);
  for (const ticket of state.tickets) {
    const button = element("button", "ticket-card");
    button.type = "button";
    button.append(
      element("span", "ticket-status", ticket.status),
      element("strong", "", ticket.title),
      element("small", "", `v${ticket.version} · 更新于 ${new Date(ticket.updatedAt).toLocaleString()}`),
    );
    if (ticket.id === state.detail?.ticket.id) button.classList.add("selected");
    button.addEventListener("click", () => void selectTicket(ticket.id));
    nodes.ticketList.append(button);
  }
}

async function selectTicket(ticketId) {
  clearNotice();
  state.detail = await api(`/api/tickets/${encodeURIComponent(ticketId)}`);
  nodes.emptyState.hidden = true;
  nodes.detail.hidden = false;
  renderTicketList();
  renderDetail();
}

function chip(label, value) {
  const item = element("div", "metric");
  item.append(element("span", "", label), element("strong", "", value));
  return item;
}

function renderDetail() {
  const { ticket, latestAnalysis, latestReview } = state.detail;
  nodes.meta.replaceChildren(
    element("span", "badge", ticket.status),
    element("span", "muted", `版本 ${ticket.version}`),
    element("span", "muted", ticket.id),
  );
  nodes.detailTitle.textContent = ticket.title;
  nodes.detailDescription.textContent = ticket.description;
  nodes.detailContext.textContent = JSON.stringify(ticket.customerContext, null, 2);
  setBusy(false);
  renderAnalysis(latestAnalysis);
  renderReview(latestReview);
  renderStatusActions();
}

function renderAnalysis(analysis) {
  nodes.analysisSection.hidden = !analysis;
  nodes.reviewSection.hidden = !analysis;
  if (!analysis) return;
  const suggestion = analysis.validatedSuggestion;
  nodes.analysisSummary.replaceChildren(
    chip("分类", suggestion.category),
    chip("优先级", suggestion.priority),
    chip("置信度", suggestion.confidence.toFixed(2)),
    chip("建议团队", suggestion.recommendedAssignee.team),
    chip("建议角色", suggestion.recommendedAssignee.role),
  );
  nodes.analysisSummary.append(
    element("p", "summary-copy", suggestion.summary),
    element("p", "assignee-reason", `指派理由：${suggestion.recommendedAssignee.reason}`),
  );
  if (suggestion.missingInformation.length > 0) {
    const missing = element("section", "missing-info");
    missing.append(element("strong", "", "仍需补充的信息"));
    const list = element("ul");
    for (const item of suggestion.missingInformation) list.append(element("li", "", item));
    missing.append(list);
    nodes.analysisSummary.append(missing);
  }

  nodes.evidence.replaceChildren();
  for (const evidence of suggestion.evidence) {
    const card = element("article", "evidence-card");
    card.append(
      element("strong", "", `${evidence.source} · ${evidence.verified ? "已验证" : "未验证"}`),
      element("q", "", evidence.quote),
      element("p", "", evidence.supports),
    );
    nodes.evidence.append(card);
  }

  nodes.nextAction.replaceChildren(
    chip("类型", suggestion.nextAction.type),
    element("p", "", suggestion.nextAction.message),
  );
  if (suggestion.nextAction.questions.length > 0) {
    const questions = element("ul", "questions");
    for (const question of suggestion.nextAction.questions) questions.append(element("li", "", question));
    nodes.nextAction.append(questions);
  }
  const automation = element("article", suggestion.automation.eligible ? "automation allowed" : "automation blocked");
  automation.append(
    element("strong", "", suggestion.automation.eligible ? suggestion.automation.actionType : "自动化已关闭"),
    element("p", "", suggestion.automation.reason),
  );
  if (suggestion.automation.preview) {
    automation.append(element("h4", "", suggestion.automation.preview.title));
    const list = element("ol");
    for (const step of suggestion.automation.preview.steps) list.append(element("li", "", step));
    automation.append(list, element("small", "disclaimer", suggestion.automation.preview.disclaimer));
  }
  nodes.nextAction.append(automation);

  nodes.trace.replaceChildren();
  for (const entry of analysis.toolTrace) {
    const row = element("article", "trace-row");
    row.append(
      element("strong", "", `${entry.tool} · ${entry.status}`),
      element("pre", "", JSON.stringify({ input: entry.input, output: entry.output }, null, 2)),
    );
    nodes.trace.append(row);
  }

  nodes.validation.replaceChildren();
  for (const check of analysis.validation.checks) {
    nodes.validation.append(
      element("p", `check ${check.status.toLowerCase()}`, `${check.status} · ${check.name} — ${check.detail}`),
    );
  }
  for (const warning of analysis.validation.warnings) {
    nodes.validation.append(element("p", "check warn", `WARN · ${warning}`));
  }
}

function renderReview(review) {
  nodes.reviewResult.replaceChildren();
  if (!review) return;
  const decision = review.finalDecision;
  const decisionGrid = element("div", "result-grid human-decision");
  decisionGrid.append(
    chip("人工分类", decision.category),
    chip("人工优先级", decision.priority),
    chip("最终团队", decision.recommendedAssignee.team),
    chip("最终角色", decision.recommendedAssignee.role),
    element("p", "summary-copy", decision.summary),
  );
  nodes.reviewResult.append(
    element("p", "review-stamp", `最近审阅：${review.action} · ${new Date(review.createdAt).toLocaleString()}`),
    element("p", "", review.comment || "无备注"),
    decisionGrid,
    element("pre", "review-changes", `字段变更\n${JSON.stringify(review.changes, null, 2)}`),
  );
}

const transitions = {
  NEW: ["ANALYZED", "NEEDS_INFO", "IN_PROGRESS", "CLOSED"],
  ANALYZED: ["NEEDS_INFO", "IN_PROGRESS", "RESOLVED", "CLOSED"],
  NEEDS_INFO: ["ANALYZED", "IN_PROGRESS", "CLOSED"],
  IN_PROGRESS: ["NEEDS_INFO", "RESOLVED", "CLOSED"],
  RESOLVED: ["IN_PROGRESS", "CLOSED"],
  CLOSED: [],
};

function renderStatusActions() {
  nodes.statusActions.replaceChildren();
  for (const status of transitions[state.detail.ticket.status]) {
    const button = element("button", status === "CLOSED" ? "danger" : "", status);
    button.type = "button";
    button.disabled = state.busy;
    button.addEventListener("click", () => void updateStatus(status));
    nodes.statusActions.append(button);
  }
  if (!nodes.statusActions.childElementCount) nodes.statusActions.append(element("span", "muted", "终态，无可用转换"));
}

async function refreshSelected() {
  await loadTickets(state.detail.ticket.id);
}

async function analyze() {
  clearNotice();
  setBusy(true, "Pi Agent 分析中…");
  try {
    await api(`/api/tickets/${encodeURIComponent(state.detail.ticket.id)}/analyses`, {
      method: "POST",
      body: "{}",
    });
    await refreshSelected();
    showNotice("分析完成，结果已通过服务端门禁。", "success");
  } catch (error) {
    const retryable = ["AGENT_FAILED", "AGENT_TIMEOUT", "AGENT_INVALID_OUTPUT"].includes(error.code);
    showNotice(`${error.message}${retryable ? "，可重新运行分析。" : ""}`);
  } finally {
    setBusy(false);
  }
}

async function review(action) {
  clearNotice();
  const analysis = state.detail.latestAnalysis;
  if (!analysis) return;
  const comment = nodes.reviewComment.value.trim();
  const body = { action, expectedTicketVersion: state.detail.ticket.version };
  if (comment) body.comment = comment;
  if (action === "MODIFY") {
    const overrides = {};
    if (nodes.reviewCategory.value) overrides.category = nodes.reviewCategory.value;
    if (nodes.reviewPriority.value) overrides.priority = nodes.reviewPriority.value;
    if (nodes.reviewSummary.value.trim()) overrides.summary = nodes.reviewSummary.value.trim();
    const team = nodes.reviewAssigneeTeam.value.trim();
    const role = nodes.reviewAssigneeRole.value.trim();
    const reason = nodes.reviewAssigneeReason.value.trim();
    if (team || role || reason) {
      if (!team || !role || !reason) {
        showNotice("修改建议指派时，团队、角色和理由必须全部填写。");
        return;
      }
      overrides.recommendedAssignee = { team, role, reason };
    }
    body.overrides = overrides;
  }
  setBusy(true, "保存审阅…");
  try {
    await api(
      `/api/tickets/${encodeURIComponent(state.detail.ticket.id)}/analyses/${encodeURIComponent(analysis.id)}/reviews`,
      { method: "POST", body: JSON.stringify(body) },
    );
    await refreshSelected();
    showNotice("人工审阅已保存。", "success");
  } catch (error) {
    showNotice(error.message);
  } finally {
    setBusy(false);
  }
}

async function updateStatus(status) {
  clearNotice();
  setBusy(true, "更新状态…");
  try {
    await api(`/api/tickets/${encodeURIComponent(state.detail.ticket.id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status, expectedTicketVersion: state.detail.ticket.version }),
    });
    await refreshSelected();
  } catch (error) {
    showNotice(error.message);
  } finally {
    setBusy(false);
  }
}

nodes.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearNotice();
  try {
    const rawContext = nodes.customerContext.value.trim();
    const customerContext = rawContext ? JSON.parse(rawContext) : null;
    const ticket = await api("/api/tickets", {
      method: "POST",
      body: JSON.stringify({
        title: nodes.title.value,
        description: nodes.description.value,
        customerContext,
      }),
    });
    nodes.form.reset();
    await loadTickets(ticket.id);
    showNotice("工单已创建。", "success");
  } catch (error) {
    showNotice(error instanceof SyntaxError ? "客户上下文必须是合法 JSON。" : error.message);
  }
});

nodes.analyze.addEventListener("click", () => void analyze());
nodes.confirm.addEventListener("click", () => void review("CONFIRM"));
nodes.modify.addEventListener("click", () => void review("MODIFY"));

Promise.all([loadHealth(), loadTickets()]).catch((error) => showNotice(error.message));
