# 原则索引

遇到具体难题时，从下表选有帮助的原则，读 `<本文件所在目录>/../../principle-<名字>/SKILL.md`。
同级目录里没有的跳过；与目标仓库规则冲突时照仓库的。
只有容易忽略且后果重要的风险才随派单提醒，写明风险和可选参考的绝对路径。

## 推进中的判断

| 时机 | 原则 |
| --- | --- |
| 成形：新需求要并进已有设计 | `redesign-from-first-principles` |
| 成形：没有先例的交互或架构决定 | `exhaust-the-design-space`；涉及产品取舍时加 `experience-first` |
| 成形：画改动地图、切票 | `foundational-thinking`（骨架和数据结构先定）、`separate-before-serializing-shared-state`（并行票会不会写同一处） |
| 成形：排先后 | `subtract-before-you-add`、`sequence-verifiable-units`；分阶段的重写或迁移加 `outcome-oriented-execution` |
| 想就可逆的事请示负责人 | `never-block-on-the-human` |
| 读回报与 diff | `prove-it-works`、`test-behavior-not-implementation`；回报里有量出来的数字时加 `explain-the-number` |
| 返工两轮栽在同一处 | `attack-the-premise` |
| 上下文快满：大输出、长文件、反复读 | `guard-the-context-window` |
| 复盘：同一句叮嘱写了第二遍 | `encode-lessons-in-structure` |

## 实现中的判断

| 问题 | 可选参考 |
| --- | --- |
| 行为不变，怎样减少代码和阅读负担？ | `laziness-protocol`、`subtract-before-you-add`、`minimize-reader-load` |
| 换内部接口，怎样迁完调用方再删除旧入口？ | `migrate-callers-then-delete-legacy-apis` |
| 修了一个入口，别处还会复发吗？ | `fix-root-causes` |
| 新能力的状态和分支难以解释？ | `model-the-domain` |
| 外部输入和错误应在哪里处理？ | `boundary-discipline` |
| 怎样让类型和函数签名排除非法状态？ | `type-system-discipline` |
| 命令或流程会被重试、会中途崩溃？ | `make-operations-idempotent` |
| 同类改动怎样批量做、分步验？ | `build-the-lever`、`sequence-verifiable-units` |
