# 星舟导航

在本机管理常用网址、分类和快捷访问，也可以接入支持流式回答的 AI 服务。一个 Node.js 进程提供前端页面和后端接口，SQLite 保存导航、管理员和站点设置。**无需配置 AI 即可使用导航。**

[GitHub 源码](https://github.com/zu-ke/reter-nav-pro) · [Docker Hub 镜像](https://hub.docker.com/r/zukedog/reter-nav-pro)

[本机首页](http://127.0.0.1:3000/#/home) · [导航管理](http://127.0.0.1:3000/#/manage/links) · [站点品牌](http://127.0.0.1:3000/#/manage/brand) · [AI 服务](http://127.0.0.1:3000/#/manage/ai) · [前后端图文手册](http://127.0.0.1:3000/ai-guide.html)

服务尚未启动时，用浏览器打开 [本地手册文件](./public/ai-guide.html) 即可查看全部图示。请保留同级的 `docs/` 图片目录。跳转到应用和健康检查需要通过已启动的站点访问手册。

## 启动与升级

使用 **Node.js 22.18 或更新版本**。在含 `package.json` 的项目目录打开 PowerShell，按顺序执行命令，遇到错误先停止并检查提示。

### 首次从源码启动

```powershell
node --version
npm.cmd ci
npm.cmd run build
npm.cmd start
```

1. 看到启动地址后保持窗口打开。访问 [健康检查](http://127.0.0.1:3000/api/health)，应显示 `"ok":true`，再打开 [首页](http://127.0.0.1:3000/)。若修改了 `PORT`，请按终端实际端口访问。
2. 新库会显示「设置管理员密码」。输入两次相同的 8–128 位密码，点击「创建管理员密码」。已有管理员时只需在登录页输入原密码。登录会话有效时可直接进入首页。
3. 服务只监听 `127.0.0.1`，仅在运行服务的电脑上打开。手册中的手机图演示窄屏布局，其他设备不能直接访问这台电脑的回环地址。

已安装依赖并完成构建后，日常启动可双击 [start-local.cmd](./start-local.cmd) 或运行 `npm.cmd start`，停止时在服务窗口按 `Ctrl+C`。启动脚本会读取可选的 `.env`，不会自动构建前端。

### 从已有版本升级

1. 暂停编辑，在旧项目目录按下方「备份与恢复」完成一次备份，核对同一时间戳的两个文件。用 `Ctrl+C` 停止旧服务。
2. 更新程序文件，保留原数据目录、匹配的 `.sqlite.key` 和本机 `.env`。若换了项目目录，启动前将 `STARSHIP_DATA` 指向原数据目录的绝对路径。不要把新库或示例配置覆盖到旧目录。
3. 在更新后的项目目录执行下面三条命令。即使已有 `dist/` 也要重新构建，让前端、手册和 `public/docs/` 中的图片同时更新。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

4. 核对健康检查、原管理员登录、收藏和自建网址。进入「导航管理」检查「站点品牌」和「AI 服务」。新库推荐分类只在初始化时生成，已有目录以原数据为准。

> **升级后意外看到「设置管理员密码」时，请先停止服务。** 核对当前项目路径、`STARSHIP_DATA` 和原有数据库所在目录。确认前不要创建新管理员或覆盖原文件。

### 使用 Docker Compose 部署

在项目根目录保存以下 `docker-compose.yml`，并根据需要调整端口和允许访问的主机名。数据保存在 Docker 命名卷 `reter-nav-data` 中。

```yaml
services:
  reter-nav:
    image: zukedog/reter-nav-pro:${IMAGE_TAG:-latest}
    container_name: reter-nav-pro
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: "3000"
      STARSHIP_BIND_HOST: 0.0.0.0
      STARSHIP_DATA: /data
      STARSHIP_ALLOWED_HOST: ${STARSHIP_ALLOWED_HOST:-localhost:18080}
    ports:
      - "${HOST_PORT:-18080}:3000"
    volumes:
      - reter-nav-data:/data
    healthcheck:
      test:
        - CMD
        - node
        - -e
        - "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 15s

volumes:
  reter-nav-data:
```

复制 `.env.example` 为 `.env`，按访问地址调整端口和主机名。首次打开站点时设置管理员密码。

```bash
docker compose pull
docker compose up -d
docker compose ps
```

打开 `http://localhost:18080/`。服务器部署时，将 `STARSHIP_ALLOWED_HOST` 改成浏览器使用的 `主机名或IP:端口`。查看日志运行 `docker compose logs -f reter-nav`，停止服务运行 `docker compose down`。命名卷会保留站点数据。
#### GitHub Actions 发布到 Docker Hub

仓库工作流 `.github/workflows/docker-publish.yml` 会在 `main` 分支推送、推送 `v*` 标签或手动触发时构建并推送镜像。镜像路径为 `docker.io/<Docker Hub 用户名>/reter-nav-pro`，默认分支会更新 `latest` 标签，Git 标签会生成对应版本标签，同时保留提交 SHA 标签。

在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 添加以下仓库密钥。Docker Hub 建议创建仅用于自动发布的 Access Token，并设置为发布权限。

| Secret 名称 | 内容 |
| --- | --- |
| `DOCKERHUB_USERNAME` | Docker Hub 用户名 |
| `DOCKERHUB_TOKEN` | Docker Hub Access Token |

配置完成后向 `main` 推送即可开始发布。可在 GitHub 仓库的 **Actions** 页面查看构建结果。不要将 Docker Hub Token 写入 Compose、README、源代码或提交记录。

## 按图操作

### 1. 查找并整理网址

![桌面首页的站内搜索、快捷访问和导航管理](./public/docs/guide-home-desktop.webp)

*图 1　桌面首页。顶栏进入管理和助手，中间搜索，下面是快捷访问和分类预览。*

1. 按 `Ctrl+K` 聚焦搜索，选择「站内」，输入名称或关键词，用方向键选择后按 `Enter`。点分类右侧「查看全部」可浏览完整列表。
2. 点击顶栏「添加网址」，填写名称、分类与网址后点「确认添加」。回到站内搜索，核对新条目。
3. 点「快捷访问」右侧的「编辑」添加或拖动排序，点「保存」后刷新确认。窄屏从左上角菜单进入「导航管理」，星光图标打开助手。[查看桌面与移动图示](./public/ai-guide.html#home)

### 2. 管理站点品牌

![品牌设置页的标题、Logo、标签页图标和保存按钮](./public/docs/guide-brand.webp)

*图 2　「导航管理 → 站点品牌」的预览区同时显示浏览器标签和应用标题。*

1. 管理员填写不超过 32 个字符的站点标题。选用可公开展示的本地 PNG、JPEG 或 WebP。站点 Logo 最大 256 KiB，标签页图标最大 128 KiB。
2. 预览后点「保存品牌」，刷新并核对顶栏和浏览器标签。退出登录也能看到品牌。未单独设置标签页图标时沿用站点 Logo，两者都未上传时使用内置图标。
3. 需要还原时点「恢复默认」，再点「保存品牌」。[查看首次设置、登录和品牌示例](./public/ai-guide.html#quick-start)

### 3. 接入并试用 AI 助手

![AI 服务设置页，启用图片输入复选框位于保存按钮上方](./public/docs/guide-ai-config.webp)

*图 3　「导航管理 → AI 服务」。示例使用模拟模型和测试数据，图片输入默认关闭。*

1. 填写服务商给出的 HTTPS 基础地址、模型名称和 API 密钥。仅支持标准端口 443，地址填写到版本路径，服务端会追加 `/chat/completions`。同域名留空可保留现有密钥。换域名须填新密钥或勾选「清除当前密钥」。
2. 点「保存 AI 配置」，打开顶栏「AI 助手」。先取消「关联导航」，发一句简单的问题，确认收到完整回复。「已配置」只说明格式有效。
3. 确认服务商与模型支持 Chat Completions 流式响应和 `image_url` 内嵌图片后，再勾选「启用图片输入」并保存。更换模型或地址后需要重新确认。看到「已配置 · 图文」时可选择或粘贴本地 PNG、JPEG、WebP，每次最多 2 张，每张最多 2 MiB。
4. 核对预览，点缩略图的叉号移除误选图片。按 `Enter` 发送，`Shift+Enter` 换行，生成中点方形按钮停止。「重试」会重发原问题及图片。详见[发送、停止与重试](./public/ai-guide.html#frontend)和[错误排查](./public/ai-guide.html#troubleshooting)。

**发送前请检查隐私。** 当次问题、图片和最近完成的问答文本会发给服务商。「关联导航」默认勾选，还会附上网址、名称和简介。关闭或清空助手会移除窗口内的对话，无法撤回已发送的数据。本站不把聊天记录和附件写入数据库。服务商的保留和计费规则请另行确认。

## 备份与恢复

默认数据目录为项目下的 `data/`。`starship.sqlite` 保存导航、管理员、品牌和加密的 AI 配置，`starship.sqlite.key` 用于解密。管理员密码使用 scrypt 哈希保存，登录状态由 HttpOnly 会话 Cookie 管理。

### 备份

1. 可以在服务运行时另开 PowerShell，进入同一项目目录。使用默认 `data/` 时直接运行下方命令。**备份脚本不会自动加载 `.env`**。若启动时使用了自定义数据目录，请先在备份窗口设置相同的 `$env:STARSHIP_DATA`，值为目录的绝对路径。

```powershell
npm.cmd run backup
```

2. 看到「已备份并验证」后，在 `backups/` 核对同一时间戳的 `starship-<时间戳>.sqlite` 和 `starship-<时间戳>.sqlite.key`。需要指定备份位置时可改用 `npm.cmd run backup -- .\my-backups`。
3. 将两个文件成对保存在受限的备份位置。备份包含已提交的写入并移除了登录会话。请勿单独删除密钥文件、分享备份，或将数据和备份放进 `public/`、`dist/` 或版本库。

### 恢复

1. 停止服务，保留现有完整数据目录和原始备份。准备一个新的空目录，避免混入旧库的 `-wal`、`-shm` 文件。
2. 将同一组备份复制到空目录，分别命名为 `starship.sqlite` 和 `starship.sqlite.key`。不要混用不同备份的密钥。
3. 把 `STARSHIP_DATA` 指向恢复目录，用 `npm.cmd start` 启动。用备份时的管理员密码重新登录，核对原网址、品牌和 AI 配置。确认无误后，后续启动和备份也要使用这个目录。

## 开发与验证

在独立 PowerShell 窗口中使用单独的测试目录。先按首次启动步骤安装依赖，然后执行以下命令。

```powershell
$env:STARSHIP_DATA = ".cache/dev-data"
npm.cmd test
npm.cmd run dev
```

开发服务默认使用 `http://127.0.0.1:5173/`。完成后按 `Ctrl+C` 并关闭该窗口，避免日常启动继承测试目录。配置字段、请求限制和流式错误说明见[后端接口与限制](./public/ai-guide.html#backend)。
