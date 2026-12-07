---
name: tmeet
description: 使用腾讯会议 CLI 管理会议、录制、参会人和纪要。
---

使用随本说明提供的 CLI 路径执行命令。YiSpace 已按当前成员和模型初始化 agent.json 并设置 TMEET_CLI_CONFIG_DIR。用 `auth status` 检查登录状态，登录过期时请用户在插件页重新授权。保持 CLI 凭据私密。

- 创建、查询、搜索或管理会议使用 `meeting`。只在业务命令需要 open_id 时用 `contact` 解析联系人。
- 录制、纪要、待办、逐字稿和分享权限使用 `record`。元宝纪要搜索和详情使用 `minutes`。
- 参会人列表和导出使用 `report`，会中控制使用 `control`，事件订阅使用 `event`，应用信息使用 `app`，诊断使用 `tshoot`。
- 执行前通过对应命令域或子命令的 `--help` 核对参数。向用户展示 meeting_code，调用工具时使用实际需要的内部 ID。
- 修改或取消会议、更改受邀人或录制权限、会中呼叫或踢人、强制停止订阅及登出前，展示目标及影响并取得用户真实确认。
