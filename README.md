[中文](README_ZH.md) | **English**

# KeeStone Browser Extension

Connect Chrome or Chromium to a running KeeStone desktop app on Windows, Linux, or macOS. The extension matches logins to the current site, autofills sign-in fields, copies TOTP codes, and generates passwords. KeeStone manages and unlocks the KDBX vault. A paired extension can generate passwords while the vault is locked.

## Installation

Download `KeeStone-Browser-Extension-v*.zip` from the [latest GitHub release](https://github.com/lyj404/keestone-browser-extension/releases/latest) and extract it. To build from source, run the following commands at the extension repository root with Node.js 20 or later.

```sh
npm ci
npm run build
```

1. Register the native host by following the [KeeStone native host setup guide](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host). Open `chrome://extensions`, turn on **Developer mode**, and select **Load unpacked**. Choose `dist` if you built from source, or the extracted directory containing `manifest.json`.
2. Start KeeStone and unlock your vault. Open **Settings → General**, enable **Browser integration**, and create a pairing code.
3. Open the extension popup, paste the code, and select **Pair**. To use autofill, turn on **Autofill for saved sites** and grant access to HTTPS sites once. New saved sites use the same setting.

To update an unpacked installation, extract the new ZIP into the same extension directory and select **Reload** on the KeeStone card in `chrome://extensions`.

When the desktop app is disconnected, select **Start KeeStone** in the popup. This requires a native host version that supports launching KeeStone. Unlock your vault in the desktop app, then reopen or refresh the popup.

## Generate and save a website login

1. Unlock your KeeStone vault and open the extension on an HTTP or HTTPS website. Under **Password generator**, select **Generate and copy for this site**.
2. Paste the generated password on the site and finish signing in or registering. Return to the same site in the original tab and reopen the extension.
3. Confirm or edit the title and username, choose a vault group, and select **Save to KeeStone**.

The draft is available for 15 minutes and clears when you close the tab. If KeeStone locks during sign-in, unlock the same vault to resume. Saving requires a desktop app and extension that both support this feature.

## Save after signing in

Enable **Ask to save after signing in** in the extension and grant site access. To use save prompts on an HTTP site, open the extension there and grant HTTP access. Unlock KeeStone and sign in as usual. When KeeStone recognizes the authenticated page, it opens a form with the title and username already filled in. Choose a group and save the entry directly from the form.

Choose **Never save for this site** to turn off save prompts for the current site. To restore prompts, open the popup on that site and choose **Resume saving prompts for this site**. The setting applies to the site's scheme, hostname, and port. The site must expose a recognizable signed-in interface, such as a sign-out control. Cross-site sign-ins and browser-restricted pages may be unavailable.

## Autofill

Save an `https://` address in the entry's URL field. Separate multiple addresses with line breaks or semicolons. KeeStone matches the hostname and port of each address. Use the ASCII (Punycode) form for internationalized domains.

Autofill supports top-level HTTPS pages with a sign-in form that submits a POST to the current site, a recognized Angular form, or a JavaScript sign-in panel with identifiable fields and a sign-in control. Unlock the vault, then click the username or password field and choose a saved account from the dropdown. If Chrome's suggestions cover the dropdown, use the **KeeStone** button above the field. The dropdown appears even when only one account matches or the browser has already filled the password. Choosing a KeeStone account replaces the existing sign-in details. You can also use the arrow keys and Enter to choose an account, or Escape to close the dropdown. Submit the form in the browser when ready.

Site-specific settings from older releases continue working until you enable global autofill. You can also turn off those site settings in the popup.

## Uninstall

Revoke the pairing in KeeStone and remove the extension from the browser. To remove the desktop connection as well, follow the [native host setup guide](https://github.com/lyj404/keestone/tree/main/native/keestone-browser-host).

## Development and releases

```sh
npm test
```

The public key in `manifest.json` determines the extension ID. If the key changes for distribution, update `extension-id.txt` here and the corresponding file in the KeeStone native host directory.

To publish a ZIP on GitHub, update the version in `manifest.json` and push the matching `v<version>` tag. GitHub Actions runs the tests and attaches the ZIP to the GitHub Release. Run **Package browser extension** manually to generate a workflow artifact for testing.
