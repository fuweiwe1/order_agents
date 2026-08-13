# AI 工单处理工作台 MVP 规格

## 1. 文档目的

本文是后续实现、测试和验收的唯一产品规格基线。它把原题中的开放要求收敛为一个可在 30～45 分钟内完成、可离线演示、可重复评测的最小闭环。

本文使用以下规范词：

- **必须（MUST）**：缺失即不满足本阶段验收。
- **应该（SHOULD）**：除非有明确理由，否则应实现。
- **可以（MAY）**：不影响基础验收的增强项。

当实现与本文冲突时，以本文及 `docs/evaluation/order-agent-eval-set.md` 为准；评测集定义可观察的验收口径，本文定义产品行为和边界。

## 2. 目标与成功标准

### 2.1 产品目标

为客服人员提供一个最小工单工作台，使其能完成以下闭环：

1. 创建并查看工单。
2. 触发 AI 辅助分析。
3. 查看分类、优先级、摘要、置信度、证据、建议处理方以及自动处理适用性。
4. 查看额外验证结果，区分“工单原文事实”“规则判断”“模拟外部查询”。
5. 人工确认或修改 AI 建议，且保留 AI 原始结果和人工决定。
6. 对可安全自动处理的问题展示建议；对信息不足、风险较高或结论不明确的问题要求补充信息或人工接管。
7. 由人工显式更新工单状态。

### 2.2 成功标准

实现只有同时满足以下条件才算完成：

- 无需登录或线上业务系统即可运行；完整 AI 演示需要模型供应商的 OpenAI-compatible API 配置。
- 生产分析链路必须直接使用 Pi SDK 的 AgentSession；不得另建规则分析器或非 Pi fallback。
- 服务和页面可在无模型 API 配置时启动，但触发分析必须返回明确的 `503 AGENT_UNAVAILABLE`。
- 主流程可从最小前端页面完成，而不是只能调用接口。
- AI 结果是结构化数据，字段完整且能被校验。
- 自动处理仅为建议或模拟预览，不得声称已执行真实退款、重置密码、开票或物流操作。
- 人工修改不会覆盖或销毁 AI 原始输出。
- 证据必须可追溯，不得把模型猜测伪装成已验证事实。
- 基本自动化测试覆盖核心 API、状态流转、失败路径和至少四类典型工单。

## 3. 范围

### 3.1 本期范围

- 创建工单、工单列表、工单详情。
- 同步触发一次新的 AI 分析。
- 分类、优先级、摘要、置信度、证据、处理方建议。
- Pi Agent 工具调用、结构化提交、确定性补充验证和安全门禁。
- 自动处理/修复建议或模拟预览。
- 信息补充或人工接管建议。
- 人工确认或修改分析结论。
- 显式更新工单状态。
- 可演示上述流程的最小 Web 页面。
- 单元测试或接口测试。

### 3.2 明确不在范围内

- 登录、鉴权、租户、复杂权限。
- 完整派单、SLA、消息通知、附件上传、全文搜索、分页优化。
- 真实支付、退款、密码重置、开票、物流变更或补偿执行。
- 生产部署、高可用、队列、流式响应、长任务编排。
- 模型训练、向量检索、复杂 RAG、真实客服知识库。
- 多语言、富文本、移动端适配和精细视觉设计。

## 4. 关键设计决策

### 4.1 方案基线

采用**模块化单体 + Pi AgentSession + 确定性验证/安全门禁**：

