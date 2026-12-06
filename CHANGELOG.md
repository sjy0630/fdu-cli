# 更新记录

## 0.4.1 — 2026-12-06

- Agent / 沙箱登录体验优化：
  - 支持环境变量 `FDU_SESSION` 自动导入登录态（将 `fdu auth export` 的文本配进环境变量即可免交互使用，新版导出自动覆盖旧状态）
  - 新增 `fdu auth keepalive`（同时提供 MCP `auth_keepalive`）：纯 HTTP 轻量刷新 UIS / eLearning / 教务会话并写回 `state.json`，配合定时任务可长期保活
  - 支持 `FDU_CDP_URL` 复用本机已打开的 Chrome（绕过沙箱禁止拉起浏览器限制，退出时不关闭用户浏览器），新增 `fdu login --cdp <url>` 一键从已登录复旦的 Chrome 同步 Cookie
- ehall 易用性补强：`ehall.read` / `ehall.act` 直连超时或连不上时自动改走 WebVPN 重试；`ehall.apps` 标注仅支持微信 / 小程序的服务（`wechatOnly: true`）

## 0.4.0 — 2026-12-06

- 新增 `ehall` 网上办事与通用校内页面能力（复用复旦统一身份认证）：
  - `fdu ehall apps`：直连 ehall 搜索与服务详情接口（自动走 CAS 单点登录），查询全校办事应用入口、部门与校内网限制；
  - `fdu ehall tasks`：查询 ehall 个人中心的待办流程、审批进度与通知消息；
  - `fdu ehall read`：通用只读打开任意 `*.fudan.edu.cn` 页面（支持 `--click` 切只读 Tab，自动提取正文、表格、可交互控件 `controls` 与脱敏业务 JSON，过滤框架噪音和令牌字段）；
  - `fdu ehall act`：经用户许可后在复旦校内页面执行真实交互 / 写入（`click` / `fill` / `select` / `download` / `upload` / `wait`），支持 `--handoff` 打开可见浏览器预填后由用户手动提交；MCP 工具标记 `destructiveHint: true` 要求先获得许可，另支持 `fdu mcp --read-only` 屏蔽写入工具
- eLearning 增强：
  - `fdu elearning assignments` 新增作业满分、本人得分、等级与教师 / 助教评语；
  - 新增 `fdu elearning quizzes`（课程测验 / 小测）与 `fdu elearning discussions`（课程讨论区主题）
- 登录与诊断：空教室（`rooms`）支持复用复旦账号静默单点登录，无需每次手动 `rooms login`；`fdu status` 与 `fdu doctor` 新增图书馆借阅令牌状态检查
- 邮箱与性能：`mail.read` 改为按 UID 直接拉取单封邮件，`mail.list` 先拉信封筛选再仅对命中的邮件拉前 64 KB 解析摘要，认证失败正确归类为 `NEED_MAIL_SETUP`
- MCP 与工程化：`fdu mcp` 支持 `--only <服务组>` 按需精简开放工具、屏蔽 `calendar.export` 的 `overwrite`；修复全局布尔开关放在子命令前吞参数的 bug、消除 eLearning 双重重试、修复同进程写盘竞态、收紧 `redact()` 避免误伤 URL 路径；`src/ops.ts` 拆分为 `src/ops/` 模块，接入 `oxlint` 并修复生产依赖 `cross-spawn` 漏洞

## 0.3.2 — 2026-11-12

- 修复：`fdu hole login`、`fdu mail setup`、`fdu auth import` 要输入密码或粘贴内容时，提示文字一闪就被清掉，看起来像卡住了（其实在等输入）。现在提示会留在屏幕上；输入仍然不显示

## 0.3.1 — 2026-11-12

- `fdu auth export` / `fdu auth import`：把登录状态带到没有屏幕的电脑（虚拟机、服务器）上。带走复旦账号、WebVPN、图书馆、树洞的登录，不带邮箱密码；导出时列出各网站 Cookie 的到期时间。两个命令都不开放给 MCP
- `fdu status` 显示上次登录 / 导入的时间，以及之前几次登录各保持了多久
- 更快：在校外时，树洞探测直连只试一次（原来超时后还会重试）；「走 WebVPN」和「WebVPN 刚确认有效」记在本地，下一条命令直接用，不再每次重新探测、重新检查；WebVPN 失效时自动作废重建
- 慢的步骤会提示在做什么（如「经 WebVPN 连接，第一次要启动浏览器」）；`FDU_DEBUG=1` 打印每一步花的时间，方便找出慢在哪

## 0.3.0 — 2026-11-09

在服务器、容器、虚拟机里，以及被 AI 通过 MCP 调用时更稳（根据一次完整的代码评审）：

