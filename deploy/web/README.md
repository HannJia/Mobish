# 网页版部署说明（app.mobish.cn）

网页版是纯静态网站：`npm run build:web` 生成的 `dist-web/` 放到服务器上，由 Nginx 提供，不需要后端程序。打算放在作者的香港服务器上。

**动服务器前先征得作者同意，并按第 1 步备份。** 这台服务器上还有同步服务和其他业务，下面每一步都只新增文件，不改、不停用已有的站点。

文件对应关系：

| 本仓库 | 服务器 |
| --- | --- |
| `deploy/web/nginx/mobish-app.conf` | `/etc/nginx/sites-available/mobish-app`，链接到 `sites-enabled/`（服务器用 `conf.d/` 的话放 `/etc/nginx/conf.d/mobish-app.conf`） |
| `deploy/web/nginx/mobish-app-headers.conf` | `/etc/nginx/snippets/mobish-app-headers.conf` |
| `npm run build:web` 生成的 `dist-web/` | `/var/www/mobish-app/releases/<时间>-<版本>/`，`current` 指向当前版本，`previous` 指向上一个 |

配置里定好的几件事：

- **安全策略由响应头下发。** 网页版构建会删掉 `index.html` 里的那一行，因为页面里写的管不到 OCR 和 PDF 解析用的后台线程。`scripts/deploy-web.test.ts` 会核对它和 `index.html` 是否一致：以后改了 `index.html` 的安全策略，要同步改 `mobish-app-headers.conf`。
- **缓存**：带哈希的 `assets/` 长期缓存；`index.html`、OCR 和 PDF 解析文件每次向服务器确认（没变时只回 304）；`version.json` 不缓存，软件靠它发现新版本、提示刷新。
- **新旧版本交替**：切换版本后，还开着旧页面的人会按需加载旧版本的代码，`assets/` 里找不到时去 `previous` 里找，避免页面报错。
- **文件类型写在配置里**：旧版 Nginx 自带的类型表没有 `.mjs` 和 `.wasm`，会导致 PDF 解析和本地数据库加载失败。上传脚本会检查构建产物里有没有配置没登记的扩展名。

## 0. 只读盘点（不改任何东西）

登录服务器后：

```bash
nginx -v
sudo nginx -T 2>/dev/null | grep -nE 'server_name|listen|root|include' | head -80
ls /etc/nginx/sites-enabled /etc/nginx/conf.d
ls /opt/novel-certbot/bin/certbot /etc/letsencrypt/live/
df -h /var/www
```

确认：没有别的站点已经用了 `app.mobish.cn`；80 端口的证书验证目录是 `/var/www/html`（同步服务的 `server/deploy/nginx.conf` 是这样配的，实际不同就把 `mobish-app.conf` 里那一行和第 4 步的 `-w` 一起改掉）。

## 1. 备份

```bash
sudo tar -czf ~/nginx-backup-$(date +%Y%m%d%H%M).tar.gz /etc/nginx
```

## 2. DNS

在 `mobish.cn` 的 DNS 解析里加一条 A 记录：名称 `app`，内容是香港服务器的公网 IP（用 Cloudflare 的话代理状态设为「仅 DNS」）。生效后在本机检查：

```powershell
nslookup app.mobish.cn 1.1.1.1
```

## 3. 网站目录

把 `<登录用户>` 换成上传时用的用户：

```bash
sudo mkdir -p /var/www/mobish-app/releases
sudo chown -R <登录用户>: /var/www/mobish-app
```

## 4. 证书

同步服务的 80 端口配置已经对所有域名开放了 `/.well-known/acme-challenge/`，所以不用先改 Nginx 就能申请：

```bash
sudo /opt/novel-certbot/bin/certbot certonly --webroot -w /var/www/html \
  --cert-name mobish-app -d app.mobish.cn
sudo /opt/novel-certbot/bin/certbot renew --dry-run --cert-name mobish-app
```