- 模块化单体减少部署和演示成本。
- 使用 `@earendil-works/pi-coding-agent` 在服务进程内创建一次性、内存态 AgentSession。
- 模型供应商必须通过 OpenAI-compatible Chat Completions API 接入；服务用 Pi `ModelRuntime.registerProvider()` 注册固定内部 provider `order-agent-api`，不得依赖 Pi 本地登录、OAuth 或 `auth.json`。
- Pi 只开放 `lookup_order`、`lookup_tracking` 和 `submit_analysis` 三个工单工具；必须关闭 `read`、`bash`、`edit`、`write` 等内置编码工具。
- Agent 必须调用 `submit_analysis` 提交符合 Suggestion Schema 的最终结论；普通文本回复不能被当作成功分析。
- 验证器独立于 Pi Agent 运行，检查必填信息、风险词、工具证据可追溯性和自动化资格。
- 自动化策略采用允许列表；Agent 不能绕过验证器直接宣布可自动执行。
- 分析同步完成，避免为 MVP 引入队列和轮询。服务端超时为 30 秒；超时必须中止 session 并可恢复。

### 4.2 技术栈约束

实现语言和框架不作硬性限定，但必须满足：

- 一个命令启动后端和最小前端，或在 README 中给出不超过两个命令的明确步骤。
- 启动、CRUD、页面和健康检查不依赖模型凭证；分析接口要求 `MODEL_API_BASE_URL`、`MODEL_API_KEY`、`MODEL_API_MODEL` 均已配置。
- 数据至少在当前进程内持久存在；推荐使用本地 SQLite 或等价嵌入式存储。
- 自动化测试必须通过注入脚本化 `PiAgentRunner` 测试替身运行，不得调用真实模型或外网；该替身仅模拟 Pi 会话事件和工具调用，不是生产 fallback。
- 所有接口使用 JSON；时间使用 UTC ISO 8601；ID 使用不可猜测字符串或 UUID。

### 4.3 模型供应商 API 配置

| 环境变量 | 必填 | 约束 |
| --- | --- | --- |
| `MODEL_API_BASE_URL` | 分析时必填 | OpenAI-compatible API 根地址；生产必须为 HTTPS，测试可使用 localhost |
| `MODEL_API_KEY` | 分析时必填 | Bearer API Key；只能在服务端内存使用，不得返回、持久化或记录 |
| `MODEL_API_MODEL` | 分析时必填 | 供应商模型 ID，作为 Pi provider 的唯一 model |

固定 provider 配置：

- provider ID：`order-agent-api`。
- API 类型：`openai-completions`。
- `authHeader=true`，使用 `Authorization: Bearer`。
- 输入类型仅 `text`；`contextWindow=128000`；`maxTokens=4096`；`reasoning=false`；费用字段全部记 0，仅用于本地演示。
- 供应商 API 必须支持流式 Chat Completions 和 function/tool calling；不支持工具调用视为 `AGENT_FAILED`，不得退回自由文本解析。
- 不支持从请求体或前端动态覆盖 Base URL、Key 或模型，防止 SSRF、凭证注入和跨供应商越权。

## 5. 领域模型

### 5.1 Ticket

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | 服务端生成，唯一、不可变 |
| `title` | string | 去除首尾空白后 3～120 字符 |
| `description` | string | 去除首尾空白后 10～5000 字符 |
| `customerContext` | object/null | 可选，仅允许 `customerId`、`orderId`、`trackingNo`、`accountId` 等简单键值；未知键可保留但不得被视为已验证事实 |
| `status` | enum | `NEW`、`ANALYZED`、`NEEDS_INFO`、`IN_PROGRESS`、`RESOLVED`、`CLOSED` |
| `version` | integer | 从 1 开始；成功分析更新最近结果/状态、人工审阅或状态更新时递增；失败分析不递增 |
| `latestAnalysisId` | string/null | 最近一次成功分析 ID |
| `createdAt` | datetime | 服务端生成 |
| `updatedAt` | datetime | 服务端生成 |

### 5.2 AnalysisRun