- 浏览器：root 用户自动加 `--no-sandbox`，Linux 上加 `--disable-dev-shm-usage`，`FDU_CHROMIUM_ARGS` 可以补参数；找不到或启动失败时写明试过哪几种、各自的原因
- 网络：查询请求遇到超时、连接重置、429 / 5xx 自动退避重试；`fdu doctor` 每项最多等 30 秒、重试一次、写明耗时，浏览器检查 15 秒超时
- MCP：登录最多等 50 秒（`FDU_MCP_LOGIN_WAIT`），等不到时先返回「登录窗口已打开」，窗口留着、后台继续；`auth_login` 在 MCP 里不开放 `force`；多个工具调用排队执行
- WebVPN：后台建立会话时不再固定空等 20 秒；登录状态检查 2 分钟内不重复
- 错误：解析失败归为 `FORMAT_CHANGED` 并写明是哪个命令；新增 `NEED_TERMINAL`（要用户自己在终端输入密码）
- 缓存：按数据设有效期（实时 30 分钟、隐私 24 小时、其他 7 天），最多 200 份
- 教室：多栋楼并发查询；`jw lessons --syllabus` 并发读大纲
- 安全：`notices read` 只读 `*.fudan.edu.cn`；MCP 调用时写文件只能写在当前目录下；`doctor` 检查登录文件的权限
- `state.json` 等文件损坏时改名为 `.corrupt` 留存并提示，不再当成「没登录过」
- 数字参数后面忘了写数字（如 `--days`）时报参数错误，不再悄悄当成 1

## 0.2.0 — 2026-11-08

**新功能**
- `fdu canteen crowd`：各食堂现在的就餐人数和容量（只在用餐时段有数据），可按校区筛选
- `fdu bus schedule`：校区间校车时刻表，每班车的出发校区、到达校区和发车时间（工作日 / 节假日，可按出发、到达校区筛选）
- **登录过期自动弹窗**：任何命令（包括 AI 通过 MCP 调用时）遇到需要登录，直接在电脑上打开对应页面：统一身份认证、某些页面要求的二次验证（如微信扫码）、教室系统、图书馆、WebVPN。完成后自动重试，不用切到终端。`FDU_AUTO_LOGIN=0` 关闭，`FDU_LOGIN_WAIT` 设等待秒数（默认 180）
- `fdu login --url <页面>`：手动完成某个页面要求的登录或二次验证

**修复**
- eLearning 会话还在、统一身份认证已过期时，`fdu login` 不弹浏览器，教务等单点登录的系统一直提示需要登录
- 宿舍电量、校车、食堂：后台请求走不完单点登录时，改用无界面浏览器走完

**其他**
- README 加 star、npm、CI 徽章和 star 趋势图
- AGENTS.md 写明加命令的判断标准

## 0.1.1 — 2026-11-08

- 发布到 npm：`npm install -g fdu-cli`
- 课程评价改用旦挞的正式名称「蛋壳课评」（之前误写成「旦克」）；命令仍是 `fdu danke`

## 0.1.0 — 2026-11-08

第一个版本。

**汇总**
- `fdu today` / `fdu week`：当天 / 当周的课（按教学周和放假安排筛好）、要交的作业、考试；某类读不到时其他照常返回
- `fdu calendar export`：课表、考试、作业截止导出成 .ics

**eLearning**：课程、作业和截止时间（`fdu todo`）、公告、课件列表和下载

**教务系统**：课表（含研究生）、考试、成绩和绩点、排名、培养方案完成情况、选课结果、教学周；全校开课查询（`fdu jw lessons`）和教学大纲（`fdu jw syllabus`：每周内容、考核方式和权重、教材、教学团队）

**课程回放**：iCourse 课程和讲次、课堂文字稿；学校审核期内的回放如实说明未开放

**教室**：`fdu rooms day` 各教学楼每间教室的座位、现在的状态、全天的课和临时借用、空闲时段（给 AI 判断用的完整数据）；`fdu rooms free` 只列空教室

**校园生活**：校园卡余额和消费记录统计、宿舍电量、体育场馆空闲时段、图书馆在馆人数、文献检索、在借的书和借阅历史

**其他**：学校和院系官网通知、树洞和蛋壳课评、学生邮箱（IMAP 只读）

**工具**
- `fdu mcp`：MCP 服务（全部只读命令都是工具，标注了隐私数据）
- Claude Code 插件和 Codex / Claude Code 技能
- `fdu help`：按服务分组的帮助；`fdu doctor`：检查环境、网络和登录
- 只读查询的本地缓存（`--cached`，联网失败时附上上次的结果）
- `fdu dev capture`：录制学校系统页面的接口结构（去掉具体内容），用来接入新系统

**登录**：复旦统一身份认证在浏览器里由本人完成，程序不碰密码；经 WebVPN 的请求在浏览器里发送；教室系统、图书馆借阅、树洞、邮箱分别登录
