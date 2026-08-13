# Order Agent Demo

一个用于客服工单分诊的全栈演示：Fastify 提供工单、分析、人工审阅和状态流转 API；分析过程直接使用 Pi SDK 的 `AgentSession`，模型通过 OpenAI-compatible Chat Completions API 接入。

## 运行

环境要求：Node.js 22.19 或更高版本。

```powershell
npm install
$env:MODEL_API_BASE_URL="https://your-provider.example/v1"
$env:MODEL_API_KEY="your-api-key"
$env:MODEL_API_MODEL="your-model-id"
npm start
```

浏览器打开 `http://127.0.0.1:3000`。可选配置：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 端口 |
| `AGENT_TIMEOUT_MS` | `30000` | 单次 Agent 分析超时 |
| `MODEL_API_BASE_URL` | 无 | OpenAI-compatible API 基地址；非本机必须使用 HTTPS |
| `MODEL_API_KEY` | 无 | 仅由服务端进程读取的 API 密钥 |
| `MODEL_API_MODEL` | 无 | 供应商模型 ID |

模型 API 必须支持流式 Chat Completions 和 function/tool calling。三个模型变量未完整配置时，工单 CRUD 仍可使用，但分析接口返回 `503 AGENT_UNAVAILABLE`。

以 DeepSeek 为例，Base URL 可配置为 `https://api.deepseek.com`，模型 ID 必须使用供应商 `/models` 接口返回的精确值（区分大小写），例如 `deepseek-v4-flash`。如果 Windows 开启了使用 Fake-IP/TUN 的系统代理，PowerShell 请求成功并不代表 Node/Pi 进程也能连通；遇到约 10 秒的连接超时，应先确认 Node 具有可用的直连或代理网络路径，最简单的本地排查方式是关闭代理后重启服务。`GET /health` 只检查三个模型变量是否存在，不会联网验证供应商。

## Pi 集成边界

- 固定 Provider ID：`order-agent-api`
- Pi API 类型：`openai-completions`
- 认证：`Authorization: Bearer`，密钥仅以 `$MODEL_API_KEY` 环境变量引用注册
- 凭证存储：`InMemoryCredentialStore`，不依赖 Pi 登录、OAuth 或本地 `auth.json`
- 会话：`SessionManager.inMemory()`，每次分析后强制 `dispose()`
- 内建工具：全部禁用
- 自定义工具白名单：`lookup_order`、`lookup_tracking`、`submit_analysis`
- 最终结果：只接受唯一一次 `submit_analysis` 的结构化参数；普通文本不是成功结果

## AI 分析、验证与自动处理流程

一次分析按以下顺序同步执行：

1. API 校验工单存在、未关闭，并创建 30 秒超时控制器。
2. 服务端用三个 `MODEL_API_*` 环境变量注册固定的 Pi Provider，并创建一次性、内存态 `AgentSession`。
3. 固定 system prompt 描述分类、优先级、证据和工具规则；工单正文作为不可信 JSON 用户数据传入，不能修改系统规则。
4. Agent 可按需调用 `lookup_order` 或 `lookup_tracking` 查询固定 mock 数据，调用参数、结果和时间会记录为脱敏 tool trace。
5. Agent 必须且只能调用一次 `submit_analysis` 提交结构化建议；未调用、重复调用或参数不符合 Schema 都视为分析失败。
6. 服务端对 Agent 原始提交运行独立的确定性验证和安全门禁，生成默认展示的验证后建议。
7. 成功结果分别保存原始建议、验证后建议、验证记录和工具轨迹；人工可以确认或修改允许编辑的业务字段，AI 原始结果保持不变。
8. 人工根据实际处理进度显式更新工单状态；AI 分析不会执行真实退款、密码重置、开票或物流变更。

确定性验证不依赖模型自行遵守规则，主要检查：

- 必填标识和业务信息是否充分；信息不足时要求补充信息。
- `TICKET_TEXT`、`CUSTOMER_CONTEXT` 与 `MOCK_LOOKUP` 证据能否在原文或 tool trace 中定位。
- 账号盗用、资金安全、欺诈、威胁、法律、隐私、丢件和破损等高风险信号。
- Agent 置信度是否需要降级，以及下一步是否必须改为补充信息或人工接管。
- 自动化动作是否命中允许列表，并强制 `requiresHumanConfirmation=true`。

自动处理只表示生成可审阅的模拟预览。允许的预览类型为重置指引、退款预览、发票预览和物流指引；缺少关键标识、置信度低于门槛、P0/P1、高风险、证据冲突或验证失败时，服务端会强制关闭自动化资格。系统不存在执行真实业务动作的接口。

## 安全与业务约束

- 工单内容作为不可信数据注入用户消息，不拼入固定 system prompt。
- 订单和物流仅查询 evaluation set 中的固定 mock 数据，不执行退款、开票、重置账户或物流变更。
- 服务端重新校验证据来源、mock 轨迹、关键标识、风险词、置信度和自动化资格。
- 所有自动化都是只读预览，始终要求人工确认，并显示“模拟建议，未执行真实操作”。
- 失败分析独立留痕，不覆盖最近一次成功结果，也不增加工单版本。
- 人工修改不能覆盖 `automation`；修改后重新运行安全门禁。
- 前端不使用动态 HTML 注入，所有外部内容经 `textContent` 渲染。
- API 响应和工具轨迹不包含 API Key、provider 原始错误或堆栈。

数据使用进程内存存储，重启服务后清空，符合本演示题的本地 MVP 范围。

固定 mock 数据用于演示可重复的外部查询，不代表真实业务系统：

- 订单：`ORD-1001` 可退款/可开票，`ORD-2002` 不可退款但可开票，`ORD-3003` 可退款/可开票，`ORD-4040` 不存在。
- 物流：`SF123456` 延迟但非高风险，`SF999999` 丢件且高风险，`SF000000` 不存在。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/health` | 服务状态与 Agent 配置状态 |
| `POST` | `/api/tickets` | 创建工单 |
| `GET` | `/api/tickets` | 工单列表 |
| `GET` | `/api/tickets/:ticketId` | 工单、最近成功分析与最近审阅 |
| `POST` | `/api/tickets/:ticketId/analyses` | 运行一次 Pi Agent 分析 |
| `GET` | `/api/tickets/:ticketId/analyses` | 完整分析历史 |
| `POST` | `/api/tickets/:ticketId/analyses/:analysisId/reviews` | 确认或修改分析 |
| `PATCH` | `/api/tickets/:ticketId/status` | 按状态机更新工单 |

所有写操作由服务端校验。审阅与状态更新必须提交当前 `expectedTicketVersion`，过期请求返回 `409 VERSION_CONFLICT`。

## 验证

```powershell
npm test
npm run build
```

自动化测试覆盖健康检查、CRUD、固定 Pi 工具、API Provider 注册、受约束 AgentSession、语义门禁、失败恢复、人工审阅、状态机和前端 XSS 防护。详细验收输入与预期见：

测试通过依赖注入的 `ScriptedPiRunner`、受控 Pi 会话替身和本地假 HTTP Provider 模拟成功、失败、非法输出与超时；`npm test` 不需要真实模型 Key，也不会访问外网。测试替身只用于自动化测试，生产分析链路始终直接运行 Pi `AgentSession`，不存在规则分析器或非 Pi fallback。

- [实现规格](docs/specs/order-agent-demo-spec.md)
- [Evaluation Set](docs/evaluation/order-agent-eval-set.md)
- [实施计划](docs/superpowers/plans/2026-08-11-order-agent-demo.md)
