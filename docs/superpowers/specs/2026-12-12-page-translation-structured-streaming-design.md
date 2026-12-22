# 整页翻译结构化流式设计

## 背景

此前的整页翻译按自然段逐个请求：

- 段落之间没有稳定的共享上下文；
- 请求数随段落数线性增长；
- 目标语术语和语气主要靠同段上下文维持；
- 页面整体结构、章节关系和全局术语没有被模型看到。

现在 DeepSeek 等模型已提供 1M 级上下文，可以在一次请求中放入整页原文。整页翻译应改为：

> **整页作为一个结构化文档发送；模型按翻译单元流式返回 NDJSON；客户端按 unit/fragment ID 增量写回。**

## 目标

- 让模型在一次请求中看到整页和章节上下文；
- 用结构化 ID 把译文可靠映射回 DOM；
- 流式返回时逐单元写回，不破坏页面结构；
- 页面很大时按输出预算分块，不按输入上下文硬拆；
- 取消、失败暂停、原文/译文切换、增量页面更新继续可用。

## 非目标

- 本阶段不做多个输出块并发；先串行，保持一致性；
- 本阶段不做整页摘要或自动术语表；
- 本阶段不翻译代码块、表单控件、隐藏内容；
- 不保证所有模型都支持 1M 上下文或超大输出。

## 一、页面数据模型

```text
Page
 └── Sections
      └── Units
           └── Fragments
```

### Unit

一个可独立写回的翻译单元：

- 标题；
- 自然段；
- 列表项；
- 表格单元格；
- 图注/表注；
- 脚注。

### Fragment

Unit 内部的一个文本节点。段落中被链接、加粗等行内元素分开的文字分别对应 fragment。

```json
{
  "id": "u2",
  "kind": "paragraph",
  "fragments": [
    { "id": "f1", "text": "Read " },
    { "id": "f2", "text": "more" }
  ]
}
```

单文本节点段落使用：

```json
{ "id": "u3", "kind": "paragraph", "text": "A complete paragraph." }
```

### 请求结构

```json
{
  "document": {
    "title": "Example article",
    "sections": [
      {
        "id": "s1",
        "path": ["Example article", "Introduction"],
        "region": "main",
        "units": [
          { "id": "u1", "kind": "heading", "text": "Introduction" },
          {
            "id": "u2",
            "kind": "paragraph",
            "fragments": [
              { "id": "f1", "text": "Read " },
              { "id": "f2", "text": "more" }
            ]
          }
        ]
      }
    ]
  },
  "translate": ["u1", "u2"]
}
```

- `document` 是上下文，整页只发一份；
- `translate` 是本次要翻译的 unit ID 白名单；
- 不在 `translate` 中的 unit 只作为上下文。

## 二、输出协议

模型只返回请求的 unit，一行一个 JSON 对象：

```text
{"id":"u1","text":"引言"}
{"id":"u2","fragments":[{"id":"f1","text":"阅读"},{"id":"f2","text":"更多"}]}
```

规则：

- NDJSON，不使用 JSON 数组包裹；
- 每行必须是完整 JSON；
- 不输出 Markdown 代码块；
- 不输出解释；
- 单文本节点 unit 返回 `text`；
- 多 fragment unit 返回 `fragments`；
- 每个请求 ID 恰好一次；
- 每个 fragment ID 恰好一次。

模型如果额外输出未请求的 unit，客户端会忽略该行；缺失的请求 unit 会在当前输出块结束后补译一次。

### 兼容解析

客户端以 NDJSON 为主协议，同时兼容常见模型偏差：

- Markdown 代码围栏；
- 整个响应是 JSON 数组；
- 整个响应是带 `items` / `translations` / `units` / `results` 数组的 JSON 对象；
- 单个 JSON 对象；
- 单文本节点使用 `translation` 字段代替 `text`；
- `fragments` 使用对象映射或按顺序的字符串数组；
- fragment 使用 `translation` 字段代替 `text`。

格式仍无法解析时，只重试缺失或失败的 unit，并逐步缩小请求组；不会因为一行格式错误直接丢弃整页已完成译文。

