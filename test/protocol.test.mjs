import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {globalAutoFillMatch, httpSavePromptsMatch, httpsOrigin, legacyAutoFillSite, webOrigin} from '../dist/js/protocol.js';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('manifest is bound to the host allowlist and has scoped page access', () => {
  const manifest = JSON.parse(read('dist/manifest.json'));
  const prefix = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32);
  const id = [...prefix].map((n) => String.fromCharCode(97 + Number.parseInt(n, 16))).join('');
  assert.equal(id, read('extension-id.txt').trim());
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.optional_host_permissions, [globalAutoFillMatch, httpSavePromptsMatch]);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.externally_connectable, undefined);
});

test('legacy single-site registrations retain their exact origin identifiers', () => {
  const first = legacyAutoFillSite('https://Example.com/login');
  const alternate = legacyAutoFillSite('https://example.com:8443/login');
  assert.equal(first.match, 'https://example.com/*');
  assert.equal(first.id, 'autofill-aHR0cHM6Ly9leGFtcGxlLmNvbTo0NDM');
  assert.equal(alternate.match, first.match);
  assert.notEqual(alternate.id, first.id);
  assert.deepEqual(legacyAutoFillSite('https://example.com:443/next'), first);
  assert.equal(legacyAutoFillSite('http://example.com'), null);
  assert.equal(legacyAutoFillSite('https://*/'), null);
});

test('browser origin uses the browser-normalized HTTPS host and effective port', () => {
  assert.equal(httpsOrigin('https://Example.com/path?value=1#section'), 'https://example.com:443');
  assert.equal(httpsOrigin('https://example.com:8443'), 'https://example.com:8443');
  assert.equal(httpsOrigin('https://[::1]'), 'https://[::1]:443');
  assert.equal(httpsOrigin('http://example.com'), null);
  assert.equal(httpsOrigin('https://example.com:65536'), null);
  assert.equal(httpsOrigin('https://example.com@other.example/'), null);
  assert.equal(httpsOrigin('chrome://settings'), null);
  assert.equal(webOrigin('http://Example.com/path'), 'http://example.com:80');
  assert.equal(webOrigin('http://[::1]:8080/login'), 'http://[::1]:8080');
  assert.equal(webOrigin('http://user@example.com'), null);
});
