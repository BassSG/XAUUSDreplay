import test from 'node:test';
import assert from 'node:assert/strict';
import {magicEdgeEarliest, magicEdgeEntryAt, magicEdgeGates, magicEdgeNextChecks, magicEdgeSoonest, magicEdgeWhen, magicWhenText} from '../src/lib/magic-when.ts';
import {goldScene} from '../src/lib/magic-chart-layout.ts';

const thai = (year, month, day, hour, minute = 0) => Date.UTC(year, month - 1, day, hour - 7, minute) / 1000;
const price2 = value => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
// Monday 28 December 2026, 07:00 in Thailand: the last H4 candle closed before the weekend.
const now = thai(2026, 12, 28, 7), friday = thai(2026, 12, 26, 5);
const off = {state: 'off', votes: 1, trendUp: false, trendAbove: 4140.49, trigger: 3747.64, lastClosedAt: friday};
const near = {...off, trendAbove: 3790.12};
const wait = {state: 'wait', votes: 4, trendUp: true, trigger: 3747.64, lastClosedAt: thai(2026, 12, 29, 9), estimate: true, levels: {signalTime: 0, entry: 3747.64, stop: 3700, target: 3842}};
const early = (plan, price, at = now) => magicEdgeEarliest(plan, price, at, time => magicWhenText(time, at), price2);
const say = (plan, price, at = now) => magicEdgeWhen(plan, price, at, time => magicWhenText(time, at), price2);

test('the next closes are the ones after the last closed candle, in Thai time', () => {
  assert.deepEqual(magicEdgeNextChecks(friday, now), {h4: thai(2026, 12, 28, 9), d1: thai(2026, 12, 29, 5)});
  const tuesday = thai(2026, 12, 29, 9);
  assert.deepEqual(magicEdgeNextChecks(tuesday, tuesday + 60), {h4: thai(2026, 12, 29, 13), d1: thai(2026, 12, 30, 5)});
  // The last candle of the day closes together with the day.
  const night = thai(2026, 12, 30, 1);
  assert.deepEqual(magicEdgeNextChecks(night, night + 60), {h4: thai(2026, 12, 30, 5), d1: thai(2026, 12, 30, 5)});
});

test('a weekend, New Year and summer time never name a close that does not exist', () => {
  // Friday 1 January 2027 has no trading: from Friday 05:00 the next closes are on Monday.
  const eve = thai(2027, 1, 1, 5);
  assert.deepEqual(magicEdgeNextChecks(eve, eve + 3600), {h4: thai(2027, 1, 4, 9), d1: thai(2027, 1, 5, 5)});
  // In summer the broker is an hour further ahead, so its candles close an hour earlier in Thailand.
  const july = thai(2026, 7, 7, 8);
  assert.deepEqual(magicEdgeNextChecks(july, july + 60), {h4: thai(2026, 7, 7, 12), d1: thai(2026, 7, 8, 4)});
});

test('late data moves on to the candle that is really next', () => {
  const closed = thai(2026, 12, 29, 9), just = thai(2026, 12, 29, 13, 5), late = thai(2026, 12, 29, 13, 11);
  assert.equal(magicEdgeNextChecks(closed, just).h4, thai(2026, 12, 29, 13));
  assert.equal(magicEdgeNextChecks(closed, late).h4, thai(2026, 12, 29, 17));
  assert.equal(say(wait, 3700, just).title, 'กำลังเช็กแท่งที่เพิ่งปิด');
  assert.equal(say(wait, 3700, late).title, 'เร็วสุด วันนี้ 17:00 น.');
});

test('the time to get in is when the market really opens, not the close before the daily break', () => {
  // A close inside the day is followed by the next candle at once.
  for (const hour of [9, 13, 17, 21]) assert.equal(magicEdgeEntryAt(thai(2026, 12, 28, hour)), thai(2026, 12, 28, hour));
  assert.equal(magicEdgeEntryAt(thai(2026, 12, 29, 5)), thai(2026, 12, 29, 6));
  assert.equal(magicEdgeEntryAt(thai(2026, 7, 8, 4)), thai(2026, 7, 8, 5));
  // Friday's last close, and the one before the New Year holiday, both lead to Monday.
  assert.equal(magicEdgeEntryAt(friday), thai(2026, 12, 28, 6));
  assert.equal(magicEdgeEntryAt(thai(2027, 1, 1, 5)), thai(2027, 1, 4, 6));
});

test('a close farther up than gold rose in any day since 2015 gets no hopeful time', () => {
  assert.equal(say(off, 3900).title, 'ยังอีกไกล วันนี้ยังไม่ได้เข้า');
  assert.equal(say(off, 3902).title, 'เร็วสุด พรุ่งนี้ 06:00 น.');
  assert.equal(early(off, 3625), 'D1 ยังอีกไกล');
  assert.equal(early(off, 3800), 'ยังอีกไกล');
  assert.equal(early(near, 3625), 'เร็วสุด พรุ่งนี้ 06:00 น.');
  // Without a price nothing is known about the distance, and an answer that is being read has no time.
  assert.equal(early(off, undefined), 'เร็วสุด พรุ่งนี้ 06:00 น.');
  assert.equal(early(wait, 3700, thai(2026, 12, 29, 13, 5)), undefined);
  assert.equal(early({...wait, state: 'open'}, 3700), undefined);
  assert.equal(early(off, 3625, undefined), 'D1 ยังอีกไกล');
  assert.equal(magicEdgeEarliest(off, 3625, NaN, String, price2), undefined);
});