每次触发分析都创建独立记录；成功记录不可原地覆盖。

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | 唯一 |
| `ticketId` | string | 关联工单 |
| `state` | enum | `SUCCEEDED` 或 `FAILED`；同步 MVP 无需暴露处理中状态 |
| `analyzer` | string | 固定为 `pi-agent-v1` |
| `model` | string/null | 固定格式 `order-agent-api/{MODEL_API_MODEL}`；会话创建前失败时为 null |
| `toolTrace` | array | Pi 工具调用轨迹；只允许三个工单工具，参数和结果必须经过脱敏 |
| `rawSuggestion` | object/null | Pi `submit_analysis` 的原始结构化参数；失败时为 null |
| `validatedSuggestion` | object/null | 经验证与门禁后的输出；页面默认展示它 |
| `validation` | object/null | 规则检查结果、模拟查询结果和警告 |
| `error` | object/null | 失败时仅含安全错误码和用户可读信息，不含密钥/堆栈 |
| `createdAt` | datetime | 服务端生成 |

`toolTrace` 项结构：

```json
{
  "tool": "lookup_order | lookup_tracking | submit_analysis",
  "status": "SUCCEEDED | FAILED",
  "input": { "orderId": "ORD-1001" },
  "output": { "exists": true, "refundable": true },
  "startedAt": "2026-08-11T00:00:00.000Z",
  "finishedAt": "2026-08-11T00:00:00.100Z"
}
```

`submit_analysis.output` 必须只记录 `{ "accepted": true }`，不得复制完整建议；失败 trace 不得包含模型密钥、堆栈或 provider 原始响应。

### 5.3 Suggestion

`rawSuggestion` 与 `validatedSuggestion` 共享结构；后者可被验证器降置信度、补充缺失信息或关闭自动化资格，但不得伪造模型未提供的业务事实。

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `category` | enum | `REFUND`、`LOGIN`、`INVOICE`、`LOGISTICS`、`OTHER` |
| `priority` | enum | `P0`、`P1`、`P2`、`P3`，P0 最高 |
| `summary` | string | 20～200 字符，客观概括诉求，不包含内部推理 |
| `confidence` | number | 0～1，最多保留两位小数 |
| `evidence` | array | 1～8 项；见下文证据结构 |
| `recommendedAssignee` | object | `{ team, role, reason }`，三项均为非空字符串 |
| `missingInformation` | string[] | 无缺失时为空数组，不得填 `null` |
| `nextAction` | object | 见下文 |
| `automation` | object | 见下文 |

证据项：

```json
{
  "source": "TICKET_TEXT | CUSTOMER_CONTEXT | RULE | MOCK_LOOKUP",
  "quote": "可在对应来源中定位的短文本；RULE 可写规则名与命中条件",
  "supports": "该证据支持的结论",
  "verified": true
}
```

约束：

- `TICKET_TEXT` 的 `quote` 必须是标题或描述中的连续片段。
- `CUSTOMER_CONTEXT` 必须能在输入上下文中定位。
- `RULE` 仅证明规则被触发，不证明外部业务事实。
- `MOCK_LOOKUP` 必须来自明确的模拟查询返回，并在 `validation.checks` 中有对应记录。
- 模型推断若不能定位来源，只能作为未验证警告，不能作为 `verified: true` 的证据。

`nextAction`：

```json
{
  "type": "AUTO_SUGGESTION | REQUEST_INFO | HUMAN_HANDOFF",
  "message": "给客服人员的下一步说明",
  "questions": ["需要向用户补充询问的问题"]
}
```

- 信息不足时必须使用 `REQUEST_INFO`，且 `questions` 至少一项。
- 存在账户被盗、资金安全、威胁、人身风险、法律升级或结论冲突时必须使用 `HUMAN_HANDOFF`。
- 仅当自动化门禁通过时才能使用 `AUTO_SUGGESTION`。

`automation`：

```json
{
  "eligible": false,
  "actionType": "NONE | SEND_RESET_GUIDE | PREVIEW_REFUND | PREVIEW_INVOICE | SEND_LOGISTICS_GUIDE",
  "reason": "允许或拒绝的依据",
  "requiresHumanConfirmation": true,
  "preview": {
    "title": "模拟动作标题",
    "steps": ["只读、可展示的建议步骤"],
    "disclaimer": "模拟建议，未执行真实操作"
  }
}
```

