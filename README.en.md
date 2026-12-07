<div align="center">

<img src="./images/logo.png" alt="YiSpace Logo" width="96" height="96" />

# YiSpace · 意空间

**One AI space. Endless possibilities.**

Chat / Code / Work / Claw / Bot in one workspace. Start a conversation. Get to work. Anytime.

[🇨🇳 简体中文](./README.md) | [🇺🇸 English](./README.en.md)

⚡ Powered by Codex　·　📦 Ready to use　·　💻 Windows x64

[📥 Download for Windows](https://cnb.cool/yxai_chat/yi-space/-/releases/latest) · [GitHub mirror](https://github.com/ccnetcore/yi-space/releases/latest) · [💬 Feedback](https://github.com/ccnetcore/yi-space/issues)

</div>

---

## ✨ From a group chat to a commit

Ask your product manager and designer to scope a notes app in a group chat. When you're ready to build, open the project folder in Codex, Claude Code or Antigravity CLI. Switch the same development session between a terminal and the ACP desktop view, with files and Git diffs alongside the conversation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./images/terminal.png" />
  <img src="./images/terminal-light.png" alt="ACP desktop view with development sessions on the left and the notes project's files on the right" width="100%" />
</picture>

<p align="center"><sub>Glimmer Notes · Fictional project, shown in the Chinese interface</sub></p>

## 🚀 Features at a glance

| Feature | What you can do |
| :--- | :--- |
| [💬 AI conversations](./images/chat-dark.png) | Talk one to one or @mention several partners in a group. Choose a model and reasoning level per partner. Import a Codex conversation when creating a group. |
| [⌨️ Terminal and ACP desktop](./images/terminal.png) | Group sessions by project, drag tabs into split panes and edit files with syntax highlighting. Queue your next instruction while an ACP session is working. |
| [🌿 Source control](./images/git.png) | Review changes side by side, stage, commit and sync from the project. Use the Git workspace for branches and merges. |
| [🎯 Tasks and plans](./images/tasks.png) | Select “Publish task” to track a goal, assignments and execution history. For a quick question, just send a message. |
| [🗓 Scheduled tasks](./images/schedules.png) | Choose a partner and run a prompt once or at intervals. Start a fresh conversation each time or keep the results in one thread. |
| [🔗 WeChat and Feishu](./images/connections.png) | Link a chat or an active ACP desktop session. Continue in WeChat, a Feishu direct message or a Feishu group. |
| [🧩 Office plugins](./images/plugins.png) | Configure QQ Mail, Tencent Meeting or Tencent Docs and select the tools you need for each conversation. |

## 📦 Get started in three steps

1. Install YiSpace for Windows x64. [Get the installer](https://cnb.cool/yxai_chat/yi-space/-/releases/latest)
2. Authorize with YxAi, or enter a compatible provider’s API key and choose a model. You can also skip sign-in to explore.
3. Pick a partner from Contacts, or open the terminal and desktop workspace, create a project and select a working directory.

> 💡 Try asking your product manager and designer to scope a lightweight notes app. How should someone capture their first note?

Chat includes its own Codex runtime. Project sessions use the selected CLI and may need an ACP adapter. YiSpace checks your environment. Git operations require local Git. Model usage is billed by your provider. Keep YiSpace running for scheduled tasks and messaging connections.

## 📢 Updates and feedback

Browse release notes or report an issue on GitHub. For troubleshooting, open the log folder under Settings → Logs. [Release history](https://cnb.cool/yxai_chat/yi-space/-/releases) · [GitHub Issues](https://github.com/ccnetcore/yi-space/issues)

## 🛠 Build from source

On Windows x64, install Git and Node.js 24 LTS, then run:

```powershell
git clone https://github.com/ccnetcore/yi-space.git
cd yi-space
npm ci
npm run build
npm start
```

Run `npm run typecheck` for TypeScript checks and `npm test` for unit tests. To generate the Windows installer and updater files in `release/<version>/`, run `npm run package`.

YiSpace's original code is licensed under MIT. Third-party runtimes, protocol types and artwork retain their respective licenses. [MIT license](./LICENSE) · [Third-party notices](./THIRD_PARTY_NOTICES.md)

---

<p align="center">YiSpace · 意空间<br />One AI space. Endless possibilities.</p>