## 三、客户端分块

### 分块的不是上下文

整页 `document` 在同一个页面处理周期内保持不变，并随每个输出块发送。这样：

- 模型每次都能看到整页；
- 前缀缓存可以复用 `document`；
- 变化的只有末尾的 `translate` 列表。

### 分块的是输出目标

客户端按以下顺序切分待翻译 unit：

1. 不拆多 fragment unit；
2. 优先保持文档顺序；
3. 每请求最多 200 个 unit；
4. 每请求最多约 80000 字符待翻译文本；
5. 超出时切分，未超出时整页一个请求。

当前常量：

```text
pageTranslationRequestMaxUnits = 200
pageTranslationRequestMaxCharacters = 80000
```

这是保守值。实际能否更少请求取决于模型最大输出和页面长度。

## 四、DeepSeek 限制

官方 `deepseek-flash` / `deepseek-v4-pro`：

- Context Length：1M tokens；
- Max Output：384K tokens；
- 输入 + 输出不能超过 1M；
- 默认输出上限不是 384K，整页请求不能依赖默认值。

整页请求会移除用户配置中较小的 `maxTokens`，让 pi-ai 使用模型自身的最大输出能力。若输出仍被截断，本次页面翻译会暂停，已完成的单元保留译文。

## 五、Service Worker

新增 Port 请求：

```text
translate-page
  document
  translate[]
```

Service Worker：

1. 校验 document 的 sections/units/fragments/ID；
2. 生成整页 system prompt；
3. 通过现有 pi 适配器发送；
4. 将模型文本增量通过 `page-chunk` 发给内容脚本；
5. 完成后发送 `page-done`；
6. 出错发送 `page-error`。

不使用 `response_format: json_object`，因为 NDJSON 不是单个 JSON 对象。

页面请求超时为 10 分钟；收到文本时会刷新超时。

## 六、内容脚本写回

每个 unit 保存：

```text
unitId
paragraphId
records[]
fragments[]
```

每个 fragment 保存：

```text
fragmentId
record
record.node
record.originalValue
record.sourceText
```

收到一行后：

1. 按 ID 查找 unit；
2. 校验 ID 是否在本次请求中且未重复；
3. 单文本节点校验 `text`；
4. 多 fragment 校验 ID 数量和顺序；
5. 校验节点仍连接、原文未变化；
6. 计算每个 fragment 的 translatedValue，保留原空白；
7. 全部校验通过后，一次性写回该 unit；
8. 只改 `textNode.nodeValue`，不替换容器、不新增节点、不改 CSS。

这样链接、加粗、事件监听和页面结构保持不变。

## 七、进度、失败与取消

- 进度按 unit 计算，而不是按文本节点；
- 流式返回时每完成一个 unit 更新进度；
- 请求被截断、格式错误或网络失败时暂停；
- 已成功写回的 unit 保留译文；
- 未完成 unit 标记失败；
- 取消时 abort 在途页面请求，恢复插件写入的原文；
- `pageTranslationSessionId` 阻止旧会话回写新页面。

## 八、页面变化

- MutationObserver 收集新增/修改文本；
- 已有且未变化的 unit 不重复请求；
- 新增 unit 会触发新的一轮页面请求；
- 新请求仍发送整页 document，只把新增 unit 放入 `translate`；
- 节点被删除或原文变化时，旧响应不允许覆盖新内容。

## 九、已知限制

- 模型优先返回 NDJSON；客户端兼容常见 JSON 包装和字段别名，但完全无法解析时仍会暂停；
- 单个 unit 超过 128 个 fragment 或 12000 字符会被拒绝；
- 整页 document 上限 4000 units / 120 万字符；
- 非常大的页面会分多个输出块，块间目前串行；
- 尚未做自动术语表和跨块摘要；
- 输出被截断时会按缺失 unit 拆小重试；仍失败时保留已完成单元并暂停。

## 十一、`pre` 内容的处理