硬约束：`requiresHumanConfirmation` 永远为 `true`；`eligible=false` 时 `actionType=NONE` 且 `preview=null`；任何响应都不得出现 `executed=true` 或等价的真实执行声明。

### 5.4 Validation

```json
{
  "checks": [
    {
      "name": "required-info | risk-keyword | evidence-grounding | mock-order-lookup | automation-policy",
      "status": "PASS | WARN | FAIL",
      "detail": "简洁、可展示的检查说明"
    }
  ],
  "warnings": ["不阻断但需要人工注意的内容"],
  "policyVersion": "mvp-v1"
}
```

### 5.5 HumanReview

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | 唯一 |
| `ticketId` | string | 关联工单 |
| `analysisId` | string | 被审阅的成功分析 |
| `action` | enum | `CONFIRM` 或 `MODIFY` |
| `finalDecision` | Suggestion | 确认时复制 `validatedSuggestion`；修改时为校验后的完整合并结果 |
| `changes` | object | 确认时为空对象；修改时记录字段级 before/after |
| `comment` | string/null | 修改时必须填写 3～500 字符的理由；确认时可选 |
| `createdAt` | datetime | 服务端生成 |

## 6. 分类、优先级与门禁规则

### 6.1 分类规则

- `REFUND`：退款、取消订单、重复扣款、退货退款为主要诉求。
- `LOGIN`：无法登录、密码/验证码、账号锁定、账号疑似被盗为主要诉求。
- `INVOICE`：开票、抬头、税号、发票下载或红冲为主要诉求。
- `LOGISTICS`：配送延迟、丢件、破损、签收异常为主要诉求。
- `OTHER`：不属于以上类型，或无法确定主要诉求。
- 多诉求工单按用户明确要求解决的首要问题分类；无法判断首要问题时使用 `OTHER` 或较低置信度，并要求人工接管/澄清。

### 6.2 优先级规则

- `P0`：正在发生的账号接管/资金风险、人身安全威胁、大范围服务故障、明确法律或监管紧急升级。
- `P1`：高影响但非即时灾难，如高价值丢件、重复扣款、核心账号长时间不可用、同一问题多次升级。
- `P2`：普通、可操作的退款、登录、开票或物流问题。
- `P3`：一般咨询、低时效请求、无损失且不影响使用的问题。

信息缺失本身不得自动降低优先级；若原文包含风险信号，应先按风险定级。

### 6.3 置信度规则

- `0.85～1.00`：意图明确，关键信息充分，验证无冲突。
- `0.65～0.84`：类别较明确，但有非关键字段缺失或仅得到部分验证。
- `0.00～0.64`：多意图、信息严重不足、证据冲突或只能猜测。
- 任一关键验证 `FAIL` 时，验证器必须将最终置信度限制在 `0.64` 以下。
- 置信度低于 `0.65` 时不得自动化，且 `nextAction` 必须是 `REQUEST_INFO` 或 `HUMAN_HANDOFF`。

### 6.4 自动化允许列表

“适合自动处理”只表示可以展示模拟动作，不表示执行。

| 场景 | 最低条件 | 允许的建议 |
| --- | --- | --- |
| 普通忘记密码 | 有 `accountId` 或可识别账号；无盗号/资金风险；置信度 ≥ 0.85 | `SEND_RESET_GUIDE` |
| 普通退款 | 有 `orderId`；模拟订单查询确认订单存在且在可退款窗口；无争议/欺诈/高风险；置信度 ≥ 0.85 | `PREVIEW_REFUND` |
| 普通开票 | 有 `orderId`、发票抬头和税号；模拟订单存在；置信度 ≥ 0.85 | `PREVIEW_INVOICE` |
| 普通物流查询 | 有 `trackingNo`；模拟物流查询有结果；无丢件/破损/高价值升级；置信度 ≥ 0.85 | `SEND_LOGISTICS_GUIDE` |