test('days are named the way people say them', () => {
  assert.equal(magicWhenText(thai(2026, 12, 28, 9), now), 'วันนี้ 09:00 น.');
  assert.equal(magicWhenText(thai(2026, 12, 29, 5), now), 'พรุ่งนี้ 05:00 น.');
  assert.equal(magicWhenText(thai(2026, 12, 27, 23), now), 'เมื่อวาน 23:00 น.');
  assert.equal(magicWhenText(thai(2027, 1, 4, 9), now), 'จ. 4 ม.ค. 09:00 น.');
  // The day changes at midnight in Thailand, not in UTC.
  assert.equal(magicWhenText(thai(2026, 12, 29, 0, 30), thai(2026, 12, 28, 23, 50)), 'พรุ่งนี้ 00:30 น.');
});

test('with the daily trend down both closes are needed, so the day close is the earliest chance', () => {
  assert.equal(magicEdgeSoonest(off, now), thai(2026, 12, 29, 5));
  const steps = [
    {key: 'h4', n: 1, text: 'H4 ปิดเหนือ 3,747.64', note: 'อีก 122.64 (3.4%) · ปิด วันนี้ 09:00 น.'},
    {key: 'd1', n: 2, text: 'D1 ปิดเหนือ 3,790.12', note: 'อีก 165.12 (4.6%) · ปิด พรุ่งนี้ 05:00 น.'},
  ], then = 'ครบพร้อมกันแล้ว Buy ตอนแท่ง H4 ถัดไปเปิด';
  assert.deepEqual(say(near, 3625), {title: 'เร็วสุด พรุ่งนี้ 06:00 น.', note: 'ต้องขึ้นอีก 165.12 (4.6%) ให้ครบ 2 ด่าน', steps, then,
    short: 'เข้าได้เร็วสุด พรุ่งนี้ 06:00 น. · ต้องขึ้นอีก 165.12'});
  // The same plan with the day close out of reach: the closes stay, the promise goes.
  assert.deepEqual(say(off, 3625), {title: 'ยังอีกไกล วันนี้ยังไม่ได้เข้า', note: 'ต้องขึ้นอีก 515.49 (14.2%) · ตั้งแต่ปี 2015 ทองขึ้นมากสุดวันละ 6.14%',
    steps: [steps[0], {key: 'd1', n: 2, text: 'D1 ปิดเหนือ 4,140.49', note: 'อีก 515.49 (14.2%) · ปิด พรุ่งนี้ 05:00 น.'}], then,
    short: 'ยังอีกไกล · ต้องขึ้นอีก 515.49 (14.2%)'});
});

test('a level the price is above has no number and no distance, only the close it still needs', () => {
  const first = say(off, 3800);
  assert.deepEqual(first.steps[0], {key: 'h4', n: undefined, text: 'H4 ปิดเหนือ 3,747.64', note: 'ราคาเหนือแล้ว · ปิด วันนี้ 09:00 น.'});
  assert.equal(first.steps[1].n, 1);
  const both = say(off, 4200);
  assert.equal(both.note, 'ราคาเหนือด่านแล้ว · รอปิดแท่ง');
  assert.equal(both.short, 'เข้าได้เร็วสุด พรุ่งนี้ 06:00 น. · รอปิดแท่ง');
});

test('waiting for one H4 close names that close and the distance only', () => {
  const at = thai(2026, 12, 29, 10);
  assert.deepEqual(say(wait, 3700, at), {title: 'เร็วสุด วันนี้ 13:00 น.', note: 'ต้องขึ้นอีก 47.64 (1.3%)', steps: [],
    then: 'ปิดผ่านแล้ว Buy ตอนแท่ง H4 ถัดไปเปิด', short: 'เข้าได้เร็วสุด วันนี้ 13:00 น. · ต้องขึ้นอีก 47.64'});
  // After a finished or skipped round the state no longer names the next level, so this does.
  for (const state of ['done', 'skip']) assert.equal(say({...wait, state}, 3700, at).note, 'H4 ปิดเหนือ 3,747.64 · ต้องขึ้นอีก 47.64 (1.3%)');
});

