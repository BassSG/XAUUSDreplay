import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {enterCodexPairState} from '../src/lib/use-codex-opinion.ts';

// Renders the real cards: a phone keeps them collapsed in a slim bar, which is where a dropped connection leaves the trader.
let vite, EdgeCard, ZoneCard, render;
before(async () => {
  vite = await createServer({configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', appType: 'custom',
    optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, ws: false, hmr: false}});
  EdgeCard = (await vite.ssrLoadModule('/src/components/magic-edge-layer.tsx')).MagicEdgeCard;
  ZoneCard = (await vite.ssrLoadModule('/src/components/magic-layer.tsx')).MagicCard;
  render = (await import('react-dom/server')).renderToStaticMarkup;
});
after(() => vite?.close());

const offline = 'เชื่อมต่อตัวช่วยบน VPS ไม่ได้';
const isPairButton = props => /จับคู่/.test([props['aria-label'], props.children].flat().join(' '));
/** Every button in a card, looking inside its small hook-free parts too. */
function buttons(node, found = []) {
  if (Array.isArray(node)) node.forEach(child => buttons(child, found));
  else if (node?.props) {
    if (node.type === 'button') found.push(node.props);
    if (typeof node.type === 'function' && node.type.name === 'CodexPairAgain') buttons(node.type(node.props), found);
    buttons(node.props.children, found);
  }
  return found;
}
const shared = {pinned: false, narrow: true, style: {}};

function gold(phase, collapsed = true) {
  const card = {asks: 0, notes: []};
  const answer = {value: {headline: 'คำตอบ', summary: 'สรุป', watch: [], caution: ''}, model: 'Sol', seconds: 3, requestId: 'XAU-AABB1122'};
  let state = {viewId: 1, key: 'k', seq: 1, phase, error: phase === 'failed' ? offline : undefined, showRules: false, answer: phase === 'done' ? answer : undefined};
  card.element = narrow => {
    const codex = {state, stale: false, busy: false, ask: () => { card.asks++; }, showRules() {},
      openPair: note => { card.notes.push(note); state = enterCodexPairState(state, note); }};
    const edge = {view: {id: 1, phase: 'ready', collapsed, hidden: false}, plan: {state: 'off', votes: 1, trigger: 2000, trendUp: false}, codex, close() {}, toggleCollapsed() {}, toggleHidden() {}};
    return EdgeCard({...shared, narrow: narrow ?? true, time: String, magic: {plan: {edge}, onPin() {}, onRun() {}}});
  };
  return card;
}
function zone(codex, collapsed = true) {
  const card = {asks: 0, notes: []};
  let view = {id: 1, phase: 'ready', codex, collapsed, hidden: false, choice: 'main', pinned: {}, frames: [], missing: [], barCount: 60, error: codex === 'failed' ? offline : undefined};
  card.element = narrow => {
    const plan = {view, busy: false, edge: {preferZones() {}}, retry: () => { card.asks++; }, showRules() {}, close() {}, toggleCollapsed() {},
      openPair: note => { card.notes.push(note); view = {...view, codex: 'pair', error: note}; }};
    return ZoneCard({...shared, narrow: narrow ?? true, time: '', label: '1m', magic: {plan, onPin() {}, onRun() {}}});
  };
  return card;
}

for (const [name, make] of [['gold', gold], ['zone', zone]]) {
  test(name + ' phone bar: pairing stays reachable after the connection drops, and pressing it opens the form', () => {
    const card = make('failed'), html = render(card.element());
    assert.match(html, /magic-dock/);
    assert.match(html, new RegExp(offline));
    const found = buttons(card.element()), pair = found.find(isPairButton);
    assert.ok(pair, 'the bar must offer pairing');
    // The connection coming back changes nothing here, so the older way on must work too.
    found.find(props => props.children === 'ลองใหม่').onClick();
    assert.equal(card.asks, 1);

    pair.onClick({type: 'click', target: {}});
    assert.deepEqual(card.notes, [undefined], 'the click event is not a message');
    const form = render(card.element());
    assert.match(form, /magic-codex-pair/);
    assert.match(form, /type="submit"/);
    assert.doesNotMatch(form, /magic-dock/);
  });

  test(name + ' on a wide screen: a failure still offers pairing exactly once', () => {
    assert.equal(render(make('failed', false).element(false)).match(/จับคู่อุปกรณ์ใหม่/g)?.length, 1);
  });
}

const isRetryButton = props => props.children === 'ลองใหม่';

test('gold wide collapsed card: a failed ask offers retry and pairing, and pairing opens the form', () => {
  const card = gold('failed'), html = render(card.element(false));
  assert.match(html, /class="magic-card"[^>]*data-collapsed/);
  assert.match(html, new RegExp(offline));
  const found = buttons(card.element(false)), retry = found.filter(isRetryButton), pair = found.filter(isPairButton);
  assert.equal(retry.length, 1, 'the collapsed card must offer a retry');
  assert.equal(pair.length, 1, 'the collapsed card must offer pairing');
  retry[0].onClick();
  assert.equal(card.asks, 1);

  pair[0].onClick({type: 'click', target: {}});
  assert.deepEqual(card.notes, [undefined], 'the click event is not a message');
  const form = render(card.element(false));
  assert.match(form, /magic-codex-pair/);
  assert.match(form, /type="submit"/);
  assert.doesNotMatch(form, /data-collapsed|magic-card-retry/);
});

test('gold wide card: no recovery row while waiting, once answered, or when opened', () => {
  for (const card of [gold('asking'), gold('done')]) {
    const found = buttons(card.element(false));
    assert.equal(found.some(isPairButton) || found.some(isRetryButton), false);
  }
  assert.doesNotMatch(render(gold('failed', false).element(false)), /magic-card-retry/);
});

test('gold phone bar: a paired device that is waiting or answered is not asked to pair', () => {
  for (const phase of ['asking', 'done']) {
    const card = gold(phase);
    assert.match(render(card.element()), /magic-dock/);
    assert.equal(buttons(card.element()).some(isPairButton), false, phase);
  }
});
