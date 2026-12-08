import type { EconomyDTO } from '../../shared/api/contracts';
import { ISLAND_LEVELS, type IslandLevelId } from '../../shared/economy/progress';

/**
 * The island's bulletin: one comment on the island's post, written by the app and rewritten once an island day.
 * It says what kind of day it is, who earned most and which places were busiest, in words anyone scrolling the
 * thread can read without opening the game. Every number comes from the island's settled books.
 *
 * Names are written without "u/": a bulletin must not ping the people it mentions.
 */
const EVENTS: Record<string, [string, string]> = {
  calm: ['a quiet day', 'An ordinary day on the island.'],
  market: ['Market day', 'Everyone is out for food and drink.'],
  festival: ['a festival', 'Crowds are out for fun, shows and art.'],
  rain: ['a rainy day', 'Fewer people are out; those who are want a seat and a warm drink.'],
  holiday: ['a holiday', 'Nobody works. Everybody strolls, shops and sees the sights.'],
  ferry: ['Ferry day', 'Day visitors from the mainland: more people on the island.'],
};
const LEVELS: Record<IslandLevelId, string> = { hamlet: 'Hamlet', village: 'Village', town: 'Town', harbor: 'Port', city: 'City', capital: 'Capital' };
/** A name exactly as it was written: Markdown in it is escaped, so "rowan_x" stays "rowan_x" and "*Bay*" is not italic. */
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 40).replace(/([\\`*_~[\]()<>#|/])/g, '\\$1');
const coins = (n: number): string => `${n < 0 ? '−' : '+'}${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

export const bulletinText = (islandName: string, economy: EconomyDTO, /** What the island has become (an index into ISLAND_LEVELS). */ level?: number, /** The island's own day number, counted from its founding. */ islandDay?: number): string => {
  const [today, what] = EVENTS[economy.event] ?? EVENTS.calm;
  const [tomorrow] = EVENTS[economy.tomorrow] ?? EVENTS.calm;
  const open = economy.places.filter(p => p.licensed);
  const visits = economy.places.reduce((sum, p) => sum + p.placeVisitorsToday, 0);
  const lines = [
    `**${plain(islandName)} · island bulletin, day ${islandDay ?? economy.day}**`,
    '',
    `Today is **${today}**. ${what} Tomorrow: ${tomorrow}.`,
    '',
    `**${economy.population}** residents · **${open.length}** ${open.length === 1 ? 'place' : 'places'} open · **${visits.toLocaleString('en-US')}** visits so far today`,
  ];
  if (level !== undefined && ISLAND_LEVELS[level]) {
    const next = ISLAND_LEVELS[level + 1];
    lines.push('', next
      ? `This island is a **${LEVELS[ISLAND_LEVELS[level].id]}**. ${Math.max(1, next.residents - economy.population)} more residents and it becomes a ${LEVELS[next.id]}; the island's contributors then receive founders' grants.`
      : `This island is a **${LEVELS[ISLAND_LEVELS[level].id]}**: as large as an island gets.`);
  }
  // Yesterday's closed books when there are any; otherwise the day so far.
  const closed = economy.ranking.some(row => (economy.ownerNet[row.userId]?.yesterday ?? 0) !== 0);
  const owners = economy.ranking
    .map(row => ({ name: row.name, places: row.places, net: closed ? economy.ownerNet[row.userId]?.yesterday ?? 0 : row.today }))
    .filter(row => row.net > 0)
    .sort((a, b) => b.net - a.net)
    .slice(0, 3);
  if (owners.length) {
    lines.push('', closed ? '**Top owners yesterday**' : '**Top owners today, so far**', '');
    owners.forEach((row, i) => lines.push(`${i + 1}. ${plain(row.name)}: ${coins(row.net)} Coins from ${row.places} ${row.places === 1 ? 'place' : 'places'}`));
  }
  const busiest = open
    .map(p => ({ name: plain(p.label ?? p.name), net: closed ? p.netYesterday ?? 0 : p.netToday, fame: p.fame }))
    .filter(p => p.net > 0)
    .sort((a, b) => b.net - a.net)
    .slice(0, 3);
  if (busiest.length) {
    lines.push('', closed ? '**Best places yesterday**' : '**Best places today, so far**', '');
    for (const p of busiest) lines.push(`- ${p.name}: ${coins(p.net)} Coins${p.fame > 0 ? ` · well known, it brought ${p.fame} new residents` : ''}`);
  }
  if (open.length === 0) lines.push('', 'There are no shops open here right now.');
  else if (open.length === 1 && open[0].placeVisitorsToday === 0) {
    lines.push('', 'The shop is open and waiting for its first visitor of the day.');
  }
  lines.push('', '*Open the post to build, collect and climb the board. This comment is rewritten once an island day.*');
  return lines.join('\n');
};
