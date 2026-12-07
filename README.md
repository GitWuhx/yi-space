<div align="center">

<img src="./images/logo.png" alt="YiSpace Logo" width="96" height="96" />

# YiSpace · 意空间

**一个 AI 空间，装下所有可能。**

集 Chat / Code / Work / Claw / Bot 于一体的Ai工作台 AED，随时开聊，随时开工。

[🇨🇳 简体中文](./README.md) | [🇺🇸 English](./README.en.md)

⚡ Codex 驱动　·　📦 开箱即用　·　💻 Windows x64

[📥 下载 Windows 版](https://cnb.cool/yxai_chat/yi-space/-/releases/latest) · [GitHub 备用](https://github.com/ccnetcore/yi-space/releases/latest) · [💬 问题反馈](https://github.com/ccnetcore/yi-space/issues)

微信扫码加入 YiSpace 交流群

<img src="https://cos.ccnetcore.com/aihub/wwwroot/aihub/jlq_yispace.png" alt="YiSpace 微信交流群二维码" width="240" />

</div>

---

## ✨ 从群里的一句话，到项目里的一次提交

在群里 @ 产品经理和设计师，定下笔记工具的首版范围。准备写代码时，打开项目目录，用 Codex、Claude Code 或 Antigravity CLI 继续工作。同一段开发会话可以在终端与 ACP 桌面端之间切换，文件和 Git 差异就在手边。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./images/terminal.png" />
  <img src="./images/terminal-light.png" alt="微光笔记的 ACP 桌面端，左侧按项目整理开发会话，右侧显示工作区文件" width="100%" />
</picture>

<p align="center"><sub>微光笔记 · 虚构示例项目</sub></p>

## 🚀 功能一览

| 功能 | 可以做什么 |
| :--- | :--- |
| [💬 对话协作](./images/chat-dark.png) | 单聊或在群里 @ 多位 AI 伙伴，为每个角色选择模型和思考等级。创建群聊时可导入 Codex 会话记录。 |
| [⌨️ 终端与桌面端](./images/terminal.png) | 按项目整理会话，拖动标签分屏，编辑带语法高亮的文件。ACP 执行期间也可以排队发送下一条指令。 |
| [🌿 源代码管理](./images/git.png) | 在项目里并排查看改动，暂存、提交和同步；在 Git 工作台管理分支与合并。 |
| [🎯 任务与计划](./images/tasks.png) | 勾选「发布任务」跟进目标、分工和执行记录。日常问答直接发消息即可。 |
| [🗓 定时任务](./images/schedules.png) | 指定执行伙伴，按时间或间隔运行。每次可独立开聊，也可共用会话，方便翻看上次结果。 |
| [🔗 微信与飞书](./images/connections.png) | 绑定聊天或已开启的 ACP 桌面端，在微信、飞书私聊或飞书群里接着聊。 |
| [🧩 办公插件](./images/plugins.png) | 配置 QQ 邮箱、腾讯会议或腾讯文档，在需要的对话里选用。 |

## 📦 三步开始

1. 下载并安装 Windows x64 客户端。[获取安装包](https://cnb.cool/yxai_chat/yi-space/-/releases/latest)
2. 用意心 Ai 授权，或填写兼容供应商的 API Key 并选择模型。也可以先跳过登录，看看工作台。
3. 从通讯录发起聊天，或进入「终端与桌面端」，新建项目并选择工作目录。

> 💡 试试在群里发：`@产品经理 @UIUX设计师 帮我定一个轻量笔记工具的首版范围，先说打开应用后要怎么记下第一条笔记。`

聊天自带 Codex 运行时。项目开发需要对应 CLI 和桌面端所需的 ACP 支持，应用会检测环境；Git 操作需要本机 Git。模型费用以供应商为准。使用定时任务或消息连接时请保持 YiSpace 运行。

## 📢 更新与反馈

在发布页查看更新记录，通过 GitHub Issues 提交问题和建议。排查问题时，可从「设置 → 日志」打开日志目录。[历史版本](https://cnb.cool/yxai_chat/yi-space/-/releases) · [GitHub Issues](https://github.com/ccnetcore/yi-space/issues)

## 🛠 从源码运行

在 Windows x64 上安装 Git 和 Node.js 24 LTS，然后运行：

```powershell
git clone https://github.com/ccnetcore/yi-space.git
cd yi-space
npm ci
npm run build
npm start
```

运行 `npm run typecheck` 检查类型，运行 `npm test` 执行单元测试。`npm run package` 会将 Windows 安装包和自动更新文件写入 `release/<版本号>/`。

YiSpace 的原创代码使用 MIT 许可证。第三方运行时、协议类型和素材沿用各自的许可。[MIT 许可证](./LICENSE) · [第三方声明](./THIRD_PARTY_NOTICES.md)

---

<p align="center">YiSpace · 意空间<br />一个 AI 空间，装下所有可能。</p>