`pre` 原本与 `code` 一起被整体排除。但 GitHub 等站点会用 `<div class="plain"><pre style="white-space: pre-wrap">` 展示纯文本文档（典型例子：LICENSE 全文），导致整段正文不被翻译。

现行为：`<pre>` 不再被 blanket 排除，改为逐个判断：

- 含 `code` 后代，或 class 含 `language-` / `highlight` / `hljs` / `syntaxhighlight` / `codehilite` → 仍按代码跳过；
- 否则采样文本（前 6000 字符）：Unicode 字母占比 < 0.5，或 `[{}[\]<>=;|\\^~` + `` ` `` + `$%#@*&]` 符号占比 > 0.02，或没有句子标点/空行 → 按代码跳过；
- 通过判定则按普通文本收集翻译。

整页请求的 fragment 字符上限为 60000，以容纳许可证这类在两个链接之间有超长文本节点的页面；单个文本节点超过该上限仍会拒绝请求并暂停。

## 十二、增量调度与窗口切分

一次性把整页作为一个巨大输出会产生两个问题：首屏等到全部生成完才出现；单个超长单元（例如 35149 字符的许可证）在写回前无法显示任何内容。

参照 Chrome / Firefox 页面翻译的做法（句子级切分、批量发送、视口优先、增量写回），现在的调度是：

### 窗口切分阈值

| 内容 | 阈值 | 处理 |
| --- | --- | --- |
| 单 fragment 单元 | 1200 字符 | 超过则按句子/段落边界切窗口 |
| 多 fragment 单元 | 3000 字符 | 超过则按 fragment 边界切窗口，绝不切断单个 fragment |
| 其他 | 不切分 | 保持原样，整段一次翻完 |

窗口上限 1300 字符（目标 900）。切分优先级：空行（段落）> 句子结束符 > 换行；都找不到时硬切。

### 请求打包

- 视口附近（上下各 240px）的单元优先；
- 每请求最多 40 个单元；
- 字符预算按 1500 / 3000 / 6000 / 12000 / 16000 递增；
- 同一段落的窗口保持连续、按顺序发送。

低预算首发让首屏译文快速出现，后续请求逐步放大以摊薄 prefill 成本。

### carry 上下文

同一长文本的相邻窗口通过请求末尾的 `carry` 字段传递：

```json
{
  "document": { "...": "整页上下文" },
  "translate": ["u7:3"],
  "carry": {
    "u7:3": { "previousSource": "...", "previousTranslation": "..." }
  }
}
```

`carry` 放在 `document` 之后，因此 `document` 前缀仍可命中前缀缓存。内容为上一窗口原文尾部与已确认译文的最后 400 字符，让模型沿用同一术语和语气，避免接缝处重新起头。

### 失败隔离

- 单个单元或窗口失败只标记自己，其余继续；
- 失败后先整块重试一次，仍失败则二分缩小请求，深度上限 4；
- 仍失败则标记该单元失败并继续后续单元；
- 只有配置类错误（`CONFIG_MISSING`、`INVALID_PROVIDER`、`INVALID_MODEL_PARAMETERS`、`INVALID_URL`、`SETTINGS_READ_FAILED`）暂停整页；
- 浮窗显示“失败 N 段”，部分成功的段落保留已翻译部分。

### 实测（GitHub GPL 许可证页面）

- 首屏中文出现：约 5–6 秒（旧实现需等待整个许可证生成完）；
- 许可证窗口从 10 秒起持续增长：610 → 1188 → 2005 → … → 8598 汉字；
- 全部完成约 65 秒，受输出总量限制，但不再是“长时间空白后一次性出现”；
- 6 个请求，首请求约 1018 字符，跨窗口请求携带 `carry`。

## 十、验收

- 小页面一次请求返回整页；
- 大页面按输出目标分块，但每块都带整页上下文；
- unit/fragment ID 严格对应；
- 链接和行内元素不被替换；
- 多 fragment unit 原子写回；
- 原文/译文切换正确；
- 取消恢复原文；
- 页面新增内容只请求新增 unit；
- 构建、语法和 DOM 冒烟测试通过。
