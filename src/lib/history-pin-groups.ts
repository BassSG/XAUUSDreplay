import {deskHistoryStatusText as named, type DeskHistoryPinData} from './desk-history.ts';

export type HistoryPinPoint = {pin: DeskHistoryPinData; x: number};
type PinStatus = DeskHistoryPinData['status'];

export type HistoryPinGroup = {
  /** Newest press in the group: the badge stays where this press put it. */
  latest: DeskHistoryPinData;
  /** Press whose bar the stem points at: the selected one when it is in the group, else the newest. */
  anchor: DeskHistoryPinData;
  anchorX: number;
  /** Every press behind the badge, newest first. */
  ids: string[];
  count: number;
  /** How many presses of each status the badge stands for, in a fixed order. */
  tally: {status: PinStatus; count: number}[];
  /** Badge text; a part with a status is drawn in that status's colour. */
  label: HistoryPinLabelPart[];
  selected: boolean;
  badgeX: number;
  badgeW: number;
};
export type HistoryPinLabelPart = {text: string; status?: PinStatus};

const badgeGap = 4;
const statusOrder: readonly PinStatus[] = ['PASS', 'WAIT', 'REJECT', 'NO-TRADE', 'PRACTICE'];
// Thai vowel and tone marks sit above or below a letter and take no width of their own.
const thaiMarks = /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/g;

export function tallyHistoryStatuses(statuses: readonly PinStatus[]) {
  return statusOrder.flatMap(status => {
    const count = statuses.filter(item => item === status).length;
    return count ? [{status, count}] : [];
  });
}

/**
 * Labels from most to least detailed. A badge never shows one status for presses that
 * had different ones: it names each status, or shows one coloured dot per status.
 */
function labelChoices(latest: DeskHistoryPinData, tally: HistoryPinGroup['tally'], count: number): HistoryPinLabelPart[][] {
  const {status} = latest;
  if (count === 1) return [[{text: '#' + latest.ordinal + ' ' + named(status), status}], [{text: '#' + latest.ordinal, status}]];
  if (tally.length === 1) return [[{text: named(status) + ' ×' + count, status}], [{text: '×' + count, status}]];
  const joined = (part: (item: HistoryPinGroup['tally'][number]) => string, between: string) =>
    tally.flatMap((item, index) => [...(index ? [{text: between}] : []), {text: part(item), status: item.status}]);
  const dots = joined(item => '●' + item.count, '\u00a0 ');
  return [
    tally.length === 2 ? joined(item => named(item.status) + ' ' + item.count, ' · ') : [{text: count + ' ครั้ง\u00a0 '}, ...dots],
    dots, [{text: '×' + count}],
  ];
}

/**
 * One row of badges that never cover each other. Presses on one bar always share a
 * badge. Bars are placed by their newest press, newest first: one whose badge would
 * collide with a badge already there joins it. A badge stays where its newest press
 * put it, so a run of nearby bars cannot drag one group across the chart, and
 * selecting an older press cannot regroup them. A badge that names several statuses
 * is wider, so it can still reach a neighbour; those join too.
 */
export function groupHistoryPins(points: readonly HistoryPinPoint[], {compact, left, right, selectedId}: {
  compact: boolean; left: number; right: number; selectedId?: string | null;
}): HistoryPinGroup[] {
  const room = right - left;
  const textWidth = (text: string) => {
    const letters = text.replace(thaiMarks, ''), spaces = letters.match(/\s/g)?.length ?? 0;
    return Math.ceil(((letters.length - spaces) * 0.66 + spaces * 0.3) * (compact ? 9.5 : 10.5)) + 12;
  };
  const newestFirst = (a: HistoryPinPoint, b: HistoryPinPoint) => b.pin.ordinal - a.pin.ordinal || b.pin.anchorTime - a.pin.anchorTime;
  const describe = (presses: readonly HistoryPinPoint[]) => {
    const members = [...presses].sort(newestFirst);
    const latest = members[0].pin;
    const tally = tallyHistoryStatuses(members.map(member => member.pin.status));
    const choices = labelChoices(latest, tally, members.length).map((label, index) => ({label,
      badgeW: Math.max(index ? 0 : compact ? 68 : 80, textWidth(label.map(part => part.text).join('')))}));
    const {label, badgeW} = choices.find(choice => choice.badgeW <= room) ?? choices[choices.length - 1];
    const badgeX = Math.max(left, Math.min(members[0].x - badgeW / 2, right - badgeW));
    return {members, tally, label, badgeW, badgeX};
  };
  type Placed = ReturnType<typeof describe>;
  const touch = (a: Placed, b: Placed) => a.badgeX < b.badgeX + b.badgeW + badgeGap && b.badgeX < a.badgeX + a.badgeW + badgeGap;
  const distance = (a: Placed, b: Placed) => Math.abs(a.badgeX + a.badgeW / 2 - b.badgeX - b.badgeW / 2);

  // A map keeps the order of its first keys, so the bar of the newest press comes first.
  const bars = new Map<number, HistoryPinPoint[]>();
  for (const point of [...points].sort(newestFirst)) {
    const bar = bars.get(point.pin.anchorTime);
    if (bar) bar.push(point);
    else bars.set(point.pin.anchorTime, [point]);
  }
  const hosts: {box: Placed; members: HistoryPinPoint[]}[] = [];
  for (const presses of bars.values()) {
    const box = describe(presses);
    const host = hosts.filter(item => touch(item.box, box)).sort((a, b) => distance(a.box, box) - distance(b.box, box))[0];
    if (host) host.members.push(...presses);
    else hosts.push({box, members: [...presses]});
  }
  // Hosts are ordered newest first, so an older group always joins the newer one it touches.
  let groups = hosts.map(host => describe(host.members));
  for (let index = 1; index < groups.length; index++) {
    const older = groups[index];
    const newer = groups.slice(0, index).filter(item => touch(item, older)).sort((a, b) => distance(a, older) - distance(b, older))[0];
    if (!newer) continue;
    const joined = describe([...newer.members, ...older.members]);
    groups = groups.filter(item => item !== older).map(item => item === newer ? joined : item);
    index = 0;
  }
  // Not even the shortest label fits beside the chart's controls.
  if (groups.some(group => group.badgeW > room)) return [];
  return groups.map(({members, tally, label, badgeW, badgeX}) => {
    const chosen = members.find(member => member.pin.id === selectedId);
    const anchor = chosen ?? members[0];
    return {latest: members[0].pin, anchor: anchor.pin, anchorX: anchor.x, ids: members.map(member => member.pin.id),
      count: members.length, tally, label, selected: Boolean(chosen), badgeX, badgeW};
  }).sort((a, b) => a.badgeX - b.badgeX);
}
