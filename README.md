# Reter Nav Pro

Reter Nav Pro 是一个可自托管的导航站，包含分类导航、站内搜索、快捷访问、品牌配置和可选 AI 助手。应用使用 Node.js 提供前后端服务，SQLite 保存导航、管理员账号和站点配置。

- GitHub: https://github.com/zu-ke/reter-nav-pro
- Docker Hub: https://hub.docker.com/r/zukedog/reter-nav-pro

## Docker Compose 部署

将 `docker-compose.yml` 和 `.env.example` 放到同一目录，并复制环境变量示例。

```bash
cp .env.example .env
# 编辑 .env，至少修改 STARSHIP_ALLOWED_HOST

docker compose config --quiet
docker compose pull
docker compose up -d

docker compose ps
```

首次访问时设置管理员密码。管理员密码只保存在数据卷中，忘记密码时可在管理后台修改，或按维护流程重置数据卷。

### `.env` 示例

```dotenv
# 直接使用主机端口时填写 18080
# 使用同机 Nginx 反代时建议绑定到本机
HOST_PORT=127.0.0.1:18080

# 必须填写浏览器实际访问的 Host，可用英文逗号配置多个入口
STARSHIP_ALLOWED_HOST=https://nav.example.com

# Docker Hub 镜像标签，可使用 latest 或固定版本标签
IMAGE_TAG=latest
```

常见配置：

| 访问方式 | `HOST_PORT` | `STARSHIP_ALLOWED_HOST` |
| --- | --- | --- |
| 本机 `http://localhost:18080` | `18080` | `localhost:18080` |
| 公网 IP 直连 | `18080` | `203.0.113.10:18080` |
| 域名 HTTPS 443，由 Nginx 反代 | `127.0.0.1:18080` | `https://nav.example.com` |
| 域名 HTTPS 8443，由 Nginx 反代 | `127.0.0.1:18080` | `https://nav.example.com:8443` |
| 同时保留 IP 和域名 | `18080` | `203.0.113.10:18080,https://nav.example.com` |

规则：

- 多个入口使用英文逗号分隔。
- 省略协议表示 HTTP。HTTPS 入口必须写 `https://`。
- HTTP 默认端口是 80，HTTPS 默认端口是 443。其他端口必须写出。
- 不要填写路径、通配符、末尾斜杠或用户信息。
- 同一个 Host 不能同时配置 HTTP 和 HTTPS。

### 更新镜像

```bash
docker compose pull reter-nav
docker compose up -d --force-recreate reter-nav
```

数据保存在 Compose 卷 `reter-nav-data` 中。升级时保留该卷，不要执行 `docker compose down -v`。

离线导入镜像：

```bash
docker load -i reter-nav-pro.tar
docker compose up -d --force-recreate --pull never reter-nav
```

## Nginx 反向代理

应用在同一台主机的 `127.0.0.1:18080` 运行时，可以使用以下配置。将域名和证书路径替换为实际值。

```nginx
server {
    listen 80;
    server_name nav.example.com;
    return 301 https://nav.example.com$request_uri;
}

server {
    listen 443 ssl;
    server_name nav.example.com;

    ssl_certificate     /etc/letsencrypt/live/nav.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nav.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:18080;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 300s;
        client_max_body_size 128m;
    }
}
```

`proxy_set_header Host $http_host` 必须保留，这样应用才能校验浏览器访问的域名和端口。`X-Forwarded-Proto` 用于识别 HTTPS 会话并设置安全 Cookie。

修改 Nginx 后检查并重载：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

### “仅支持本机访问”或 403

1. 检查 `.env` 中 `STARSHIP_ALLOWED_HOST` 是否与浏览器地址完全一致，包括协议和非默认端口。
2. 检查 Nginx 是否传递 `Host $http_host`。
3. HTTPS 站点必须配置 `https://` 入口，不能只写裸域名。
4. 修改 `.env` 后执行 `docker compose up -d --force-recreate reter-nav`。
5. 确认没有执行 `docker compose down -v`，否则会删除数据卷。

## 管理和 AI

首次访问完成管理员初始化后，所有站点、品牌和 AI 配置都从“管理”入口修改。AI 配置支持基础 URL、令牌、模型发现和模型选择。令牌只保存在服务端加密配置中，不会写入前端静态文件。

AI 兼容性取决于上游服务商的协议。开启图片、联网搜索、思考模式或流式输出前，请确认所选模型和上游网关支持对应能力。

## 本地开发

```bash
npm ci
npm run dev
npm test
npm run build
```

## GitHub Actions 和 Docker Hub

仓库中的 `.github/workflows/docker-publish.yml` 会在 `main` 分支或 `v*` 标签推送时运行测试并构建镜像。需要在 GitHub 仓库设置以下 Actions secrets：

- `DOCKERHUB_USERNAME`：Docker Hub 用户名
- `DOCKERHUB_TOKEN`：Docker Hub Access Token

工作流会推送 `latest`、分支、标签和提交 SHA 镜像标签。公开仓库不应提交 `.env`、令牌、密码、私钥或真实数据库文件。