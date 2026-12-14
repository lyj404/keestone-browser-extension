**中文** | [English](README.md)

# KeeStone 浏览器扩展

在 Windows、Linux 和 macOS 上通过 Chrome 或 Chromium 连接正在运行的 KeeStone。扩展支持按当前站点匹配账号、自动填充登录表单、复制 TOTP 和生成密码。桌面端负责解锁和维护 KDBX。已配对的扩展可以在密码库锁定时生成密码。

## 构建和安装

从 [GitHub Releases](https://github.com/lyj404/keestone-browser-extension/releases) 下载 `KeeStone-Browser-Extension-v*.zip` 并解压。也可以用 Node.js 20 或更新版本在仓库根目录运行以下命令，从源码构建。

```text
npm ci
npm run build
```

1. 按 KeeStone 桌面仓库的[原生宿主安装说明](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host)注册宿主。打开 Chrome 或 Chromium 的 `chrome://extensions`，启用开发者模式，选择「加载已解压的扩展程序」，选中 `dist` 或 ZIP 解压后包含 `manifest.json` 的目录。
2. 启动 KeeStone，打开并解锁密码库。进入「设置 → 通用」，开启「浏览器集成」，创建并复制配对码。
3. 打开扩展弹窗，粘贴配对码并点击「配对」。在「为已保存的网站自动填充」旁点击「开启」，一次性授权扩展访问 HTTPS 网站。之后添加网址无需重新授权，也可以在同一位置关闭自动填充。

更新时，将新版 ZIP 解压到原来的扩展目录，再到 `chrome://extensions` 点击 KeeStone 的「重新加载」。

## 填充条件

在 KDBX 条目的 URL 字段中保存带 `https://` 的地址，多个地址可用换行或分号分隔。每个地址按主机名和端口独立匹配。国际化域名使用浏览器的 ASCII（Punycode）形式。

自动填充支持顶层 HTTPS 页面中通过 POST 提交给当前站点的登录表单，也支持能明确识别账号、密码和登录按钮的 JavaScript 登录区域。扩展按当前页面的主机名和端口查找匹配条目。如果密码库已解锁、只有一个匹配账号且字段为空，扩展会自动填入凭据。多个账号匹配时，在扩展弹窗中选择要填入的账号。提交由用户完成。

从旧版升级时，已有的单站设置会在开启全局自动填充前继续生效。也可以在扩展弹窗中关闭已有单站设置。

## 卸载

在 KeeStone 中撤销配对，在浏览器中移除扩展。如需一并移除桌面连接，按[原生宿主安装说明](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host)卸载宿主。

## 自动检查

```bash
npm test
```

扩展 ID 由 `manifest.json` 中的公钥决定。若为发布切换公钥，请同步更新本仓库的 `extension-id.txt` 以及 KeeStone 桌面仓库中原生宿主的 `extension-id.txt`。

## 发布

更新 `manifest.json` 中的版本号，推送与其一致的 `v` 标签，例如 `v0.1.0`。GitHub Actions 会运行测试，并将浏览器扩展 ZIP 附到对应的 GitHub Release。手动运行「Package browser extension」也可以生成供检查的构建产物。
