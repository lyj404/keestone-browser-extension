[中文](README_ZH.md) | **English**

# KeeStone Browser Extension

Connect Chrome or Chromium to a running KeeStone desktop app on Windows, Linux, or macOS. The extension matches logins to the current site, autofills sign-in fields, copies TOTP codes, and generates passwords. KeeStone manages and unlocks the KDBX vault. A paired extension can generate passwords while the vault is locked.

## Installation

Download `KeeStone-Browser-Extension-v*.zip` from [GitHub Releases](https://github.com/lyj404/keestone-browser-extension/releases) and extract it. To build from source, run the following commands at the extension repository root with Node.js 20 or later.

```sh
npm ci
npm run build
```

1. Register the native host by following the [KeeStone native host setup guide](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host). Open `chrome://extensions`, turn on **Developer mode**, and select **Load unpacked**. Choose `dist` if you built from source, or the extracted directory containing `manifest.json`.
2. Start KeeStone and unlock your vault. Open **Settings → General**, enable **Browser integration**, and create a pairing code.
3. Open the extension popup, paste the code, and select **Pair**. To use autofill, turn on **Autofill for saved sites** and grant access to HTTPS sites once. New saved sites use the same setting.

To update an unpacked installation, extract the new ZIP into the same extension directory and select **Reload** on the KeeStone card in `chrome://extensions`.

## Autofill

Save an `https://` address in the entry's URL field. Separate multiple addresses with line breaks or semicolons. KeeStone matches the hostname and port of each address. Use the ASCII (Punycode) form for internationalized domains.

Autofill works in top-level HTTPS pages with a sign-in form that submits a POST to the current site, or with a JavaScript login panel whose account field, password field, and sign-in control can be identified. KeeStone autofills empty fields when the vault is unlocked and exactly one saved account matches. If several accounts match, select one in the extension popup. Submit the form in the browser when ready.

Site-specific settings from older releases continue working until you enable global autofill. You can also turn off those site settings in the popup.

## Uninstall

Revoke the pairing in KeeStone and remove the extension from the browser. To remove the desktop connection as well, follow the [native host setup guide](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host).

## Development and releases

```sh
npm test
```

The public key in `manifest.json` determines the extension ID. If the key changes for distribution, update `extension-id.txt` here and the corresponding file in the KeeStone native host directory.

To publish a ZIP on GitHub, update the version in `manifest.json` and push the matching version tag, such as `v0.1.0`. GitHub Actions runs the tests and attaches the ZIP to the GitHub Release. Run **Package browser extension** manually to generate a workflow artifact for testing.