同步服务的 `novel-cert-renew.timer` 每天两次运行 `certbot renew`，会一起续期这张证书并重载 Nginx。服务器上没有这个 certbot 时，用系统的 `certbot`，它自带续期定时任务。

## 5. 启用站点

在本机上传两个配置文件：

```powershell
scp deploy\web\nginx\mobish-app.conf deploy\web\nginx\mobish-app-headers.conf <登录用户>@<服务器>:/tmp/
```

在服务器上：

```bash
sudo install -m 644 /tmp/mobish-app-headers.conf /etc/nginx/snippets/mobish-app-headers.conf
sudo install -m 644 /tmp/mobish-app.conf /etc/nginx/sites-available/mobish-app
sudo ln -s /etc/nginx/sites-available/mobish-app /etc/nginx/sites-enabled/mobish-app
sudo nginx -t && sudo systemctl reload nginx
```

`nginx -t` 报错时先 `sudo rm /etc/nginx/sites-enabled/mobish-app`，把报错发给开发者，不要重载。还没上传网站时打开 `https://app.mobish.cn` 是 404，属于正常。

## 6. 上传网站

在本机（PowerShell，仓库根目录）：

```powershell
npm run build:web
node scripts/deploy-web.mjs check
$env:MOBISH_APP_HOST = "<服务器 IP 或 ssh 配置里的别名>"
$env:MOBISH_APP_USER = "<登录用户>"
$env:MOBISH_APP_KEY = "$env:USERPROFILE\.ssh\<私钥文件名>"
node scripts/deploy-web.mjs upload --dry-run   # 先看会执行什么
node scripts/deploy-web.mjs upload
```

脚本先检查构建（是网页版构建、版本号和 `package.json` 一致、文件类型都登记过），再打包上传、在服务器上解包核对版本号，通过后才切换。每次保留最近 5 个版本。

本机想先看看效果：`npm run preview:web` 会用和服务器相同的安全响应头在 `http://localhost:4333` 打开 `dist-web/`。

## 7. 检查

```powershell
node scripts/deploy-web.mjs verify
```

它会核对首页、入口脚本、`version.json`、OCR 和 PDF 文件的缓存规则、文件类型、安全策略、线上版本号，以及 http 是否跳转到 https。

再用浏览器打开 `https://app.mobish.cn`，按 F12 看控制台没有红色的安全策略报错，然后试一遍：新建作品写一段、刷新后还在；知识库导入一个 PDF；用 OCR 识别一张图片；和一个服务商对话。

## 8. 回滚与撤下

```powershell
node scripts/deploy-web.mjs rollback   # current 和 previous 互换，再运行一次就换回来
```

要整个撤下网页版：在服务器上 `sudo rm /etc/nginx/sites-enabled/mobish-app && sudo nginx -t && sudo systemctl reload nginx`，其他站点不受影响。

## 以后发版

网页版和桌面版用同一个版本号，随桌面版正式发布一起更新（`docs/web-app-plan.md` 第 9 节），平时不单独部署：发版后 `npm run build:web`，再按第 6、7 步上传和检查。已打开的页面会在切回时发现新版本，提示保存后刷新。

## 还要作者决定的

- **对外开放前**：官网的「在线使用」入口（`mobish-site` 的 `features.webApp`）保持关闭。没有入口时，这个地址只是没公开，知道地址的人仍能打开。
- **备案**：`docs/web-app-plan.md` 第 9.1 节写的时候假设网页版放在大陆服务器。放在香港服务器上，不需要为它在大陆做接入备案；但 `mobish.cn` 的备案挂在腾讯云，官网放入口前要不要向腾讯云报备，请作者自己确认。
- **带宽**：首次打开要下载的代码和字体见 `docs/web-app-plan.md` 的部署记录；OCR 模型约 28 MB，只在用到时下载。香港服务器带宽小的话，在 `mobish-app.conf` 的 OCR 段加 `limit_rate`。
