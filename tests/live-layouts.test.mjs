import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import 'fake-indexeddb/auto';
import {loadLiveWorkspace, readLayoutFile, makeLayoutFile, defaultChartView} from '../src/lib/live-layouts.ts';
import {listLiveLayouts, saveLiveLayout, saveLiveAutoSave, deleteLiveLayout} from '../src/lib/storage.ts';



test('a saved layout restores the migrated workspace, styling, camera, drawings and Pine inputs on another device', async () => {
  const drawing = {id: 'old-line', kind: 'hline', points: [{time: 1700000000, price: 2000}], locked: true};
  const workspace = loadLiveWorkspace({period: '15m', studies: ['rsi14'], lengths: {rsi14: 9}, drawings: [drawing]});
  assert.equal(workspace.chartLayout, 'single');
  assert.equal(workspace.favoriteCollapsed, false);
  workspace.chartLayout = 'six';
  workspace.favoriteCollapsed = true;
  workspace.favoriteSize = 'large';
  workspace.favoriteTools = ['hline', 'fib'];
  assert.equal(workspace.appearance.background, '#0d141e');
  assert.equal(workspace.appearance.studyTitles, true);
  workspace.appearance.background = '#ffffff';
  workspace.appearance.studyTitles = false;
  workspace.scripts.push({id: crypto.randomUUID(), name: 'Custom',
    source: '//@version=6\nindicator("Custom")\nplot(close)', enabled: true, inputs: {in_0: 14}});
  workspace.hiddenStudies = ['live-rsi14', workspace.scripts[0].id];
  const view = {...defaultChartView, follow: false, viewport: {time: 1700000200, span: 77}, priceRange: {from: 1980, to: 2040}};
  const file = makeLayoutFile('กราฟทอง', workspace, view);
  const saved = await saveLiveLayout(file);
  workspace.drawings.length = 0;
  workspace.scripts.length = 0;
  const [record] = await listLiveLayouts();
  const restored = readLayoutFile(JSON.parse(JSON.stringify(record.file)));
  assert.equal(restored.workspace.chartLayout, 'six');
  assert.equal(restored.workspace.favoriteCollapsed, true);
  assert.equal(restored.workspace.favoriteSize, 'large');
  assert.deepEqual(restored.workspace.favoriteTools, ['hline', 'fib']);
  const {chartLayout, favoriteCollapsed, favoriteSize, hiddenStudies, ...legacyWorkspace} = restored.workspace;
  assert.deepEqual(hiddenStudies, ['live-rsi14', restored.workspace.scripts[0].id]);
  assert.deepEqual(readLayoutFile({...restored, workspace: legacyWorkspace}).workspace.hiddenStudies, []);
  assert.equal(readLayoutFile({...restored, workspace: legacyWorkspace}).workspace.favoriteCollapsed, false);
  assert.equal(readLayoutFile({...restored, workspace: legacyWorkspace}).workspace.favoriteSize, 'medium');
  assert.equal(readLayoutFile({...restored, workspace: legacyWorkspace}).workspace.chartLayout, 'single');
  assert.deepEqual(restored.workspace.drawings, [drawing]);
  assert.equal(restored.workspace.appearance.background, '#ffffff');
  assert.equal(restored.workspace.appearance.studyTitles, false);
  const {studyTitles, ...legacyAppearance} = restored.workspace.appearance;
  const oldLayout = readLayoutFile({...restored, workspace: {...legacyWorkspace, appearance: legacyAppearance}});
  assert.equal(oldLayout.workspace.appearance.studyTitles, true);
  assert.equal(oldLayout.workspace.appearance.background, '#ffffff');
  assert.equal(restored.workspace.scripts[0].inputs.in_0, 14);
  assert.equal(restored.workspace.lengths.rsi14, 9);
  assert.deepEqual(restored.view, view);
  assert.throws(() => readLayoutFile({...restored, version: 88}));
  const updated = await saveLiveLayout({...restored, name: 'อีกชื่อ'}, saved);
  await assert.rejects(saveLiveLayout(restored, saved), /เปลี่ยน/);
  await assert.rejects(deleteLiveLayout(saved), /เปลี่ยน/);
  assert.equal((await listLiveLayouts())[0].file.name, 'อีกชื่อ');
  await deleteLiveLayout(updated);
  assert.equal((await listLiveLayouts()).length, 0);
});

test('workspace save and reload preserve managed and legacy stable indicator IDs', async () => {
  const workspace = loadLiveWorkspace();
  workspace.scripts = [
    {id:'webhook-tapro', name:'TAPro Signal', source:'//@version=6\\nindicator("TAPro Signal")\\nplot(close)', enabled:false, builtinId:'webhook'},
    {id:'legacy-tapro-signal-v1', name:'Legacy TAPro Signal', source:'//@version=6\\nindicator("Legacy TAPro Signal")\\nplot(close)', enabled:false},
  ];
  const file = makeLayoutFile('TAPro workspace test', workspace, defaultChartView);
  const saved = await saveLiveLayout(file);
  const [record] = await listLiveLayouts();
  const restored = readLayoutFile(JSON.parse(JSON.stringify(record.file)));
  assert.deepEqual(restored.workspace.scripts.map(script => script.id), ['webhook-tapro', 'legacy-tapro-signal-v1']);
  assert.equal(restored.workspace.scripts[0].enabled, false, 'the managed indicator remains off unless the user enables it');
  await deleteLiveLayout(saved);
});

