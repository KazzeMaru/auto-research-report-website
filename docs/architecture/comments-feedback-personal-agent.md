# 评论反馈与 AI 辅助查询实现方案

设计范围：技术专题、研究查询结果和研报阅读中的私人评论、内容质量反馈，以及小马对本人记录的查询。评论仅本人可见；正负反馈均附带对应原文；反馈按周期处理。

源码基线于 2026-12-01 核对：Website 为 `8c281205c4c1d2ccefbb6054d230c77f6146c0d0`，生成仓库为 `f8689a009200b5cc296d97980f00f12d506b5acc`。Website 的 producer-lock 仍固定 `0fdf0d94b6e70a2d672dd883ca0b0ee8c83a5936`。这些是源码版本，不代表已核实的线上部署版本。以下新增接口与表结构均为待实现设计。

## 0 评审范围与现有 Agent 工作的衔接

本 PR 提交产品交互与数据处理提案，不修改运行代码、数据库或部署。下文接口及 wb_comments 等表名是基于 main 的逻辑设计，尚未冻结，不应据此平行创建第二套 Notes 或 Agent 存储。

仓库另有正在评审的 [PR #112](https://github.com/intellistream/auto-research-report-website/pull/112)，其中提供 Personal Agent v5 补充契约、划词笔记契约和存储原语。下列差异应在实现前收敛；#112 的内容不作为 main 已有能力描述：

| 本文设计点 | 与 PR #112 的衔接要求 |
| --- | --- |
| 私人正文按 owner 隔离 | 若采用 #112，应落入每用户 agent_kb.sqlite3；workbench.sqlite3 仅存控制数据，不把评论或 Agent 正文加入控制库 |
| 评论 CRUD 的拟议路径 | 优先适配其 /api/notes/v1/items 与 highlight_notes；评论为私人笔记的一种产品呈现，避免双写两套评论事实 |
| 固定版本和句子选区 | 站内 Notes target 的版本与句子范围表达需要补充对齐；不可直接向严格 Schema 塞入本文自定义字段 |
| 小马会话和预算 | 复用其私有 agent_sessions/turns/messages 与控制面 usage/outbox；本文 wb_agent_* 仅表示逻辑职责 |
| 检索策略 | 若采用其 DecisionRAG 决策，执行 owner 隔离的本地 FTS5 并行召回、provider 隐私门禁及既定降级；本文词法首期方案仅适用于 main 基线 |
| 跨库写入 | 原子事务仅覆盖同一数据库；控制面意图与私人数据面通过持久 outbox、幂等 ID 和对账状态机衔接，不能声称跨库原子提交 |
| 来源期限与删除 | 按最终采用的 retention_class 契约处理；自然到期与主动删除分别执行，主动删除应清理来源依赖的私人派生数据 |
| 请求体大小 | Notes 契约的 128 KiB 单条与 1 MiB 批次上限尚需与 Website 当前 16 KiB 外层限制协调，不能以 Mock 接受请求等同线上已支持 |

质量反馈与私人评论有不同的数据使用目的。只有用户明确提交的评价、原文和说明进入质量处理域，不从个人知识库批量提取私人评论。反馈存储位置、质量处理访问权限及跨域删除传播应单独冻结，不借 Notes 读取权扩大访问范围。

PR #112 的补充契约与 Notes README 对“永久删除的 note ID 是否可由更高版本恢复”存在需要核对的文字差异：前者禁止原 ID 恢复，后者列出更高版本恢复场景。联调前需由契约维护者统一；本文不依赖复活被删除 ID，重新创建使用新身份。

## 1 系统接入位置

已有 Website 数据库负责身份、任务、报告目录与归属，报告 JSON、HTML、PDF 通过 artifact 元数据关联私人文件。公共日报和技术专题还有静态版本化数据。因此，网页中的一句话并不一定对应现成的数据库行。

| 仓库已有结构 | 作用 | 设计中的复用方式 |
| --- | --- | --- |
| wb_auth_members 与 wb_auth_sessions | 身份、会话、账号状态 | 所有记录使用内部 user_id，不使用 GitHub 名称作主键 |
| wb_research_studies 与 wb_research_jobs | 研究项目、生成请求与进度 | 保留研究上下文，帮助追溯生成任务 |
| wb_research_reports | 报告身份、版本、归属、在线期限和删除状态 | 私人原文授权的依据 |
| wb_research_artifacts | 文件格式、位置、哈希和状态 | 读取可信 JSON，正文继续使用现有存储 |
| wb_research_conversations | 组织研究生成任务 | 可关联小马查询上下文，不充当小马消息表 |

```mermaid
flowchart LR
    U[阅读器与小马] --> W[Website API]
    W --> A[身份与来源授权]
    W --> D[评论 反馈 Agent 业务表]
    A --> S[统一原文解析服务]
    S --> P[公开版本化数据]
    S --> R[私人报告目录与文件]
    W --> M[受限模型调用]
    D --> B[周期反馈处理任务]
    B --> E[生成策略候选与评测]
```

仅针对当前 main 的最小实现，可以按 owner_user_id 隔离业务记录；若采用 PR #112，则使用其每用户私有数据库方案，私人正文不进入控制库。个人评论、聊天正文不会进入全站共享检索库；质量处理只接收用户明确提交的反馈材料。

## 2 三项功能共用的原文定位

新增 SourceResolver，将不同来源投影成统一、可核验的文本块。它负责授权与解析，不能接受浏览器提供的任意文件路径。

| 来源 | 解析方式 | 改造位置 |
| --- | --- | --- |
| 日报 | 固定版本 JSON 的 section、entry、paragraph | DailyReportReader 的段落渲染加入标识 |
| 技术专题 | 版本化 sections/paragraphs；代码内文案由构建过程输出文本清单 | 专题组件与构建脚本使用同一份文本投影 |
| 私人研究报告 | 从报告目录授权后读取 JSON artifact | 新增 React 批注视图，保留现有 HTML 预览隔离 |

现有私人报告 HTML 在受限制的 iframe 中展示。直接让父页面抓取选区不适合该结构；建议通过授权 JSON 建立可批注视图，不通过放宽 sandbox 实现。

每个文本块返回以下定位信息：

```json
{
  "sourceRef": "opaque-source-reference",
  "revision": "immutable-revision",
  "projectionVersion": "text-v1",
  "blockId": "section-3/entry-2/paragraph-1",
  "text": "供用户阅读与选取的规范文本",
  "textHash": "sha256-of-canonical-text"
}
```

blockId 在固定版本内唯一。首版允许由结构路径生成，但不能把数组下标当作跨版本稳定身份。后台对 sourceRef 解析真实报告和 study/job 上下文，复用普通用户的授权读取路径。

前端用 Selection/Range 获取选区，转换为规范文本中的 start/end；链接与加粗拆出的多个 DOM 文本节点需要累加偏移。前后端明确使用 Unicode 码点、左闭右开区间，前端不能直接将 DOM 的 UTF-16 偏移原样传给 Python。空白与换行规范通过 projectionVersion 固定。首版支持单段内任意句子和整段；跨段选区提示分别提交，后续再扩展多段锚点。

后端验证 `text[start:end] == exact`，同时核对段落哈希。成功后生成 anchor。新版本不会覆盖旧 anchor，也不会仅凭相似文字自动把批注挂到新版。找不到原版时显示“原文版本不可用”，保留本人评论。

## 3 评论功能

### 用户界面

```text
选中一句或一段 → [评论] [反馈]

评论侧栏
引用原文：……
我的评论：这里是否需要补充适用条件？
[保存]

保存后：正文高亮／我的评论列表／编辑／删除／定位原文
```

页面计数只计算本人评论。评论没有共享、回复或他人评论列表；管理员也不通过质量后台查看私人评论。

### 提交与数据传输

建议首次保存采用一个业务请求：前端提交选区与评论，后端完成来源验证，然后在同一个短事务中创建或复用 anchor、保存评论和写索引事件。避免前端必须先创建孤立 anchor，再提交评论。编辑时使用已有 commentId。

```mermaid
sequenceDiagram
    participant F as 阅读器
    participant W as 评论 API
    participant S as 原文服务
    participant D as Website 数据库
    F->>W: sourceRef、revision、block、选区、评论
    W->>S: 按当前用户读取固定版本
    S-->>W: 可信原文与版本身份
    W->>W: 校验文字和偏移
    W->>D: 重验授权，事务保存 anchor、comment、event
    D-->>W: 提交成功
    W-->>F: 201 commentId、anchorId、rowVersion
```

读取文件不持有 SQLite 写锁。最终写入前再验证账号、来源可读性与删除事实。重复请求使用 Idempotency-Key 返回原评论；只有事务成功，前端才显示已保存。

| 拟新增表 | 核心字段与约束 |
| --- | --- |
| wb_content_refs | source_kind、source_id、revision、projection_version、artifact_hash |
| wb_annotation_anchors | owner、ref、block、start/end、selected_text、text_hash |
| wb_comments | owner、anchor_id、body、row_version、created/updated/deleted_at |
| wb_interaction_events | 单调 sequence、owner、对象 ID、版本、事件类型 |

同一用户、来源版本和规范选区可以复用同一 anchor；同一 anchor 下允许多条个人评论。评论与 anchor 必须同时校验 owner，可用复合外键加强约束。

| 拟新增接口 | 主要输入 | 主要输出 |
| --- | --- | --- |
| POST /api/comments | target、body、幂等键 | commentId、anchorId、rowVersion |
| GET /api/comments | sourceRef、关键词、cursor 等 | 本人评论分页 |
| PATCH /api/comments/{id} | body、expectedVersion | 新版本；冲突返回 409 |
| DELETE /api/comments/{id} | 本人评论 ID | 删除回执 |
| GET /api/annotations/{anchorId}/resolve | anchorId | 当前授权的来源、固定版本与高亮位置 |

owner 从会话注入，前端无权指定。跨用户读取返回统一 not_found；私人响应 no-store。删除评论时立即拒读，并通过事件清理搜索投影及相关 AI 引用。来源到期后，用户自己的评论正文可保留，附带原文受来源期限限制。

## 4 反馈功能

### 一个入口和两类评价

```text
[反馈]
  ├─ 正向：有帮助／解释清楚／证据充分
  └─ 负向：事实错误／缺少条件／引用不符／难以理解

自动附带原文：[选中文字及所在段落]
补充说明：[可选；负向建议填写]
[提交] → 已收到，可在我的反馈中查看进度
```

正向和负向都附原文。界面在提交前展示原文，后台从固定版本核验并保存不可变快照。不能把浏览器提交的文字直接当可信原文，也不能等周度评估时再读取最新网页替代历史原文。

### 数据包与事务

普通提交示例，字段为拟定契约：

```json
{
  "target": {
    "sourceRef": "source-123",
    "revision": "revision-abc",
    "projectionVersion": "text-v1",
    "blockId": "section-3/entry-2/paragraph-1",
    "start": 0,
    "end": 7,
    "exact": "该方案总是更快"
  },
  "rating": "negative",
  "reasonCodes": ["missing_conditions"],
  "note": "原始实验只覆盖了特定批大小，应补充适用条件。",
  "sourceSnapshot": {
    "selectedText": "该方案总是更快",
    "paragraphText": "该方案总是更快。"
  }
}
```

这里 start/end 按规范文本码点计数并采用左闭右开区间，后端需逐字验证选区与固定原文一致。

服务端将已验证选区、完整段落、版本、哈希和捕获时间存入 snapshot，并与评价绑定。首次提交时，anchor、snapshot、feedback revision 与事件在同一事务成立；任一失败均不返回完整反馈已收到。

Website 当前外层请求上限为 16 KiB，研究路由另有 8 KiB 解析预算。新反馈路由需单独定义输入限制，不能照搬研究请求解析器后忽略限制。长段落通过固定版本、段落和偏移在服务端捕获全文；如采用预捕获 sourceSnapshotId，必须绑定本人、版本和选区，未提交的快照按 TTL 清理。最终反馈仍完整附带原文，不能静默截断。

| 拟新增表 | 用途 |
| --- | --- |
| wb_feedback | 本人当前评价、anchor、当前 revision；owner+anchor 唯一 |
| wb_feedback_revisions | 每次提交、编辑和撤销的不可变版本及 snapshot 关联 |
| wb_feedback_snapshots | 选中文字、段落原文、版本、哈希、来源依赖 |
| wb_feedback_batches / batch_items | 周期、截止事件序号、纳入的确切反馈版本 |
| wb_feedback_cases / assessments | 聚合问题、证据核查、归因、成本与处理结论 |
| wb_improvement_candidates / evaluations / releases | 修改候选、回归结果、发布和回滚关系 |

不可变 revisions 解决“评估开始后用户改了评价”的问题：本批仍知道评估了哪个版本；新版本进入下一批或触发重评。发布前必须重查撤销与来源权限，冻结批次不等于获得永久读取权。

### 周期处理与生成改进

你的周期处理思路可落实为三个不同节奏：即时保存并回执；每周或每两周离线评估；通过评测的候选在低峰窗口发布。日常分析无需停止网站阅读，也不需要因收到反馈立即修改线上数据库内容。

```mermaid
flowchart TD
    A[反馈与原文入库] --> B[按截止序号冻结批次]
    B --> C[去重 分类 绑定生成版本]
    C --> D[对照 PR 或论文证据核查]
    D --> E{证据结论}
    E -->|不足| F[补查或等待材料]
    E -->|不成立| G[记录理由]
    E -->|个人偏好| H[个性化候选]
    E -->|成立| I[根因归属与成本评估]
    I --> J[旧内容修订候选]
    I --> K[生成流程修改候选]
    J --> L[独立审核与回归]
    K --> L
    L -->|通过| M[低峰发布 新版本与回滚点]
    L -->|失败| N[保留基线 继续修订]
```

AI 的输入至少包含反馈说明、当时网页原文、相关 PR/论文证据、生成版本和可取得的运行记录。网页原文证明用户看到了什么；论文或 PR 才用于判断技术结论是否有依据。个人评论不会被默认并入反馈处理。

| 反馈表现 | 需要查明的原因 | 可能修改的位置 | 验证方法 |
| --- | --- | --- | --- |
| 重要材料缺失 | 没检索到，或被筛掉 | 取材计划、检索词、相关性筛选 | 固定材料集合上的召回与无关材料比例 |
| 结论缺适用条件 | 证据未送入模型，或写作遗漏 | 证据选择、分析输入、写作提示 | 条件覆盖与证据支持检查 |
| 正文与引用不符 | 引用绑定或推断错误 | 引用校验、独立审查、定向修订 | 逐项主张与来源的一致性 |
| 正确内容压缩后失真 | 最终摘要丢掉限制 | 归纳与导出前核对 | 最终展示文本与证据复核 |
| 写得清楚且有帮助 | 可复用表达，也可能只是偏好 | 经核验的写作样例或个人偏好 | 事实正确性和独立样例上的可读性 |

生成仓库的日报已有“取材归档 → 分析拆卡 → 逐卡审查 → 定向补查/修订 → 保存 → 写作与原文核对 → 导出”。用户反馈属于跨次生成的外部改进流程。不要把反馈文本不断追加进总提示词；应把核实的问题映射到相应步骤，并产出有版本的规则、提示或代码候选。

例如，“总是更快”被证据证明仅在某种批大小下成立：先修订旧段落；再检查限制条件是在哪一步丢失；随后增加该步骤的条件保留规则，加入这一案例与未参与调参的其他案例做回归。只修正文案，不能声称后续生成机制已改善。

合理性、重要性与成本分别记录。成本包括核查调用量、开发工作量、未来每份报告的增量 token/时延，以及回滚难度。高成本但成立的问题进入排期；证据不足的问题进入补查。首期 AI 负责建议和候选，维护人员审核评测结果与发布范围。

生成仓库已有 FeedbackBatch、ChangeCandidate、EvaluationResult、PromotionInput 等契约，但源码明确自动评估与部署仍属后续里程碑。发布时既要绑定候选和独立评测，还要核对当前基线与 producer-lock，不能默认生成仓库 main 已自动进入 Website 运行环境。

| 拟新增接口 | 行为 |
| --- | --- |
| POST /api/feedback | 提交 target、评价及原文，返回 feedbackId、snapshotId、version |
| PATCH /api/feedback/{id} | expectedVersion 条件更新并新增不可变 revision |
| DELETE /api/feedback/{id} | 撤销并记录事件，触发批次依赖复查 |
| GET /api/me/feedback | 查询本人评价与状态 |
| GET /api/me/feedback/{id} | 返回本人原文快照、处理说明及修订关联 |

同一 owner+anchor 的并发新建受唯一约束控制：幂等重试返回原记录；另一个新建请求返回已有反馈身份，由客户端明确执行编辑。不要悄悄覆盖另一页面刚提交的评价。

用户状态分三组：处理进度 received/assessing/needs_evidence/accepted/not_adopted；历史修订状态 pending/released/not_applicable；未来生成改进状态 pending/evaluating/released/not_applicable。评价“合理”不等于“已修复”，预计评估时间也不是修复承诺。

## 5 小马 AI 辅助查询

### 功能呈现

```text
小马助手                         范围：我的记录
用户：找一下我对 KV Cache 适用条件提出过的意见。

助手：找到相关记录，可按时间或来源继续筛选。
[我的评论] 评论内容 · 来源标题 · 原文片段 · 定位原文
[我的反馈] 问题说明 · 处理状态 · 查看详情

用户：哪些已经完成修改？
助手：按后台修订记录返回结果，并引用对应反馈。
```

已有小马组件可复用浮窗、输入框、拖动和停止操作。现有聊天请求不等于已经接入个人数据库；新增查询必须经过 Website 的身份和数据权限检查。

### AI 如何调用数据库

模型调用有边界的工具，真正的 SQL 由 Website 代码执行。工具参数不包含可自由指定的 owner，owner 从当前会话注入。用户文字、原文和检索结果都是待处理数据，不能作为改变工具权限的指令。

| 工具 | 可接受参数 | 后台数据来源 |
| --- | --- | --- |
| search_my_comments | query、时间范围、来源类型、limit/cursor | 本人有效评论及检索索引 |
| get_my_comment | commentId | 本人评论与当前可读原文 |
| list_my_feedback | 时间、原因、处理状态、limit/cursor | 本人反馈及案例状态 |
| get_authorized_source_excerpt | 已授权 anchorId | SourceResolver |

```mermaid
sequenceDiagram
    participant F as 小马前端
    participant W as Agent API
    participant Q as 受限检索工具
    participant D as Website 数据库
    participant M as 模型服务
    F->>W: 问题、sessionId、幂等键
    W->>D: 验证身份并预留本轮预算
    W->>Q: 解析查询意图，注入本人身份
    Q->>D: owner 过滤后的查询
    D-->>Q: 本人记录、版本和处理状态
    Q-->>W: 授权结果与有效引用 ID
    W->>M: 问题及有限证据包
    M-->>W: 回答与引用
    W->>W: 核验引用及当前权限
    W-->>F: 回答、记录卡片和定位入口
```

“有多少条”由 SQL 精确统计；“是否已修复”由发布记录确定；“概括我关心的问题”才需要模型归纳。无匹配结果时提示调整范围，不能用模型推测用户以前写过什么。

首期使用本人范围的关键词检索与时间/来源过滤，验证中文和技术缩写的分词效果。索引通过事务事件异步更新，每条命中回表验证 owner、版本、删除与来源状态。向量检索是否需要，应通过实际查询集比较召回效果后决定。

### API 与数据管理

| 拟新增接口 | 前后端交互 |
| --- | --- |
| POST /api/agent/sessions | 创建本人小马会话 |
| POST /api/agent/sessions/{id}/turns | 提交问题并预留预算，返回 turnId、eventsUrl |
| GET /api/agent/turns/{id}/events | fetch streaming 订阅进度、回答、引用和结束事件 |
| POST /api/agent/turns/{id}/cancel | 持久化取消并结算已发生用量 |
| POST /api/me/comments/search | 纯记录搜索，不必调用模型 |

新增 wb_agent_sessions、turns、messages、citations 与 usage。Agent 会话独立于研究任务对话；预算也独立于研究生成次数。研究生成协议不能直接充当所有 Agent 推理请求的协议，需增加内部模型调用适配层。

依据仓库已有 Agent 契约：创建 turn 的幂等键保证重试取得原 turn；SSE 断线只重订阅同一执行，不新建模型调用；客户端按事件 ID 去重。实际执行、预留与结算状态持久化，模型结果不确定时先对账，不能自动重发付费请求。

引用保存 comment/feedback ID、版本、anchor 和来源依赖。模型只输出证据包中存在的引用 ID，链接由 Website 生成。对需要引用验证的回答可先完成验证再分段发送；进度事件可以即时发送，不能先把未经授权的内容流给浏览器后再检查。

删除评论后，索引和引用失效；含该私人文本的派生历史回答也要隐藏、清理或按依赖拒读。报告到期后，原文和快照不能通过小马重新暴露。管理员仅查看配额与错误统计，不读取私人聊天或评论。

## 6 统一的可靠性与实施顺序

数据库写入、文件读取、模型调用有不同的失败处理方式。先完成短事务持久化意图，再在事务外执行慢操作；使用 lease、next_at、attempts 和稳定任务 ID 恢复后台工作。反馈任务使用自己的表，不写入现有仅允许 publish/purge 的 wb_artifact_operations。

| 场景 | 前端行为 | 后端行为 |
| --- | --- | --- |
| 保存后响应丢失 | 使用同一幂等键重试 | 返回原结果，不重复创建 |
| 两处同时编辑 | 提示版本冲突并刷新 | expectedVersion 条件写入，冲突 409 |
| 批处理期间编辑/撤销 | 展示最新本人状态 | 保留评估版本，发布前重验依赖 |
| 文件暂不可用 | 保留输入草稿并允许重试 | 不保存未经核验的完整反馈 |
| AI 中断 | 显示已保存的问题与执行状态 | 恢复原 turn 或取消结算 |
| 切换账号或退出 | 取消请求并清除私人视图 | 所有 API、流和工具重验身份 |

| 阶段 | 工作内容 | 验收重点 |
| --- | --- | --- |
| 1 | 三类来源适配、文本投影、选区验证 | 中文、emoji、链接与加粗偏移一致；旧版不误挂新版 |
| 2 | 评论保存、编辑、删除和本人检索 | 两用户与管理员无法交叉读取；重试不重复写入 |
| 3 | 反馈原文快照、版本与状态接口 | 正负均带原文；长段落可处理；编辑撤销可追溯 |
| 4 | 周期评估、根因映射、候选评测 | 中断可恢复；独立评测失败不发布；支持回滚 |
| 5 | 小马工具、引用回答、SSE 与独立预算 | 精确统计、有效引用、断线不重复执行 |

评论与反馈共用原文定位，AI 共用本人数据服务；三个功能分别管理业务状态。首个可用版本可先完成评论、反馈接收和纯本人搜索，再加入周期评估与生成式回答。周期分析和发布窗口由后续运维配置实现，本文不创建定时任务。

## 7 关键实现决策

| 问题 | 处理方式 |
| --- | --- |
| 创建 anchor 后评论提交失败 | 首次保存可封装为一个业务请求，在短事务内原子创建 anchor 和评论 |
| 用户改评价后批次失去历史依据 | feedback 当前态与不可变 revisions 分离，批次绑定确切版本 |
| 前后端文字索引不一致 | 定义 Unicode 码点和规范文本投影，处理 DOM 节点与 UTF-16 转换 |
| 重复反馈的身份不稳定 | 规范选区复用 anchor，并设置 owner+anchor 唯一约束 |
| AI 回答状态不可信 | 统计与处理状态由数据库确定，模型承担检索解释和归纳 |
| 周期维护被理解为停站改数据 | 离线评估、候选验证和低峰发布分开，历史内容与未来策略分别记录 |

## 8 源码参考

- [Website 业务 schema](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/server/src/research_workbench/research/schema.py)：现有研究、报告、文件与对话表。
- [报告授权读取](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/server/src/research_workbench/research/catalog.py)：用户归属、study/job 上下文、在线期限和删除判断。
- [认证依赖](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/server/src/research_workbench/auth/service.py)：require_member 与写请求 CSRF。
- [日报阅读器](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/src/pages/DailyReportReader.tsx)：版本、章节、条目与段落渲染。
- [技术专题数据](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/src/pages/topic-report.ts)：sections、paragraphs、sourceIds 和冻结版本。
- [私人报告预览](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/src/pages/WorkbenchReportFiles.tsx)：授权 Blob 与 sandbox iframe。
- [现有小马组件](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/src/shell/ResearchAssistant.tsx)：浮窗与聊天交互。
- [请求体边界](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/server/src/research_workbench/security.py)：Website 外层 16 KiB 限制。
- [研究请求解析](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/server/src/research_workbench/research/api.py)：研究路由输入限制。
- [存储与 Agent 契约](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/docs/contracts/storage-and-agent-contracts.md)：未来 Agent 配额、SSE、恢复和隐私验收，不能视为当前已全部实现。
- [日报生成架构](https://github.com/intellistream/auto-research-report/blob/f8689a009200b5cc296d97980f00f12d506b5acc/docs/architecture.md)：取材、分析、审查、返工与写作导出。
- [改进外环契约](https://github.com/intellistream/auto-research-report/blob/f8689a009200b5cc296d97980f00f12d506b5acc/src/sage_vllm_daily/contracts/improvement.py)：候选、评测和发布对象及当前实现边界。
- [生成程序固定版本](https://github.com/intellistream/auto-research-report-website/blob/8c281205c4c1d2ccefbb6054d230c77f6146c0d0/engine/src/research_execution/producer-lock.json)：Website 实际采用的源码依赖基线。
