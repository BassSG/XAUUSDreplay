import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';

// UTF-8 Thai decoded as Windows-874 turns into runs such as U+0E40 U+0E18 (from bytes E0 B8).
const garbled = /(?:\u0e40[\u0e18\u0e19][^\x00-\x7f]?){2}|\u0e42\u20ac/;

test('source files contain no garbled Thai text', () => {
  const root = new URL('../src/', import.meta.url);
  const bad = readdirSync(root, {recursive: true})
    .map(name => String(name).replaceAll('\\', '/'))
    .filter(name => /\.(tsx?|css|pine)$/.test(name))
    .flatMap(name => readFileSync(new URL(name, root), 'utf8').split('\n')
      .flatMap((line, i) => garbled.test(line) ? [`${name}:${i + 1}`] : []));
  assert.deepEqual(bad, []);
});
