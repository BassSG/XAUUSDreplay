import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPineIndicator, scanPineImports} from '../src/lib/live-pine.ts';
import {addPineLibrary, isLibraryPath, removePineLibrary} from '../src/lib/pine-libraries.ts';

let callback, sequence = 0;
globalThis.self = {postMessage: value => {
  if (value.historyRequest) return;
  if (value.progress || value.partial) return;
  callback?.(value);
}};
await import('../src/lib/pine.worker.ts');

const base = Array.from({length: 240}, (_, i) => ({
  time: 1700000100 + i * 60, open: 2000 + Math.sin(i / 8) * 3 + i / 100,
  high: 2004 + Math.sin(i / 8) * 3 + i / 100, low: 1996 + Math.sin(i / 8) * 3 + i / 100,
  close: 2000.4 + Math.sin(i / 8) * 3 + i / 100, volume: 10 + (i % 7),
}));

function run({source, scripts, live, libraries, bars = base, seconds = 60, baseSeconds = 60}) {
  return new Promise(resolve => {
    callback = resolve;
    self.onmessage({data: {id: ++sequence, source, bars, baseBars: bars, seconds, baseSeconds,
      calendar: 'utc', scripts, live, libraries}});
  });
}

// Short library written for these tests: `library()` + one exported function.
const LIBRARY = `//@version=6
library("MiniMath", "1.0")
export float twice(float x) =>
    x * 2
`;

const IMPORTING = `//@version=6
import Local/MiniMath/1 as mm
indicator("Uses library")
plot(mm.twice(close), "double")
`;

const LIBS = {'Local/MiniMath/1': LIBRARY};

test('scanPineImports keeps the import name and version the script writes', () => {
  assert.deepEqual(scanPineImports(IMPORTING), ['Local/MiniMath/1']);
  // Strings and comments must not be mistaken for imports.
  assert.deepEqual(scanPineImports('//@version=6\nindicator("import Fake/Lib/9")\n// import Other/Lib/2\nplot(close)'), []);
  assert.deepEqual(scanPineImports('//@version=6\nimport A/B/1 as x\nimport A/B/1 as y\nindicator("Dup")\nplot(close)'), ['A/B/1']);
});

test('checkPineIndicator accepts an import only when its source is present', () => {
  assert.equal(checkPineIndicator(IMPORTING, LIBS), 'Uses library');
  assert.throws(() => checkPineIndicator(IMPORTING), /import "Local\/MiniMath\/1"/);
  assert.throws(() => checkPineIndicator(IMPORTING, {'Other/Lib/2': LIBRARY}), /Local\/MiniMath\/1/);
});

test('library registry validates the import path shape', () => {
  assert.ok(isLibraryPath('MyName/MyLib/1'));
  assert.ok(!isLibraryPath('MyLib'));
  assert.ok(!isLibraryPath('MyName/MyLib'));
  assert.ok(!isLibraryPath('MyName/MyLib/v1'));
  assert.throws(() => addPineLibrary('bad-path', LIBRARY), /user\/library\/version/);
  assert.throws(() => addPineLibrary('MyName/MyLib/1', '   '), /ว่างเปล่า/);
  // PineTS reads the version from a line of its own: a library whose annotation
  // is glued to other code (what a single-line input used to produce) is rejected.
  assert.throws(() => addPineLibrary('MyName/MyLib/1', 'library("MyLib", "1.0")\nexport float f(float x) => x'), /@version/);
  assert.throws(() => addPineLibrary('MyName/MyLib/1', '//@version=6 library("MyLib")'), /@version/);
  addPineLibrary('MyName/MyLib/1', LIBRARY);
  removePineLibrary('MyName/MyLib/1');
});

test('Replay resolves a user-added library through PineTS and plots its value', async () => {
  const result = await run({scripts: [{id: 'lib', name: 'Uses library', source: IMPORTING}], libraries: LIBS});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = result.plots.find(p => p.name === 'double');
  assert.ok(plot, 'library plot is published');
  const last = plot.data.at(-1);
  assert.ok(Math.abs(last.value - base.at(-1).close * 2) < 1e-6,
    `expected ${base.at(-1).close * 2}, got ${last.value}`);
});

test('Live resolves the same user-added library', async () => {
  const bars = base.slice(0, 60);
  const result = await run({
    scripts: [{id: 'lib-live', name: 'Uses library', source: IMPORTING}],
    libraries: LIBS, bars, live: {asOf: bars.at(-1).time + 60, minutes: bars},
  });
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = result.plots.find(p => p.name === 'double');
  assert.ok(Math.abs(plot.data.at(-1).value - bars.at(-1).close * 2) < 1e-6);
});

test('a missing dependency fails with the import path instead of plotting nothing', async () => {
  const noSource = await run({scripts: [{id: 'lib', name: 'Uses library', source: IMPORTING}]});
  assert.equal(noSource.errors.length, 1, noSource.errors.join(' | '));
  assert.match(noSource.errors[0], /Local\/MiniMath\/1/);
  assert.equal(noSource.plots.length, 0);

  const wrongSource = await run({
    scripts: [{id: 'lib', name: 'Uses library', source: IMPORTING}],
    libraries: {'Other/Lib/2': LIBRARY},
  });
  assert.equal(wrongSource.errors.length, 1, wrongSource.errors.join(' | '));
  assert.match(wrongSource.errors[0], /Local\/MiniMath\/1/);
});

test('adding and removing a library source round-trips without touching others', () => {
  const path = 'Round/Trip/3';
  try {
    addPineLibrary(path, LIBRARY);
    assert.equal(checkPineIndicator(IMPORTING.replace('Local/MiniMath/1', path), {'Local/MiniMath/1': LIBRARY, [path]: LIBRARY}), 'Uses library');
    assert.ok(!isLibraryPath('nope'));
  } finally {
    removePineLibrary(path);
  }
});
