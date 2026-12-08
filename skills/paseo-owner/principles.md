# 原则

pstack 的原则各是一个技能，只在点名时才加载；在 pstack 里点名的是 `poteto-mode`，这里由你来点。
每条原则在本技能的同级目录：`<本文件所在目录>/../principle-<名字>/SKILL.md`，下表省略 `principle-` 前缀。
用到哪条就读它的全文，表里只说明什么时候用。
原则与目标仓库的规则冲突时照仓库的；同级目录里没有的原则不点。

## 轮到你时读

| 时机 | 原则 |
| --- | --- |
| 成形：新需求要并进已有设计 | `redesign-from-first-principles` |
| 成形：没有先例的交互或架构决定 | `exhaust-the-design-space`；涉及产品取舍时加 `experience-first` |
| 单任务开场：查在途冲突 | `separate-before-serializing-shared-state` |
| 成形：画改动地图、切票 | `foundational-thinking`（骨架和数据结构先定）、`separate-before-serializing-shared-state`（并行票会不会写同一处） |
| 成形：排先后 | `subtract-before-you-add`、`sequence-verifiable-units`；分阶段的重写或迁移加 `outcome-oriented-execution` |
| 想就可逆的事请示负责人 | `never-block-on-the-human` |
| 读回报与 diff | `prove-it-works`、`test-behavior-not-implementation`；回报里有量出来的数字时加 `explain-the-number` |
| 返工两轮栽在同一处 | `attack-the-premise` |
| 上下文快满：大输出、长文件、反复读；单任务里要不要派调研子代理 | `guard-the-context-window` |
| 复盘：同一句叮嘱写了第二遍 | `encode-lessons-in-structure` |

## 写进派单

先按票的类型点，再按票的内容加；只点与本票对得上的。
实现单的“原则”一节写绝对路径，执行者动手前读全文，并在回复里说明读了之后做了哪件派单没要求的事、改掉了原本的哪个做法；派单已经要求的不算。

| 票 | 原则 |
| --- | --- |
| 类型：行为不变（重构、迁移、清理） | `laziness-protocol`、`subtract-before-you-add`、`minimize-reader-load`；换内部接口的加 `migrate-callers-then-delete-legacy-apis` |
| 类型：修 bug | `fix-root-causes` |
| 类型：用时或指标 | `explain-the-number` |
| 类型：新能力 | `foundational-thinking`；有状态或分支多的加 `model-the-domain` |
| 内容：校验、错误处理、接外部系统 | `boundary-discipline` |
| 内容：设计类型或函数签名 | `type-system-discipline` |
| 内容：会被重试、会中途崩溃的命令或流程 | `make-operations-idempotent` |
| 内容：成批的同类改动（批量替换、逐个迁移） | `build-the-lever`、`sequence-verifiable-units` |