test('a Buy that is open now, not open yet, or already taken says exactly that', () => {
  const levels = {signalTime: 0, openedAt: thai(2026, 12, 28, 6), entry: 3750, stop: 3700, target: 3850};
  assert.deepEqual(say({...wait, state: 'go', levels, validUntil: thai(2026, 12, 28, 9)}, 3754.2), {title: 'เข้าได้ตอนนี้', steps: [], note: 'ราคาห่างจุดเข้า 4.20 · หมดเวลาแล้วไม่ไล่ราคา'});
  assert.equal(say({...wait, state: 'go', levels}, 3754.2, thai(2026, 12, 29, 9, 1)).title, 'ตอนแท่ง H4 ถัดไปเปิด');
  // Confirmed by the last close of the week: the buy is on Monday, when the market opens again.
  assert.equal(say({...wait, state: 'go', levels, lastClosedAt: friday}, 3754.2, thai(2026, 12, 26, 8)).title, 'ตลาดเปิด จ. 28 ธ.ค. 06:00 น.');
  assert.deepEqual(say({...wait, state: 'open', levels}, 3754.2), {title: 'รอบนี้เข้าไปแล้ว', steps: [], note: 'เมื่อ วันนี้ 06:00 น. · รอบใหม่รอถึง TP หรือ SL ก่อน'});
  assert.equal(say({...wait, state: 'data', reason: 'x'}, 3754.2), undefined);
});

test('no clock, no price or an unreadable level never prints a wrong number', () => {
  assert.equal(magicEdgeWhen(off, 3625, undefined, String, price2), undefined);
  for (const price of [undefined, 0, NaN, Infinity]) {
    const words = JSON.stringify(say(off, price));
    assert.doesNotMatch(words, /NaN|Infinity|undefined|อีก/);
    assert.match(words, /เร็วสุด พรุ่งนี้ 06:00 น\./);
  }
  assert.deepEqual(magicEdgeGates({...off, trendAbove: NaN}, 3625, price2).map(gate => gate.key), ['h4']);
  assert.equal(say({...off, lastClosedAt: NaN}, 3625), undefined);
});

test('the chart gives the same numbers as the card and adds the time in front of its shorter wordings', () => {
  const scene = goldScene(off, 3625, '', false, price2, early(off, 3625));
  const steps = say(off, 3625).steps;
  for (const level of scene.levels) {
    const step = steps.find(item => item.key === level.key);
    assert.equal(level.dot, step.n);
    assert.ok(level.labels[0].endsWith(step.text));
  }
  assert.deepEqual(scene.status.detail, ['ด่านใกล้สุด H4 อีก 122.64 · D1 ยังอีกไกล', 'ด่านใกล้สุด H4 อีก 122.64', 'ด่านใกล้อีก 122.64']);
  assert.equal(goldScene(wait, 3700, '', false, price2, 'เร็วสุด วันนี้ 13:00 น.').status.detail[0], 'อีก 47.64 · เร็วสุด วันนี้ 13:00 น.');
  assert.equal(goldScene(wait, 3760, '', false, price2, 'เร็วสุด วันนี้ 13:00 น.').status.detail[0], 'ราคาเหนือแล้ว · เร็วสุด วันนี้ 13:00 น.');
  // Without a time ahead the words are what they were.
  assert.deepEqual(goldScene(wait, 3700, '', false, price2).status.detail, ['อีก 47.64 · ยังไม่เข้า']);
});

test('H4 Dual with both slots open reports no new trade yet and never fabricates gates or chart levels', () => {
  const bothOpen = {
    state: 'open', regime: 'bull', trendUp: true, bearConfirmed: false,
    d1Close: 3800, d1Ema20: 3750, d1Ema50: 3700, h4Close: 3810, h4Ema20: 3790, h4Atr14: 25,
    high30: 3820, low30: 3720, trigger: 3820, lastClosedAt: friday,
    options: [],
    systemPositions: [
      {id: 'breakout-breakout-long', slot: 'breakout', kind: 'breakout', label: 'เบรก 30 แท่ง Buy', side: 'long', riskR: 0.5, entry: 3760, stop: 3710, initialStop: 3710, exit: {kind: 'trail', trailAtr: 5}, invalidation: 'SL', signalTime: friday - 14400, openedAt: friday},
      {id: 'pullback-pullback-long', slot: 'pullback', kind: 'pullback', label: 'ย่อ EMA20 Buy', side: 'long', riskR: 0.5, entry: 3770, stop: 3720, initialStop: 3720, exit: {kind: 'trail', trailAtr: 5}, invalidation: 'SL', signalTime: friday - 14400, openedAt: friday},
    ],
    nextPlanCondition: 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ กฎจึงยังไม่เปิดไม้ใหม่ · แผนใหม่จะเกิดเมื่อไม้จำลองอย่างน้อย 1 ช่องปิดที่ SL/Trail หรือ TP 2R ก่อน',
  };
  assert.equal(magicEdgeSoonest(bothOpen, now), undefined);
  assert.deepEqual(magicEdgeGates(bothOpen, 3810, price2), []);
  const when = say(bothOpen, 3810);
  assert.equal(when.title, 'กฎยังไม่เปิดไม้ใหม่');
  assert.match(when.note, /ไม้จำลองของระบบ/);
  const scene = goldScene(bothOpen, 3810, '', false, price2);
  assert.deepEqual([scene.levels, scene.boxes, scene.route], [[], [], []]);
  assert.match(scene.status.title[0], /ยังไม่เปิดไม้ใหม่/);
  assert.doesNotMatch(scene.status.title[0], /ถือ/);
});
