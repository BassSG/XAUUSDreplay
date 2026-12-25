import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import 'fake-indexeddb/auto';
import {loadLiveWorkspace, readLayoutFile, makeLayoutFile, defaultChartView} from '../src/lib/live-layouts.ts';
import {chartLabelVisible, placeChartLabels} from '../src/lib/chart-label-layout.ts';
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

test('TAPro level tags stay readable at 390px without leaving their price', () => {
  // Measured on Sol's 390 CSS px screenshot: labels are 16.5px tall, SL 3779.20
  // covered TP 3779.00 by 14.03px and SL 3770.00 covered TP 3771.00 by 4.15px.
  // On a narrow chart the wide ENTRY tags fit only left of the line; SL/TP fit
  // on either side.
  const tags = [
    {id: 'sl-live', center: 100, height: 16.5, preferredSide: 'left', otherSide: 'right'},
    {id: 'tp-wait', center: 102.47, height: 16.5, preferredSide: 'left', otherSide: 'right'},
    {id: 'entry-live', center: 130, height: 16.5, preferredSide: 'right', otherSide: null},
    {id: 'entry-wait', center: 153, height: 16.5, preferredSide: 'right', otherSide: null},
    {id: 'tp-live', center: 190, height: 16.5, preferredSide: 'left', otherSide: 'right'},
    {id: 'sl-wait', center: 202, height: 16.5, preferredSide: 'left', otherSide: 'right'},
  ];
  const placed = placeChartLabels(tags, {min: 3, max: 420, gap: 2});
  const byId = Object.fromEntries(placed.map(item => [item.id, item]));
  assert.deepEqual(placed.map(item => item.center), tags.map(item => item.center),
    'every tag stays at its original price; no vertical nudge is needed');
  assert.equal(byId['sl-live'].side, 'left');
  assert.equal(byId['tp-wait'].side, 'right', 'the 14.03px overlap moves to the free side of the line');
  assert.equal(byId['entry-live'].side, 'right');
  assert.equal(byId['entry-wait'].side, 'right');
  assert.equal(byId['tp-live'].side, 'left');
  assert.equal(byId['sl-wait'].side, 'right', 'the 4.15px overlap moves to the free side');
  for (const side of ['left', 'right']) {
    const lane = placed.filter(item => item.side === side).sort((a, b) => a.top - b.top);
    for (let i = 1; i < lane.length; i++) {
      assert.ok(lane[i].top >= lane[i - 1].top + 16.5 + 2 - 1e-9,
        `${lane[i].id} must not cover ${lane[i - 1].id} on the ${side} side`);
    }
  }
});

test('TAPro level tags use the free side on a desktop chart too', () => {
  const tags = [100, 130, 160].map((center, index) => ({
    id: 'tag-' + index, center, height: 16.5, preferredSide: 'left', otherSide: 'right',
  }));
  const placed = placeChartLabels(tags, {min: 3, max: 900, gap: 2});
  assert.deepEqual(placed.map(item => item.center), [100, 130, 160]);
  assert.deepEqual(placed.map(item => item.side), ['left', 'left', 'left']);
});

test('TAPro tags squeezed at the bottom edge stay inside and apart', () => {
  // Sol's pane: min=3, max=417, tag height 16.5. Clamping all three to the
  // bottom row produced top [390.75, 400.5, 400.5]; the whole block must move
  // up instead, and the two lower tags must not share a row.
  const tags = [399, 410, 417].map((center, index) => ({
    id: 'edge-' + index, center, height: 16.5, preferredSide: 'left', otherSide: null,
  }));
  const placed = placeChartLabels(tags, {min: 3, max: 417, gap: 2});
  const ordered = placed.slice().sort((a, b) => a.top - b.top);
  assert.ok(ordered[0].top >= 3 - 1e-9, 'the first tag stays below the top edge');
  assert.ok(ordered.at(-1).top + 16.5 <= 417 + 1e-9, 'the last tag stays above the bottom edge');
  assert.deepEqual(ordered.map(item => +item.top.toFixed(2)), [363.5, 382, 400.5]);
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(ordered[i].top >= ordered[i - 1].top + 16.5 + 2 - 1e-9);
  }
  assert.ok(placed.every(item => item.visible));
});

test('off-pane TAPro prices stay on the card instead of being pulled into the pane', () => {
  // Sol's 1m pane is 700px high; these are the real price coordinates.
  assert.equal(chartLabelVisible(-51.29, 700), false, 'SL 3797.00 above the pane is hidden');
  assert.equal(chartLabelVisible(743.1, 700), false, 'SL 3764.00 below the pane is hidden');
  assert.equal(chartLabelVisible(839.39, 700), false, 'TP 3760.00 below the pane is hidden');
  assert.equal(chartLabelVisible(0, 700), true);
  assert.equal(chartLabelVisible(700, 700), true);
});

test('TAPro chart labels keep their price anchor and use both sides of the line', () => {
  const chart = fs.readFileSync(new URL('../src/components/replay-chart.tsx', import.meta.url), 'utf8');
  const labelCanvas = fs.readFileSync(new URL('../src/lib/pine-label-canvas.ts', import.meta.url), 'utf8');
  assert.match(chart, /placeChartLabels\(tags/);
  assert.match(chart, /indicatorId!=='webhook-tapro'/);
  assert.match(chart, /chartLabelVisible\(y,paneHeight\)/);
  assert.match(chart, /if\(tag&&!tag\.visible\)continue/);
  assert.match(chart, /const targetY=d\.indicatorId==='webhook-tapro'\?tag\?\.center\?\?y:\(rl\?rl\.center:y\)/);
  assert.match(chart, /const anchorY=d\.indicatorId==='webhook-tapro'\?\(tag&&Math\.abs\(tag\.center-y\)>\.5\?y:undefined\):\(Math\.abs\(targetY-y\)>\.5\?y:undefined\)/);
  assert.match(chart, /computePineLabelLayout\(d,x,targetY,anchorY,tag\?\.side,labelBounds\)/);
  assert.match(labelCanvas, /const visibleY = anchorY \?\? y/);
  assert.match(labelCanvas, /if \(side\) style = side/);
  assert.match(labelCanvas, /Math\.abs\(anchor - centreY\)/);
  assert.match(labelCanvas, /leaderSeg = \[x, anchor,/);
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
