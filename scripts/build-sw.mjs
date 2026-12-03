import {readdir, readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

const base = '/XAUUSDreplay/';
const indexFile = 'index.html';

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const file = path.join(dir, entry.name);
    files.push(...(entry.isDirectory() ? await walk(file) : [file]));
  }
  return files;
}

const template = await readFile(new URL('./replay-sw.js', import.meta.url), 'utf8');
const files = (await walk('dist')).map(file => path.relative('dist', file).split(path.sep).join('/'))
  .filter(file => !file.startsWith('data/') && !file.startsWith('brand/') && file !== 'sw.js' && file !== '.nojekyll');
files.push('data/catalog.json', 'data/catalog-v2.json');
files.sort();
const indexPath = path.join('dist', indexFile);
const index = (await readFile(indexPath, 'utf8')).replace(/<meta name="ebw-release" content="[a-f0-9]{12}">/, '');
if (!index.includes('</head>')) throw Error('Cannot stamp the app shell release');

const hash = createHash('sha256').update(template);
for (const file of files) {
  const bytes = file === indexFile ? index : await readFile(path.join('dist', file));
  hash.update(file + '\0').update(createHash('sha256').update(bytes).digest());
}
const release = hash.digest('hex').slice(0, 12);
const stamp = '<meta name="ebw-release" content="' + release + '">';
await writeFile(indexPath, index.replace('</head>', stamp + '</head>'));
const constants = 'const SCOPE = ' + JSON.stringify(base) + ', RELEASE = ' + JSON.stringify(release) +
  ', SHELL = ' + JSON.stringify(files.map(file => base + file)) + ';\n';
await writeFile('dist/sw.js', constants + template);
await writeFile('dist/.nojekyll', '');
console.log('Offline shell prepared: ' + files.length + ' assets (' + release + ').');