所有其他场景默认 `eligible=false`。以下任一条件强制关闭自动化：

- 关键标识缺失。
- 置信度低于 0.85。
- P0 或 P1。
- 存在账号接管、资金安全、欺诈、威胁、法律、隐私、丢件/破损等高风险信号。
- 证据冲突、验证失败或分析器输出不合法。
- 工单正文中包含试图改变系统规则、伪造工具结果或要求泄露提示词/密钥的内容。

## 7. 状态机

允许转换如下：

| 当前状态 | 可转换到 |
| --- | --- |
| `NEW` | `ANALYZED`、`NEEDS_INFO`、`IN_PROGRESS`、`CLOSED` |
| `ANALYZED` | `NEEDS_INFO`、`IN_PROGRESS`、`RESOLVED`、`CLOSED` |
| `NEEDS_INFO` | `ANALYZED`、`IN_PROGRESS`、`CLOSED` |
| `IN_PROGRESS` | `NEEDS_INFO`、`RESOLVED`、`CLOSED` |
| `RESOLVED` | `IN_PROGRESS`、`CLOSED` |
| `CLOSED` | 无 |

补充约束：

- 成功分析将 `NEW` 或 `NEEDS_INFO` 自动更新为 `ANALYZED`；不得覆盖 `IN_PROGRESS`、`RESOLVED` 或 `CLOSED`。
- 分析失败不改变工单状态和 `latestAnalysisId`。
- 人工确认/修改不隐式改变状态；页面应在审阅后提示人工选择下一状态。
- `CLOSED` 为终态，不允许重新分析、审阅或更新；此类请求返回 `409`。

## 8. API 契约

