import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alertTokenPattern, blankAlerts, changeAlerts, checkAlerts} from '../src/lib/price-alerts.ts';

test('Eightcap Bid reaching a price fires a one-time alert only after a live crossing', () => {
  let state = checkAlerts(blankAlerts(), 2350, 100).state;
  state = changeAlerts(state, {op:'add', level:2360, direction:'up', repeat:false, label:'Breakout'}, 100000, 'test-rule');
  assert.equal(checkAlerts(state, 2361, 99).fired.length, 0);
  const hit = checkAlerts(state, 2360, 101);
  assert.equal(hit.fired.length, 1);
  assert.deepEqual(hit.fired[0], {id:'test-rule:101:2360', ruleId:'test-rule', label:'Breakout', level:2360, bid:2360, time:101});
  assert.equal(hit.state.rules[0].status, 'fired');
  assert.equal(checkAlerts(hit.state, 2370, 102).fired.length, 0);
});

test('repeating alerts re-arm on the other side and pause/resume resets the baseline', () => {
  let state = checkAlerts(blankAlerts(), 2365, 100).state;
  state = changeAlerts(state, {op:'add', level:2360, direction:'down', repeat:true}, 100000, 'a');
  const first = checkAlerts(state, 2359, 101);
  assert.equal(first.fired.length, 1);
  assert.equal(checkAlerts(first.state, 2358, 102).fired.length, 0);
  state = changeAlerts(first.state, {op:'pause', id:'a'}, 103000);
  state = checkAlerts(state, 2362, 103).state;
  state = changeAlerts(state, {op:'resume', id:'a'}, 103000);
  assert.equal(checkAlerts(state, 2360, 104).fired.length, 1);
  assert.equal(checkAlerts(state, 2361, 104).fired.length, 0);
});

test('a rule created after a stale quote starts with the next fresh price as a baseline', () => {
  const state = changeAlerts(checkAlerts(blankAlerts(), 2350, 100).state,
    {op:'add', level:2360, direction:'cross', repeat:false}, 220000, 'b');
  const first = checkAlerts(state, 2370, 221);
  assert.equal(first.fired.length, 0);
  assert.equal(checkAlerts(first.state, 2359, 222).fired.length, 1);
  assert.throws(() => changeAlerts(state, {op:'add', level:-1, direction:'up', repeat:false}, 220000));
});

test('a zone alert detects an entry through either price boundary only during its time span', () => {
  let state = checkAlerts(blankAlerts(), 2380, 100).state;
  state = changeAlerts(state,{op:'add-drawing',level:2350,direction:'cross',repeat:true,drawing:{
    kind:'zone',condition:'enter',from:{time:102,price:2350},to:{time:110,price:2360},
  }},100000,'zone');
  const before = checkAlerts(state, 2355, 101);
  assert.equal(before.fired.length,0);
  const entered = checkAlerts(before.state,2355,102);
  assert.equal(entered.fired.length,1);
  assert.equal(checkAlerts(entered.state,2356,103).fired.length,0);
});

test('a short device code is accepted while unsafe or tiny codes are rejected', () => {
  assert.equal(alertTokenPattern.test('271063'), true);
  assert.equal(alertTokenPattern.test('1234567890123456789012345678901234567890123'), true);
  assert.equal(alertTokenPattern.test('12345'), false);
  assert.equal(alertTokenPattern.test('123 456'), false);
  assert.equal(alertTokenPattern.test(''), false);
});
