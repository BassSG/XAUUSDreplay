/** Packs the clean installer: node server/codex-helper/build-kit.mjs. Only the files named here can get in. Never embeds account.txt or secrets. */
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zipSync} from 'fflate';
import {build} from 'vite';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '../..'), out = resolve(process.argv[2] ?? join(root, 'output/codex-vps-kit'));
// The zone plan shares the site's TypeScript and zod; bundled here so the installer needs no npm.
const built = await build({configFile: false, root, publicDir: false, logLevel: 'silent', ssr: {noExternal: true},
  build: {write: false, ssr: join(here, 'zone.ts'), target: 'node22', minify: false}});
const zone = (Array.isArray(built) ? built[0] : built).output[0].code;
const {version, product} = JSON.parse(readFileSync(join(here, 'kit/kit.json'), 'utf8'));
const files = {
  ...Object.fromEntries(['helper.mjs', 'codex.mjs', 'devices.mjs', 'siwc.mjs', 'opinion.mjs', 'page.html'].map(name => ['app/' + name, join(here, name)])),
  ...Object.fromEntries([
    'kit.json', 'common.ps1', 'check.ps1', 'install.ps1', 'configure-vps.ps1', 'configure-runtime.ps1', 'restore-backup.ps1', 'start.ps1', 'stop.ps1',
    'health.ps1', 'verify-vps.ps1', 'pair-device.ps1', 'list-devices.ps1', 'revoke-device.ps1', 'uninstall.ps1', 'open.ps1',
  ].map(name => ['scripts/' + name, join(here, 'kit', name)])),
  'open-helper.cmd': join(here, 'kit/open-helper.cmd'), 'README.md': join(here, 'kit/README.md'), LICENSE: join(root, 'LICENSE'),
};
const content = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, new Uint8Array(readFileSync(file))]));
content['app/zone.mjs'] = new TextEncoder().encode(zone);
const zip = zipSync(content, {level: 9, mtime: new Date('2026-01-01T00:00:00Z')}), name = `${product}-${version}.zip`;
mkdirSync(out, {recursive: true});
writeFileSync(join(out, name), zip);
const sum = createHash('sha256').update(zip).digest('hex');
writeFileSync(join(out, name + '.sha256'), `${sum}  ${name}\n`);
console.log(join(out, name), zip.length, 'bytes', sum);