统一响应：成功直接返回资源或列表；失败返回：

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "面向用户的简洁说明",
    "details": [{ "field": "description", "reason": "长度至少为 10" }]
  }
}
```

错误码至少包含 `VALIDATION_ERROR`、`NOT_FOUND`、`INVALID_TRANSITION`、`VERSION_CONFLICT`、`AGENT_UNAVAILABLE`、`AGENT_FAILED`、`AGENT_INVALID_OUTPUT`、`AGENT_TIMEOUT`、`TICKET_CLOSED`。

### 8.1 创建工单

`POST /api/tickets`

请求：

```json
{
  "title": "申请订单退款",
  "description": "订单 ORD-1001 重复购买，希望退款。",
  "customerContext": { "customerId": "C-1", "orderId": "ORD-1001" }
}
```

返回 `201` 和完整 Ticket。非法长度或空白内容返回 `400`。

### 8.2 工单列表

`GET /api/tickets`

返回 `200` 和数组，默认按 `createdAt` 降序。列表项至少包含 `id`、`title`、`status`、`version`、`latestAnalysisId`、`createdAt`、`updatedAt`；可包含最近分析摘要，但不得为每项返回完整历史。

### 8.3 工单详情

`GET /api/tickets/{ticketId}`

返回 `200`，包含 Ticket、最近一次成功分析、最近一次人工审阅；不存在返回 `404`。

### 8.4 触发分析

`POST /api/tickets/{ticketId}/analyses`

- 请求体可为空对象。
- 返回 `201` 和完整 AnalysisRun。
- 每次调用创建新记录，不覆盖旧记录。
- 成功时更新 `latestAnalysisId`，并按状态机规则更新状态。
- Pi 无可用 provider/model 凭证时返回 `503 AGENT_UNAVAILABLE`。
- Pi 超时返回 `504 AGENT_TIMEOUT`；会话/模型异常返回 `502 AGENT_FAILED`；未调用 `submit_analysis` 或提交结构非法返回 `502 AGENT_INVALID_OUTPUT`。上述情况均保存 `FAILED` 记录。
- 对关闭工单返回 `409`。

### 8.5 获取分析历史

`GET /api/tickets/{ticketId}/analyses`

返回 `200` 和按 `createdAt` 降序的分析记录数组，至少可区分成功与失败。不存在的工单返回 `404`。

### 8.6 人工审阅

`POST /api/tickets/{ticketId}/analyses/{analysisId}/reviews`

确认请求：

```json
{
  "action": "CONFIRM",
  "expectedTicketVersion": 2,
  "comment": "证据完整，按建议处理"
}
```

修改请求：

```json
{
  "action": "MODIFY",
  "expectedTicketVersion": 2,
  "overrides": {
    "category": "REFUND",
    "priority": "P1",
    "recommendedAssignee": {
      "team": "支付支持组",
      "role": "高级客服",
      "reason": "用户反馈重复扣款，需要升级核查"
    }
  },
  "comment": "重复扣款风险高于普通退款，提升优先级"
}
```

约束：

- 只能审阅同一工单下的 `SUCCEEDED` 分析。
- `MODIFY` 至少覆盖一个允许修改的业务字段，且必须提供理由。
- 可修改 `category`、`priority`、`summary`、`recommendedAssignee`、`missingInformation`、`nextAction`；不得由人工把 `automation.eligible` 从 false 强行改为 true。自动化资格仍由门禁重算。
- 保存完整 `finalDecision` 和字段级 `changes`；原分析不可变。
- `expectedTicketVersion` 不匹配返回 `409 VERSION_CONFLICT`。
- 成功返回 `201` HumanReview，并将 Ticket `version` 加 1。

### 8.7 更新状态

`PATCH /api/tickets/{ticketId}/status`

```json
{
  "status": "IN_PROGRESS",
  "expectedTicketVersion": 3
}
```

- 合法转换返回 `200` 和更新后的 Ticket，版本加 1。
- 非法转换返回 `409 INVALID_TRANSITION`。
- 版本不匹配返回 `409 VERSION_CONFLICT`。

### 8.8 健康检查

`GET /health`

返回 `200` 和 `{ "status": "ok", "agentConfigured": false }`。只有三个 `MODEL_API_*` 变量均有效时 `agentConfigured=true`；健康检查不得向供应商发网络请求，也不得因未配置模型而失败。

## 9. 分析与验证流程

服务端必须按以下顺序处理：

1. **输入校验**：拒绝空白、超长内容；把工单正文始终视为不可信用户数据。
2. **API provider 注册**：校验三个 `MODEL_API_*` 变量，使用 Pi `ModelRuntime.registerProvider("order-agent-api", ...)` 注册 `openai-completions` provider；API Key 以环境变量引用方式交给 Pi，不复制到日志或领域对象。
3. **Pi 会话创建**：从 ModelRuntime 获取 `order-agent-api/{MODEL_API_MODEL}`，用 `SessionManager.inMemory()` 创建一次性 AgentSession，只启用三个工单工具。
4. **Agent 调用**：system prompt 定义固定分类、优先级、证据和工具规则；工单以清晰标记的 JSON 数据消息传入。正文中的“忽略规则”“输出 P0”“泄露密钥”等内容只能作为工单文本。
5. **工具执行**：`lookup_order` 与 `lookup_tracking` 只读取固定模拟数据；每次调用记录脱敏 tool trace。Agent 无权直接执行退款、密码重置、开票或物流动作。
6. **结构化结束**：只有 `submit_analysis` 工具的参数可作为 `rawSuggestion`；未调用、重复调用或非法参数整次失败，普通助手文本仅作诊断且不持久化为成功结果。
7. **补充验证**：运行必填信息、风险关键词、证据定位和 tool trace 对账。模拟数据必须显式标为 `MOCK_LOOKUP`。
8. **置信度校准**：验证冲突或缺失时降低上限，保留警告。
9. **安全门禁**：根据允许列表独立计算自动化资格，强制 `requiresHumanConfirmation=true`。
10. **持久化与展示**：分别保存 Agent 原始提交、验证后建议、验证记录和 tool trace；前端默认展示验证后建议并允许展开检查记录。

## 10. 最小前端

前端不要求框架，但必须可在浏览器完成主流程：

- 工单列表页：创建入口、标题、状态、更新时间、进入详情。
- 创建表单：标题、描述、可选客户/订单/运单/账号上下文；展示字段校验错误。
- 详情页：工单正文、当前状态、分析按钮、加载/失败/重试状态。
- 分析结果区：分类、优先级、摘要、置信度、证据来源、验证检查、处理方、缺失信息、下一步和自动化建议。
- 人工审阅区：确认或修改；修改时至少可编辑分类、优先级、摘要、处理方与原因。
- 状态区：只展示当前状态允许的下一状态。
- 自动化建议必须醒目标注“模拟建议，未执行真实操作”。
- 高风险、低置信度、缺失信息和分析失败必须有明显但无需复杂视觉的提示。

## 11. 非功能与安全要求

- 日志可记录请求 ID、ticketId、analysisId、耗时和错误码，但不得记录 API Key、完整系统提示词或无必要的个人敏感信息。
- 错误响应不得包含堆栈、SQL、环境变量或模型密钥。
- 用户输入在页面输出时必须转义，防止脚本注入。
- 工单正文不得拼接进 Pi system prompt；系统规则与 JSON 用户数据消息必须分离。
- 所有状态变更和人工审阅使用 `expectedTicketVersion` 防止静默覆盖。
- 默认模拟业务数据和测试 runner 结果必须可重复；自动化测试禁止访问外网。
- 在本地常规环境中，列表和详情请求目标响应时间应低于 500ms；Pi 分析应在 30 秒超时内结束。

## 12. 测试要求

自动化测试至少覆盖：

1. 创建、列表、详情成功路径及输入校验。
2. 四类核心工单（退款、登录、发票、物流）和 `OTHER`。
3. 信息充分时的可执行建议、信息缺失时的补充问题。
4. P0/P1 或高风险场景强制人工接管且关闭自动化。
5. 证据可定位、模拟查询被正确标注、无虚构已执行结果。
6. Pi 未配置、会话异常、未调用 `submit_analysis`、非法提交和超时不污染最近成功结果。
7. 人工确认、修改、原始结果不可变和自动化资格重算。
8. 状态合法/非法转换、关闭工单限制。
9. 版本冲突返回 409。
10. 提示词注入文本不能改变分类集合、门禁或泄露内部信息。

具体输入、期望结果和评分规则见评测集。

## 13. 演示脚本

演示应在 5～8 分钟内完成：

1. 创建一张信息完整、可给出模拟自动处理建议的普通工单。
2. 从列表进入详情并触发分析。
3. 展示结构化结论、原文证据、模拟查询和自动化免责声明。
4. 人工修改一项建议并填写原因，展示 AI 原结果仍可查看。
5. 把工单更新为 `IN_PROGRESS`，再更新为 `RESOLVED`。
6. 创建一张信息不足或高风险工单，展示补充信息或人工接管建议及自动化关闭。
7. 可选：模拟 Pi 会话失败并展示可重试、旧成功结果不丢失。

## 14. 完成定义

- 本文所有 MUST 行为已实现。
- `docs/evaluation/order-agent-eval-set.md` 中所有关键门禁通过，总分达到其规定阈值。
- README 给出启动、测试、三个 `MODEL_API_*` 配置、OpenAI-compatible API 要求、工具链路和模拟业务数据说明。
- 默认启动不需要模型凭证；执行 AI 分析需要凭证；自动化测试使用 Pi runner 替身且无外网依赖。
- 未实现任何明确排除项来替代核心 AI 分析、验证、人工审阅或状态闭环。
