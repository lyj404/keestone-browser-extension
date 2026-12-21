**中文** | [English](README.md)

# KeeStone 浏览器扩展

在 Windows、Linux 和 macOS 上通过 Chrome 或 Chromium 连接正在运行的 KeeStone。扩展支持按当前站点匹配账号、自动填充登录表单、复制 TOTP 和生成密码。桌面端负责解锁和维护 KDBX。已配对的扩展可以在密码库锁定时生成密码。

## 构建和安装

从 [GitHub 最新发布页](https://github.com/lyj404/keestone-browser-extension/releases/latest)下载 `KeeStone-Browser-Extension-v*.zip` 并解压。也可以用 Node.js 20 或更新版本在仓库根目录运行以下命令，从源码构建。

```text
npm ci
npm run build
```

1. 按 KeeStone 桌面仓库的[原生宿主安装说明](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host)注册宿主。打开 Chrome 或 Chromium 的 `chrome://extensions`，启用开发者模式，选择「加载已解压的扩展程序」，选中 `dist` 或 ZIP 解压后包含 `manifest.json` 的目录。
2. 启动 KeeStone，打开并解锁密码库。进入「设置 → 通用」，开启「浏览器集成」，创建并复制配对码。
3. 打开扩展弹窗，粘贴配对码并点击「配对」。在「为已保存的网站自动填充」旁点击「开启」，一次性授权扩展访问 HTTPS 网站。之后添加网址无需重新授权，也可以在同一位置关闭自动填充。

更新时，将新版 ZIP 解压到原来的扩展目录，再到 `chrome://extensions` 点击 KeeStone 的「重新加载」。

桌面端未连接时，可在扩展弹窗点击「启动 KeeStone」。此功能需要支持启动的原生宿主。请在桌面端解锁密码库，然后重新打开或刷新扩展弹窗。

## 生成并保存网站账号

1. 解锁 KeeStone 密码库，在 HTTP 或 HTTPS 网站打开扩展，展开「密码生成器」，点击「为此网站生成并复制」。
2. 在网站粘贴密码，完成登录或注册。回到原标签页的同一站点，再打开扩展。
3. 核对或修改标题和账号，选择密码库分组，再点击「保存到 KeeStone」。

草稿保留 15 分钟，关闭标签页时会清除。原密码库自动锁定后，解锁同一个密码库即可继续保存。此功能需要支持保存的桌面端和扩展版本。

## 登录成功后保存账号

打开扩展，开启「登录成功后询问是否保存」，并授予网站访问权限。要在 HTTP 网站使用保存提示，请在该网站打开扩展并允许 HTTP 访问。解锁 KeeStone 后照常登录。扩展识别到已登录界面时，会在网页上打开保存表单。核对预填的标题和账号，直接选择分组并保存。

点击「此网站永不保存」可关闭当前站点的保存提示。之后可在同一站点的扩展弹窗中点击「恢复此网站的保存提示」。设置按协议、主机名和端口生效。网站需要提供可识别的已登录界面，例如退出登录按钮。跨站登录和浏览器限制扩展访问的页面可能无法识别。

## 填充条件

在 KDBX 条目的 URL 字段中保存带 `https://` 的地址，多个地址可用换行或分号分隔。每个地址按主机名和端口独立匹配。国际化域名使用浏览器的 ASCII（Punycode）形式。

自动填充支持顶层 HTTPS 页面中通过 POST 提交给当前站点的登录表单、可识别的 Angular 登录表单，以及能明确识别账号、密码和登录按钮的 JavaScript 登录区域。扩展按当前页面的主机名和端口查找匹配条目。解锁密码库后，点击网页上的账号或密码输入框，在下拉框里选择要填入的账号。Chrome 自带提示挡住列表时，可以点输入框右上方的「KeeStone」按钮打开。只有一个匹配账号或浏览器已预填密码时，也可以打开下拉框。选中 KeeStone 账号后会替换表单里的账号和密码。也可以用方向键和 Enter 选择，按 Esc 关闭。提交由用户完成。

从旧版升级时，已有的单站设置会在开启全局自动填充前继续生效。也可以在扩展弹窗中关闭已有单站设置。

## 卸载

在 KeeStone 中撤销配对，在浏览器中移除扩展。如需一并移除桌面连接，按[原生宿主安装说明](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host)卸载宿主。

## 自动检查

```bash
npm test
```

扩展 ID 由 `manifest.json` 中的公钥决定。若为发布切换公钥，请同步更新本仓库的 `extension-id.txt` 以及 KeeStone 桌面仓库中原生宿主的 `extension-id.txt`。

## 发布

更新 `manifest.json` 中的版本号，推送与其一致的 `v<版本号>` 标签。GitHub Actions 会运行测试，并将浏览器扩展 ZIP 附到对应的 GitHub Release。手动运行「Package browser extension」也可以生成供检查的构建产物。
