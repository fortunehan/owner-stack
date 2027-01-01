# owner-mode 的本机 Paseo 派单规则

适用于通过 Paseo 派单的所有者和 Bot。沿用 owner-mode 的工作区、评审和验收触发条件。只问答时不派单。首次派单、续批、换人和重新评审都执行下列检查。

## 选择

1. 每次读目标 Host 的 list_profiles，核对 Profile 的 ID、名称、provider、model，另查可用额度。只使用该角色的 Profile。用户本票指定优先于批次指定，其次按下表选。把本批偏好记入任务书，续批时读取，其他批次不继承。用户只指定一个角色时保留它，重算其余角色。
2. 额度用尽或不可用时，从可用候选中重选。过期的用量报告不能证明额度耗尽。明确指定无法满足、明确指定互相冲突或没有合法组合时暂停相关派单，说明原因和可选方案。用户说“尽量”时允许偏离并记录原因。
3. 每个角色独立会话。Reviewer 与该票实际参与实现的所有模型必须不同，优先跨厂商。比较底层模型，同一版本的 Sonnet 经 Claude 直连和经 Copilot 算同一模型。Validator 尽量与 Worker 不同，可以与 Reviewer 同模型。先按[验收与交接](../SKILL.md#验收与交接)决定是否开 Validator，再选模型。下表仅列候选，不因有可用 Profile 就派单。Leader 可与 Worker 同模型。

| 情形 | Worker | Reviewer | 按需验收 |
|---|---|---|---|
| 常规 | A Worker（Sonnet） | C Reviewer（Astra） | A Validator（Sonnet） |
| 复杂、跨模块 | A Worker（Opus） | C Reviewer（Astra） | A Validator（Sonnet） |
| GPT 实现 | C Worker（Astra） | A Reviewer（Opus） | A Validator（Sonnet） |
| 节省 Claude 直连额度 | P Worker（Sonnet） | C Reviewer（Astra） | P Validator（Sonnet） |
| 节省 GPT 额度 | A Worker（Sonnet） | A Reviewer（Opus） | A Validator（Sonnet） |

本文按角色和模型系列指代 Profile，指该系列的当前版本；实际名称、ID 和 model 以当次 list_profiles 为准。

表中验收为常规选择。Claude 直连额度紧张时可用 P Validator（Sonnet）。调查用 A Explorer（Sonnet）或 P Explorer（Sonnet），方案咨询沿用 A Advisor（Fable）的 notes。

Profile 按「提供方缩写 角色 - 模型缩写和版本」命名。A 代表 Claude Code，C 代表 Codex，P 代表 Pi。模型缩写 O、S、F、A、Sol、D…F 分别指 Opus、Sonnet、Fable、Astra、Sol、DeepSeek Flash。派单取实际 provider 和 model，保留 Pi 的渠道信息。旧批次按原 Profile ID 核对新名称，保留历史记录。
- 明确范围的只读检索可选 P Explorer（DeepSeek Flash）。涉及复杂判断时沿用默认调查角色。
- Sonnet 实现的高风险任务优先异模型验收。Sonnet 实现需要异模型验收时优先 P Validator（Sol）。同一版本的 GPT Sol 经 Auto 和经 Copilot 按同一模型处理，不自动切换渠道。
- 只把实际存在的 Profile 作为候选。创建时将 provider 和完整 model 用一个斜杠拼接，保留 model 内所有斜杠。Pi 未配置 modeId 时省略该字段。

## 仅限负责人明确指定 Astra 验收

这是只用本角色 Profile 的唯一例外，仅适用于指定范围，不因风险或额度自动启用。旧记录中已移除的验收配置不作为新派单依据。

1. 按下节正常校验 Worker、Reviewer 和历史实现模型。临时验收没有独立 Profile，省略 --validator，不把其他角色传给该参数。
2. 从最新 list_profiles 读取 A Validator（Sonnet）的 systemPrompt 原文。仅从 C Worker（Astra）取运行参数，核对 provider 为 codex、model 属于 GPT Astra 系列，并通过 list_models 和 inspect_provider 确认模型、thinking 和模式可用。缺失或不符时暂停。不得沿用 Worker 提示词或会话。
3. 在同票工作区单独创建 Validator，使用 codex 和该 Profile 的 model、核实的 modeId 和 thinkingOptionId、验收提示词和票号标签。按下节核实实际会话。记录 role 为 Validator，profile 和 profileId 为 null，reason 写明负责人指定和两个来源 Profile 的名称与 ID。该验收不能替代独立评审。

## 校验和记录

在目标 Host 上把 OWNER_MODE 设为当前技能目录（含 SKILL.md），用实际 Profile 全名运行以下命令。脚本从 PASEO_HOME（默认 ~/.paseo）读取 config.json。实现前预选可用评审人，实际评审前重新检查。脚本要求预选 Reviewer，即使 L1 免评也只做预选，不为此创建会话。未选验收时省略 --validator。正式派单必须传 batch.py 输出的批次目录和真实票号，脚本自动读取同票历史。未记入文件的实现模型逐个追加 --implemented，传 model 字段原值。

脚本按规则从 model 字段推导身份，没有型号名单：忽略渠道前缀、末尾的构建日期和 `[1m]` 这类上下文后缀，版本号里的 `-` 与 `.` 视为相同；系列或版本不同即不同模型。推导不出系列和版本的值（如空值、default、opus、magpie/unknown）一律拒绝。

下例是 GPT 实现的组合。三个变量分别取当次 list_profiles 里 C Worker（Astra）、A Reviewer（Opus）、A Validator（Sonnet）的 Profile 全名。

```sh
python3 "$OWNER_MODE/scripts/check_models.py" --worker "$WORKER" --reviewer "$REVIEWER" --validator "$VALIDATOR" --batch-dir "$BATCH_DIR" --ticket "$TICKET"
```

仅退出码 0 且输出的 ID、名称、provider、model 与目标 Host 最新 Profile 一致才可派出。缺失、冲突或模型未知时重选并复查，解决不了就暂停。只读调查和方案咨询无需预选实现组合。按 Paseo 技能展开实际所选 Profile，把 systemPrompt、modeId、thinkingOptionId 放进 settings，把 options 映射到 settings.features，带票号标签。不可用不同 provider 或 thinking 冒充异模型。

创建后核对实际 agent 的 provider/model 和会话 ID，发现偏差先暂停相关后续步骤并复查，冲突评审不能采信。每次新派、换人或换模型后，在 batch.py 输出的本批目录内追加一行 dispatch.jsonl，沿用旧批次目录。记录时间、票号、角色、Profile 名和 ID、实际 provider/model、serverId、workspaceId、agentId、选择或变更原因。未核实的值标为待核实，核实前不派评审。预选不记作实际派出，原会话同模型返工无需重复记录。续批时读取该文件并核对实际会话，旧批次缺记录时先从原派单和会话补齐。不要记录凭据。

每条记录使用下面的字段名，ticket 为字符串，role 取 Worker、Reviewer、Validator、Explorer 或 Advisor。校验只读取本票 Worker 的 model。待核实的记录查清后原位补全。

```json
{"time":"<ISO时间>","ticket":"T01","role":"Worker","profile":"<A Worker（Sonnet）的实际全名>","profileId":"<实际ID>","provider":"claude","model":"<实际 model 原值>","serverId":"<主机>","workspaceId":"<工作区>","agentId":"<会话>","reason":"常规实现"}
```
