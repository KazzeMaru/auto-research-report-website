# 反馈模型评估与小马模型检索

本地候选，尚未交付 fork。模型凭据仅置于服务端私密配置。

## 共用连接

两项功能复用 `OpenAICompatibleAnswerLLMClient`，配置为
`WORKBENCH_ANSWER_LLM_API_KEY`、`WORKBENCH_ANSWER_LLM_BASE_URL`、
`WORKBENCH_ANSWER_LLM_MODEL`、`WORKBENCH_ANSWER_LLM_TIMEOUT_SECONDS`。
已核验 Go 路径为 `https://opencode.ai/inference/go/openai/v1`；适配器自动发送
匿名 `x-opencode-session` 并要求 Go 用量回执。普通按量接口与 Go 套餐是不同计费路径，
不得静默从套餐切换为按量付费。支持的两个用户指定模型为 `deepseek-v4.1-flash`、
`glm-5.3`。2026-12-08 查阅 [Go 隐私说明](https://opencode.ai/docs/console/go/#privacy)
和 [模型价格](https://opencode.ai/docs/console/models/#pricing) 后补齐 GLM 白名单。
保留严格端点、数据保留策略及有界输出检查；不允许模型任意 SQL 或直接访问整库。

小马沿用现有 `auto_retrieval`：模型扩展关键词 → 后端按本人权限执行检索工具 →
模型依据当前有效证据组织回答 → 流式返回来源及用量。不配置模型时的规则回退不算模型验收。

## 反馈评估 API

只有现有配置的、可写的反馈审核人员可调用，沿用登录、CSRF、只读账号和维护保护。

- `POST /api/feedback/v1/review/items/{id}/ai-evaluation?expectedDecisionVersion=0`
  请求头 `Idempotency-Key`，请求体 `{"expectedRevision":1}`。
  支持尚未人工审核的反馈，不将其自动采纳。
- `POST /api/feedback/v1/review/batches/{uuid}/ai-evaluation`
  请求头 `Idempotency-Key`。只允许整个冻结批次仍然有效，不静默丢弃失效条目。

服务端读取固定原文、评价、原因、说明及修订/审核版本；不传用户身份或内部审核备注。
数据以 user 消息提供，system 消息明确反馈与原文不是可执行指令。
发送前和返回前重新检查权限、反馈状态/修订及固定来源。返回 JSON 严格验证字段、
反馈 ID 集合及原文引用；不足证据必须标注，定性成本不是实际工时测量。

反馈请求启用 JSON 输出模式并单独限制最多4096输出token，收到后仍执行严格字段与引用校验。

响应 `status=suggested`，包含 materialSha256、policyVersion、model、usage、materials、
items。每项给出 verdict、rationale、evidenceQuote、impact、cost、component、
proposedChange、validationPlan。`requiresHumanApproval=true` 恒成立。
不会写入人工审核结论，也不会修改原文、生成策略或发布内容。

复用现有全站 SiteBudget 的事务锁和持久化调用账本。先预留，再发送，收到权威用量后结算；
不能确认是否发送/消费的请求保留预留，禁止自动重复扣费。重复使用 Idempotency-Key 时，
若成功结果已持久化，返回经权限和原文重验后的原结果，不重复调用模型；若在途、失败或崩溃在保存前，返回
409 evaluation_already_requested，不把未知结果自动重发。已成功 key 更换材料返回409 idempotency_conflict。
输入过大在付费调用前拒绝；每次最多 50 条，超过模型请求上限需要按材料拆分。

## 当前边界与下一阶段

本阶段实现实际模型评估及审核 API，不等于反馈闭环已完整交付。
评估建议已在既有质量库持久化，可通过 `GET /api/feedback/v1/review/ai-evaluation`
携带原 `Idempotency-Key` 恢复。只允许原请求审核人读取，重新核验当前权限及固定原文；
模型暂未配置也可恢复有效结果。反馈编辑、撤回、删除、人工审核变化及恢复时的撤销重放
会清除整个相关评估（包括批次中的其他条目），不继续提供失效建议。原文失效拒绝读取。
这里保存的是 suggested 建议，不是已生成或已批准的内容候选。

质量库由schema3迁移至4。上线前备份，旧服务不应与新版本同时打开该库；
回退需恢复对应数据库备份并保留独立撤销日志，不能仅回退源码。
周/双周未审核预评估已接入默认关闭的应用调度宿主与持久队列，配置及恢复边界见CYCLES.md；当前本地验收配置尚未启用真实周期执行。
后续继续生成库 ArtifactRef 对接、候选生成、独立评测、
人工审批后发布回执和回滚。不得把 suggested 或 accepted 映射成 published。

真实模型慢响应或断流可能留下既有运行时的 sent_unknown；必须保留实际负债，
不能以清零预算冒充恢复。验收需分别记录供应商连通、完整回答和业务闭环状态。

## 慢流与执行恢复

回答保留首片段即时展示，随后按128字符或0.5秒合并小片段；每次实际输出前重新核验来源。计时不包含下游事件持久化耗时，减少挂载文件系统逐token刷盘导致的超时。最终用量仍按供应商权威回执结算。

执行结束与费用结算分开：只有私人会话的已完成/失败/取消终态，或持久化删除证明，才写入控制库既有运行元数据的 agent_execution_finished 标记。并发名额不再计算这些已结束执行；原turn/call及财务预留保持不变，不能重新启动该执行。这样未知费用不会被清零，也不会无限占用唯一执行名额。

GLM的反馈结构化请求使用 reasoning_effort=low；其默认推理在实际测试中耗尽4096输出token仍未产生正文。不能通过关闭校验接受空建议，也不把推理token当作最终答案。参考 https://github.com/anomalyco/opencode/blob/dev/packages/ai/README.md 的Z.AI兼容说明。
