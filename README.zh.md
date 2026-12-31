# dsh-image-preview

> [English](./README.md)

**dsh（DeepSeek Harness）官方图片查看器（`ImageLightbox`）无侵入增强插件。**

dsh `0.3.x / 0.4.x` 已完整支持会话缩略图、右键菜单（复制图片 / 下载 / 另存为 / 用其他应用打开）、图片拖拽导出以及侧栏图片缩放预览，但会话区点击图片弹出的 `ImageLightbox` 大图窗口仍然没有缩放、平移和旋转。本插件不再接管任何官方 slot 或卡片，而是**只对官方弹出的 `ImageLightbox` 叠加悬浮工具条与交互增强**，完整保留所有原生能力。

## 功能

| | |
| --- | --- |
| 🔎 **平滑缩放** | 工具条 `−` / `+` 按钮、滚轮 / 触控板捏合、双击图片（200% ↔ 100%）或快捷键 `+` `-`，缩放范围 `25%–800%` |
| 🪶 **柔和灵敏度** | 对高速惯性滚轮做限幅，并采用温和的连续指数曲线（普通滚轮与双指捏合独立调优），避免一下缩放过大 |
| ✋ **放大后拖拽平移** | 放大后按住左键即可拖动查看细节；未放大（100%）时保持官方原生拖拽导出，右键始终直通官方右键菜单 |
| ↻ **90° 连续旋转** | 工具条 ↺ / ↻ 按钮或 `,` / `.` 快捷键旋转，复位时走最短路径，不反向绕圈 |
| 🧩 **零侵入兼容** | 不覆盖 `read_image`、`message.images`、`user.images` 等 slot，也不拦截 Markdown / `present` 点击，原生右键菜单与侧栏预览 100% 保留 |
| ⚡ **零 React 依赖** | 纯浏览器 DOM 观察与增强，不依赖宿主 React 版本，兼容 dsh `0.2.x–0.9.x` |
| 🌗 **主题自适应** | 工具条颜色与焦点环全部引用 dsh 主题 token（`--dsw-*`），随明暗主题自动切换 |

### 快捷键与操作

| 操作 | 控件 | 快捷键 |
| --- | --- | --- |
| 放大 / 缩小 | 工具条 `+` / `−`，滚轮或双指捏合 | `+` / `-` |
| 200% / 复位切换 | 双击图片，或点击百分比复位 | `0` |
| 旋转 | 工具条 ↺ / ↻ | `,` / `.` |
| 拖动平移 | 左键拖拽（仅放大后） | — |
| 关闭 | 官方 ✕ / 遮罩 / `Esc` | `Esc` |

## 兼容性

针对 **dsh `0.4.0-rc.1`** 验证，兼容 `0.2.x–0.9.x`（`engines.dsh: >=0.2.0-0 <1.0.0-0`）。纯浏览器端 client bundle，无宿主端侵入逻辑。

## 工作原理

```
任意会话入口点击图片（用户消息 / 助手消息 / read_image / Markdown / 输入框附件等）
  └─ dsh 官方渲染 ImageLightbox（portal 到 document.body）
       └─ 插件 MutationObserver 识别官方 ImageLightbox DOM 结构
            ├─ 在 backdrop 内挂载悬浮工具条（不改动 stage 子节点结构）
            └─ 为官方 <img> 叠加 CSS transform 缩放 / 平移 / 旋转，关闭后完整卸载清理
```

- 不依赖 CSS Modules 编译后的哈希类名，也不依赖固定语言文本，通过结构化 DOM 特征识别官方 `ImageLightbox`，避免误伤设置弹窗等其他对话框。
- 绝不拦截 `Escape` 和 `Tab`，关闭与焦点锁定完全交由官方 `ImageLightbox` 处理。
- 工具条与事件监听随 Lightbox 关闭自动清理；插件卸载时自动还原 `<img>` 状态并移除注入样式。

## 安装

dsh 的桌面 App 和 CLI Web 使用不同 profile，按实际运行方式选择：

- **桌面 App：** `~/.dsh/profiles/desktop`
- **CLI Web：** `~/.dsh/profiles/web`

### 推荐：通过 DSH「发现」纯 GitHub 索引安装与更新（无需 npm）

本仓库根目录提供 format-1 [`index.json`](./index.json)，无需发布 npm，DSH 可直接从 GitHub 读取索引并安装固定 commit 的版本。

1. 在 DSH 打开**插件 → 发现（Discover）**，添加索引源：
   - 仓库地址：`https://github.com/mipawn/dsh-image-preview`
   - 或 raw 直链：`https://raw.githubusercontent.com/mipawn/dsh-image-preview/main/index.json`
2. 在列表中安装 **图片预览增强（`dsh-image-preview`）**，启用后重启 DSH。

> 如果此前是通过未固定 commit 的 `github:mipawn/dsh-image-preview` 安装，需先从索引重新安装一次（使依赖固定到完整 commit SHA）；此后每次发版都可在 DSH 中直接点击「更新」。

### 桌面 App（CLI）

在 App 侧边栏打开**插件**页，从 GitHub 安装 `mipawn/dsh-image-preview`，启用该 bundle 后重启 App。

也可以先**完全退出 App**（运行期间 profile 被锁定），再用 CLI 安装：

```sh
dsh plugin --profile desktop add 'github:mipawn/dsh-image-preview'
```

`add` 只安装依赖，不会自动启用 bundle。请在插件页启用，或把 `"dsh-image-preview"` 追加到 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles`，然后重启 App 并刷新页面。

### CLI Web

```sh
dsh plugin --profile web add 'github:mipawn/dsh-image-preview'
```

将 `"dsh-image-preview"` 追加到 `~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles`，重启 `dsh web` 并刷新页面。

### 本地开发

```sh
cd ~/.dsh/profiles/desktop   # 或 ~/.dsh/profiles/web
pnpm add link:/path/to/dsh-image-preview
```

将 `"dsh-image-preview"` 加入 `dsh.profile.bundles`，重启并刷新页面。

## 开发、自检与发版

```sh
pnpm test               # node verify.mjs
pnpm run index:update   # 将当前 HEAD commit SHA 与时间戳写入 index.json
```

`verify.mjs` 零外部依赖，通过内置 DOM / `MutationObserver` 桩验证：自注册契约、manifest 兼容性、官方 `ImageLightbox` 精准识别与防误伤、滚轮与捏合灵敏度限幅、左键平移与右键保护、旋转与快捷键、卸载时的完整清理，以及根目录 `index.json` 的 format-1 索引契约。

### 纯 GitHub 索引发版流程

1. 升级 `package.json` 的 `version`，运行 `pnpm test`，提交并打 tag（`git tag vX.Y.Z`），推送：`git push origin main vX.Y.Z`。
2. 运行 `pnpm run index:update` 自动把新 commit SHA、提交时间戳与 `engines.dsh` 写入 `index.json`，提交 `index.json` 并 `git push origin main`。

## 文件结构

```
dsh-image-preview/
├── package.json             # bundle 元信息 (engines.dsh: >=0.2.0-0 <1.0.0-0)
├── index.json               # DSH format-1 GitHub 插件索引
├── cordis.patch.yml         # 注册浏览器端入口 (id: ui-image-preview)
├── lib/
│   ├── index.js             # 宿主侧空入口（纯浏览器插件）
│   └── client.js            # 浏览器端：官方 ImageLightbox 增强
├── scripts/
│   └── update-index.mjs     # 零依赖 index.json 更新脚本
└── verify.mjs               # 零依赖自检脚本
```

## License

MIT
