# AGY 额度 (`magpie-agy-usage`)

[English](./README.md) | 简体中文

一个轻量、只读、100% 合规的 **Magpie 侧栏插件 (`magpie-page`)**，用于统一查看本机默认 `agy` CLI、T3 Code 中多个 Antigravity 实例以及其他合法 ACP 客户端目录的额度使用情况。

## 严格遵守官方合规原则

本插件定位为轻量、安全的只读额度看板，**100% 仅使用官方允许的查询方式**：

- **仅走官方 CLI**：获取额度只通过执行本机官方命令 `agy usage --json`。
- **零凭据触碰**：严禁读取 macOS 钥匙串（Keychain）、严禁读取或解析 OAuth Token 文件内容、严禁直连 Google 内部私有接口。
- **独立限流与并发去重**：
  - 每个实例独立维护 **至少 60 秒** 的手动刷新冷却时间；
  - 同一实例刷新中自动并发去重，绝不重复拉起进程；
  - 自动刷新**默认关闭**（可选 `15m` / `30m` / `60m`）。
- **本地持久化缓存**：缓存保存在 `~/.config/magpie/plugin-data/magpie-agy-usage/cache.json`，打开侧栏秒出缓存，不触发无谓查询。

## Codex 积分和其他厂商额度

在设置中开启其他 AI 额度，可选择 Magpie、本机 Codex 快照或两者。卡片展示数据源提供的余额和重置卡数量。展开「使用详情」可查看到期时间、最近使用时间、各窗口经 Magpie 处理的请求量与估算费用，以及近 7 天剩余额度趋势。历史记录按需从 Magpie 读取。本机 Magpie 的 Codex 账号还会通过只读命令 `magpie quota auto-reset` 查询可识别的自动重置策略。缺失的余额会省略，本机快照以最近记录为准。

「在 T3 侧栏显示 Codex 剩余积分」默认关闭。开启后，已有的 Codex 额度行会附上简写积分，包含透传到其他对话的行。跨对话透传有独立开关。

## 支持发现的实例

1. **本机默认 `agy` CLI**（`~/.gemini`）
2. **T3 Code Antigravity 实例**：自动读取 `~/.t3/userdata/settings.json` 中已启用的 `driver === "antigravity"` 实例（映射至 `~/.t3/userdata/providers/antigravity/<sha256(instanceId)>/`）。
3. **其他合法 ACP / 独立 `agy` 目录**：可选在 `~/.config/magpie/plugin-data/magpie-agy-usage/instances.json` 中声明任意独立配置目录：
   ```json
   [
     { "label": "工作 ACP 实例", "dir": "/path/to/isolated-agy-home" }
   ]
   ```
   或通过环境变量 `MAGPIE_AGY_EXTRA_DIRS`（逗号分隔目录路径）配置。

## 多账号独立显示说明（macOS + T3 Code）

在 macOS 上，`agy` CLI v1.5.25+ 在登录钥匙串已解锁时默认共用系统钥匙串。如果多个实例共用同一登录态，本插件会自动将其合并去重到默认卡片上，避免重复请求。

如需将多个账号**拆分为独立卡片分别监控**：

1. 在 T3 Code（或其他 ACP 客户端）各个 Antigravity 实例的环境变量设置中添加：
   ```
   AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1
   ```
2. 在客户端内分别重新登录各实例，使各实例目录各自落盘独立的 `antigravity-acp/antigravity-oauth-token`（权限 `0600`）。
3. 打开 Magpie 侧栏 **AGY 额度** 并点击刷新，插件会自动识别并并排展示各账号的独立卡片。

> 说明：官方 `agy usage --json` 当前不输出订阅等级名称（如 Pro / Ultra），为保持 100% 合规，本插件不通过非官方接口抓取该字段。

## 安装方式

### 从 npm 安装（推荐）

```bash
magpie plugin add magpie-agy-usage
```

或使用 Magpie 快捷链接直接打开安装页：`magpie://plugin?name=magpie-agy-usage`。

### 从 GitHub 安装

```bash
magpie plugin add github:gengu312/magpie-agy-usage
```

或在 Magpie 桌面端的 **插件 → 发现 → 非官方（GitHub）** 中搜索安装（仓库已标记 `magpie-plugin` topic）。

### 本地开发安装

```bash
git clone https://github.com/gengu312/magpie-agy-usage.git
magpie plugin add ./magpie-agy-usage
```

插件启用后，Magpie 会通过 `index.js` 自动托管本地回环服务（`127.0.0.1:37412`），无需手动启动后台进程。

## 测试

零第三方依赖，仅使用 Node.js 内置模块：

```bash
npm test
```

## 开源协议

[MIT](./LICENSE)