test('TAPro signal strip accepts horizontal touch scrolling without blocking the chart elsewhere', () => {
  const css = fs.readFileSync(new URL('../src/components/tapro-signal-strip.css', import.meta.url), 'utf8');
  const strip = css.match(/\.tapro-signal-strip\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(strip, /overflow-x:\s*auto/);
  assert.match(strip, /touch-action:\s*pan-x/);
  assert.match(strip, /pointer-events:\s*auto/);
  assert.doesNotMatch(strip, /pointer-events:\s*none/);
  assert.match(css, /\.tapro-signal-card\s*\{[^}]*flex:\s*0 0 320px/s);
});

test('TAPro ticket keeps Entry, SL and TP distinct and readable on a phone', () => {
  const css = fs.readFileSync(new URL('../src/components/tapro-signal-strip.css', import.meta.url), 'utf8');
  const tsx = fs.readFileSync(new URL('../src/components/tapro-signal-strip.tsx', import.meta.url), 'utf8');
  assert.match(css, /--tapro-entry:\s*#60a5fa/);
  assert.match(css, /--tapro-sl:\s*#f87171/);
  assert.match(css, /--tapro-tp:\s*#34d399/);
  assert.match(css, /\.tapro-level\[data-level='entry'\]\s*\{[^}]*--level:\s*var\(--tapro-entry\)/s);
  assert.match(css, /\.tapro-level\[data-level='sl'\]\s*\{[^}]*--level:\s*var\(--tapro-sl\)/s);
  assert.match(css, /\.tapro-level\[data-level='tp'\]\s*\{[^}]*--level:\s*var\(--tapro-tp\)/s);
  assert.match(css, /\.tapro-signal-card dl\s*\{[^}]*grid-template-columns:\s*repeat\(3/s);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*\.tapro-level dd\s*\{[^}]*font-size:\s*12px/);
  for (const level of ['entry', 'sl', 'tp']) assert.match(tsx, new RegExp(`data-level="${level}"`));
});

test('exported Live drawings preserve observed Forward Test times and leave old positions inactive', () => {
  const points = [2350, 2360, 2345].map((price, i) => ({time:1700000000+i*60, price}));
  const checked = {id:'forward-long', kind:'long', points, forwardTest:{
    plan:{side:'long',entry:2350,tp:2360,sl:2345}, approach:'above', after:1700000200,
    entry:{time:1700000100,price:2350}, exit:{kind:'tp',time:1700000200,price:2360.2},
  }};
  const older = {id:'untracked-long', kind:'long', points};
  const file = makeLayoutFile('ตัวอย่าง Forward Test', loadLiveWorkspace({drawings:[checked,older]}), defaultChartView);
  const restored = readLayoutFile(JSON.parse(JSON.stringify(file)));
  assert.deepEqual(restored.workspace.drawings, [checked,older]);
});

test('saved drawings keep indicator pane coordinates, grouping, visibility and scope', () => {
  const drawing = {id:'macd-level',kind:'hline',pane:'macd',scope:'chart',chartPeriod:'15m',
    group:'Oscillators',hidden:true,points:[{time:1700000000,price:-.25}]};
  const pinned = {id:'note',kind:'anchoredNote',scope:'global',text:'Review',
    points:[{time:1700000000,price:2400,screen:{x:.28,y:.4}}]};
  const workspace=loadLiveWorkspace({drawings:[drawing,pinned]});
  const file=makeLayoutFile('Indicators',workspace,defaultChartView);
  assert.deepEqual(readLayoutFile(JSON.parse(JSON.stringify(file))).workspace.drawings,[drawing,pinned]);
});

test('BTC and legacy gold layouts save separately and cannot overwrite each other', async () => {
  const gold = makeLayoutFile('ทอง', loadLiveWorkspace({period: '15m'}), defaultChartView);
  const btc = makeLayoutFile('BTC', loadLiveWorkspace({period: '4h'}), defaultChartView, undefined, 'BTCUSDT');
  const goldAuto = await saveLiveAutoSave(gold);
  const btcAuto = await saveLiveAutoSave(btc);
  assert.notEqual(goldAuto.id, btcAuto.id);
  assert.equal((await listLiveLayouts('XAUUSD')).find(row => row.isAutoSave)?.file.workspace.period, '15m');
  assert.equal((await listLiveLayouts('BTCUSDT')).find(row => row.isAutoSave)?.file.workspace.period, '4h');
  assert.equal(readLayoutFile(JSON.parse(JSON.stringify(btc))).symbol, 'BTCUSDT');
  const named = await saveLiveLayout(gold);
  await assert.rejects(saveLiveLayout(btc, named), /Symbol/);
  assert.ok(!(await listLiveLayouts('BTCUSDT')).some(row => row.id === named.id));
  await deleteLiveLayout(named);
});
