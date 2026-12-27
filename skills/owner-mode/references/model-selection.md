# owner-mode 的本机 Paseo 派单规则

适用于通过 Paseo 派单的所有者和 Bot。沿用 owner-mode 的工作区、评审和验收触发条件。只问答时不派单。首次派单、续批、换人和重新评审都执行下列检查。

## 选择

1. 每次读目标 Host 的 list_profiles，核对 Profile 的 ID、名称、provider、model，另查可用额度。只使用该角色的 Profile。用户本票指定优先于批次指定，其次按下表选。把本批偏好记入任务书，续批时读取，其他批次不继承。用户只指定一个角色时保留它，重算其余角色。
2. 额度用尽或不可用时，从可用候选中重选。过期的用量报告不能证明额度耗尽。明确指定无法满足、明确指定互相冲突或没有合法组合时暂停相关派单，说明原因和可选方案。用户说“尽量”时允许偏离并记录原因。
3. 每个角色独立会话。Reviewer 与该票实际参与实现的所有模型必须不同，优先跨厂商。比较底层模型，Claude 与 Copilot 的 Sonnet 5.5 算同一模型。Validator 尽量与 Worker 不同，可以与 Reviewer 同模型。只有 owner-mode 要求验收或用户要求时才开 Validator。Leader 可与 Worker 同模型。

| 情形 | Worker | Reviewer | 按需验收 |
|---|---|---|---|
| 常规 | Claude Worker - S5.5 | GPT Reviewer - A6.3 | Claude Validator - S5.5 |
| 复杂、跨模块 | Claude Worker - O5.5 | GPT Reviewer - A6.3 | Claude Validator - S5.5 |
| GPT 实现 | GPT Worker - A6.3 | Claude Reviewer - O5.5 | Claude Validator - S5.5 |
| 节省 Claude 直连额度 | Pi Worker - Copilot S5.5 | GPT Reviewer - A6.3 | Pi Validator - Copilot S5.5 |
| 节省 GPT 额度 | Claude Worker - S5.5 | Claude Reviewer - O5.5 | Claude Validator - S5.5 |

表中验收为常规选择。高风险且实现为 Sonnet 时优先考虑 GPT Validator - A6.3，Claude 额度不足或需要独立推演时也可用它。调查用 Claude Explorer - S5.5 或 Pi Explorer - Copilot S5.5，方案咨询沿用 Advisor - Fable 的 notes。

Pi 的渠道名属于 model，provider 始终用 pi。旧批次的 Copilot Worker、Validator、Explorer 按原 Profile ID 核对改名后的 Pi 角色，保留历史记录。
- 明确范围的只读检索可选 Pi Explorer - DeepSeek V4.1 Flash。涉及复杂判断时沿用默认调查角色。
- Sonnet 实现需要异模型验收、直连额度紧张时可选 Pi Validator - Copilot Sol 6.2。Auto 与 Copilot 的 GPT-6.2 Sol 按同一模型处理，不自动切换渠道。
- 只把实际存在的 Profile 作为候选。创建时将 provider 和完整 model 用一个斜杠拼接，保留 model 内所有斜杠。Pi 未配置 modeId 时省略该字段。

## 校验和记录

在目标 Host 上把 OWNER_MODE 设为当前技能目录（含 SKILL.md），用实际 Profile 全名运行以下命令。脚本从 PASEO_HOME（默认 ~/.paseo）读取 config.json。实现前预选可用评审人，实际评审前重新检查。未选验收时省略 --validator。正式派单必须传 batch.py 输出的批次目录和真实票号，脚本自动读取同票历史。未记入文件的实现模型逐个追加 --implemented，传 model 字段原值。

```sh
python3 "$OWNER_MODE/scripts/check_models.py" --worker 'GPT Worker - A6.3' --reviewer 'Claude Reviewer - O5.5' --validator 'Claude Validator - S5.5' --batch-dir "$BATCH_DIR" --ticket "$TICKET"
```

仅退出码 0 且输出的 ID、名称、provider、model 与目标 Host 最新 Profile 一致才可派出。缺失、冲突或模型未知时重选并复查，解决不了就暂停。只读调查和方案咨询无需预选实现组合。按 Paseo 技能展开实际所选 Profile，把 systemPrompt、modeId、thinkingOptionId 放进 settings，把 options 映射到 settings.features，带票号标签。不可用不同 provider 或 thinking 冒充异模型。

创建后核对实际 agent 的 provider/model 和会话 ID，发现偏差先暂停相关后续步骤并复查，冲突评审不能采信。每次新派、换人或换模型后，在 batch.py 输出的本批目录内追加一行 dispatch.jsonl，沿用旧批次目录。记录时间、票号、角色、Profile 名和 ID、实际 provider/model、serverId、workspaceId、agentId、选择或变更原因。未核实的值标为待核实，核实前不派评审。预选不记作实际派出，原会话同模型返工无需重复记录。续批时读取该文件并核对实际会话，旧批次缺记录时先从原派单和会话补齐。不要记录凭据。

每条记录使用下面的字段名，ticket 为字符串，role 取 Worker、Reviewer、Validator、Explorer 或 Advisor。校验只读取本票 Worker 的 model。待核实的记录查清后原位补全。

```json
{"time":"<ISO时间>","ticket":"T01","role":"Worker","profile":"Claude Worker - S5.5","profileId":"<实际ID>","provider":"claude","model":"claude-sonnet-5-5","serverId":"<主机>","workspaceId":"<工作区>","agentId":"<会话>","reason":"常规实现"}
```
