import type { VisitReason } from './feedback';
export { feedbackHint } from './feedback';

/**
 * What residents say out loud. Every line comes from something true about the
 * place they are at: its prices, how good it is, whether it is new, sold out
 * or closed, or what kind of sight it is. So the chatter doubles as hints for
 * the owner ("lovely flowers, but that price...").
 * Pure and deterministic: the same facts and seed give the same line.
 */

export type ChatPlace = {
  /** "Flower Shop", or the building's name when it has no business. */
  label: string;
  licensed: boolean;
  isNew: boolean;
  /** 0..1 service quality. */
  quality: number;
  attraction: number;
  /** A home, school, clinic or hall: nobody expects it to sell anything. */
  community?: 'housing' | 'school' | 'health' | 'civic' | null;
  feedback?: { reason: VisitReason; count: number }[];
  offers: { name: string; price: number; /** 0 = bottom of the allowed range, 1 = top. */ dear: number; soldOut: boolean; free: boolean }[];
  /** Mini-game crowns its owner holds on this island, with what they were for ("Sea bass · 68 cm", "Level 7"). */
  crown?: { game: 'fishing' | 'golf'; detail: string }[];
};

/** "Sea bass · 68 cm" -> "a 68 cm sea bass". */
const catchOf = (detail: string): string => {
  const [species, size] = detail.split(' · ');
  return size ? `a ${size} ${species.toLowerCase()}` : 'the biggest fish';
};

/**
 * Word about a champion's place: the owner holds the island's fishing record or is its best golfer. People come by
 * to see it, and say so. `buying` is a customer at the counter; otherwise a passer-by.
 */
export const crownLine = (crown: NonNullable<ChatPlace['crown']>[number], label: string, seed: number, buying = false): string => {
  if (crown.game === 'fishing') {
    return pick(buying
      ? [`Bought from the fishing champion! Wait till I tell everyone.`, `So this is where the record holder works. Worth the walk.`]
      : [`Did you hear? Whoever runs ${label} landed ${catchOf(crown.detail)}.`, `That's the fishing champion's place. I had to see it.`,
        `They say the owner of ${label} holds the island fishing record.`], seed);
  }
  return pick(buying
    ? [`Bought from the island's best golfer. Not bad at all.`, `The golf champion's shop! I'll be back.`]
    : [`The owner of ${label} is the best golfer on the island, you know.`, `I heard the golf champion runs ${label}. ${crown.detail}, apparently.`], seed);
};

export type ChatContext = { place: ChatPlace | null; mode: 'idle' | 'walk' | 'queue' | 'watch' | 'sit'; hour: number };

/** A name that brings its own article keeps only that one: "pass the The Last Fluke" reads "pass The Last Fluke". */
export const tidyLine = (s: string): string => s.replace(/\b[Tt]he (?=The\b)/g, '');
const pick = <T>(list: readonly T[], seed: number): T => {
  const v = list[Math.abs(Math.floor(seed)) % list.length];
  if (typeof v === 'string') return tidyLine(v) as T;
  if (Array.isArray(v)) return v.map(x => (typeof x === 'string' ? tidyLine(x) : x)) as T;
  return v;
};
const lower = (s: string): string => s.toLowerCase();

const AROUND = {
  day: ["I came out for one thing. It'll come back to me.", "Smell that? The breeze is coming off the water.", "I think I've walked past here twice today.", "I've got time. I'll take the long way."],
  evening: ["Hang on, I want a picture before the light goes.", "I'd better get back. I said I'd be home for dinner.", "Look how long my shadow is.", "Five more minutes. Then I'll head in."],
  night: ["Hear that? You can pick out each wave when it's this quiet.", "I always take the long way home at night.", "I'd better get home. I left the light on.", "Funny how different this corner looks at night."],
};

const COMMUNITY: Record<NonNullable<ChatPlace['community']>, string[]> = {
  housing: ["Keys, keys… oh, other pocket.", "I can see my window from here.", "Hope I remembered to bring the washing in."],
  school: ["I'll wait by the gate. Easier to spot them here.", "I used to know my whole timetable by heart.", "Did I put the lunch box in the bag this morning?"],
  health: ["Let me check the time on my appointment again.", "I've got my list of questions this time.", "A check-up, then I'm getting myself a coffee."],
  civic: ["Was I supposed to bring a pen?", "I said we'd meet out front. I'll wait here.", "I know I put that form in here somewhere."],
};

/** Two nearby people can take turns, with both sides talking about the same thing. */
export const neighborExchange = (ctx: ChatContext, seed: number): readonly [string, string] => {
  if (ctx.mode === 'queue') return ["Were you ahead of me?", "No, go on. I'm still deciding."];
  if (ctx.place?.community === 'school') return ["Picking someone up too?", "My little brother. He always takes his time."];
  if (ctx.place?.isNew && ctx.place.licensed) return ["Have you been in yet?", "First time. I'm having a look with you."];
  if (ctx.hour >= 20 || ctx.hour < 5.5) return ["Heading home?", "In a minute. Listen to the water."];
  return pick<readonly [string, string]>([
    ["Which way are you going?", "Around the long way. Walk with me?"],
    ["Hang on, is this yours?", "My coin! I didn't hear it drop."],
    ["Got a minute?", "For you? Yeah. What's up?"],
    ["Weren't you just over there?", "Left something at home. Second try."],
  ], seed);
};

/** One spoken line for a resident in this situation. */
export const chatterLine = (ctx: ChatContext, seed: number): string => {
  if (ctx.mode === 'sit') return pick(["I'll sit here a little longer.", "Ah, my feet needed that.", ctx.place ? `I'll remember ${ctx.place.label}. It's nice here.` : "Good spot to watch the island go by."], seed);
  const p = ctx.place;
  if (!p) {
    const part = ctx.hour >= 17.25 && ctx.hour < 20 ? AROUND.evening : ctx.hour >= 20 || ctx.hour < 5.5 ? AROUND.night : AROUND.day;
    return pick(part, seed);
  }
  const offer = p.offers.length > 0 ? pick(p.offers, seed >> 3) : null;
  const item = offer ? lower(offer.name) : '';
  const lines: string[] = [];

  if (!p.licensed) {
    // Nothing is sold here: a place people live around, a sight, or a building waiting for a business.
    if (p.community) return pick(COMMUNITY[p.community], seed);
    if (p.attraction >= 40) lines.push(`I'm trying to fit the whole ${p.label} in the picture.`, `I told them to meet me by the ${p.label}. Hard to miss.`, `Wait till you see the ${p.label} from this side.`);
    else lines.push(`Oh, it's closed. I'll try further along.`, `I always slow down when I pass the ${p.label}.`, `Wonder what this place used to be.`);
    return pick(lines, seed);
  }
  if (!offer) return pick([`So this is ${p.label}.`], seed);

  // A champion's place is talked about: "the owner caught the island's biggest fish!"
  if (p.crown?.length && seed % 3 === 1) return crownLine(p.crown[(seed >> 2) % p.crown.length], p.label, seed >> 4);
  // Bystanders relay a recurring observation about this particular shop.
  const reports = p.feedback?.filter(f => f.count >= 3) ?? [];
  if (reports.length && seed % 3 === 0) {
    const topic = pick(reports, seed);
    const remark = ({
      price: `People keep saying the prices at ${p.label} are steep.`,
      budget: `My neighbour wanted to try ${p.label}. Said she couldn't afford it this week.`,
      soldOut: `I heard people left ${p.label} empty-handed. It sold out.`,
      satisfied: `People passing ${p.label} say they've already had what they came out for.`,
      otherNeed: `I've heard people at ${p.label} say they came out for something else.`,
      substitute: `People have been finding the same sort of thing at another shop near ${p.label}.`,
      scenery: `I've heard good things about the view at ${p.label}.`,
      service: `People have been recommending the service at ${p.label}.`,
      value: `People say the prices at ${p.label} are good.`,
    } as Partial<Record<VisitReason, string>>)[topic.reason];
    if (remark) return remark;
  }
  if (offer.soldOut) return pick([`No more ${item}? I walked all the way over.`, `Sold out of ${item}. Should've stopped on my way in.`, `There goes my plan for ${item}. Tomorrow, then.`], seed);
  if (ctx.mode === 'queue') lines.push("Is this the end of the line?", "I'll hold your place if you need a minute.", `Still waiting. Gives me time to decide about the ${item}.`);
  if (offer.free) lines.push("Oh, it's free? I was looking for my change.", `You can just walk into ${p.label}? Come on, then.`);
  else if (offer.dear >= 0.75) lines.push(`Did that say ${offer.price} for ${item}? Let me look again.`, `I do want the ${item}. Maybe next time.`, "I'll sleep on it. That's a fair bit of money.");
  else if (offer.dear <= 0.25) lines.push(`${offer.price} coins for ${item}? I thought that was just the deposit.`, `At that price my sister would take two.`, `Remind me what ${item} cost back home? It's less here.`);
  else lines.push(`How much was the ${item} again? Oh, ${offer.price}.`, `I keep coming back to look at the ${item}.`, `The ${item} was on my list. What was the other thing?`);
  if (p.isNew) lines.push(`Was ${p.label} here last time we came through?`, "This is the new place I was telling you about.", "I haven't been inside yet. Fancy a look?");
  if (p.quality < 0.45) lines.push("Feels a bit bare in here, doesn't it?", "I thought I'd stay a while. Maybe some other time.");
  else if (p.quality >= 0.7) lines.push("They let me take my time here. I like that.", `I keep meaning to bring my sister to ${p.label}.`, "I'll come back here when I've got the afternoon free.");
  return pick(lines, seed);
};

/**
 * What a resident says right after buying: feedback for the owner. It names
 * the thing and the price, says whether it felt cheap, fair or dear, and gives
 * credit to the landmark that brought them there when there is one.
 */
export const purchaseLine = (place: ChatPlace, bought: { name: string; price: number }, drawnBy: string | null, seed: number): string => {
  const offer = place.offers.find((o) => o.name === bought.name) ?? place.offers[0];
  const item = lower(bought.name);
  const dear = offer ? offer.dear : 0.5;
  const lines: string[] = [];
  if (bought.price === 0) lines.push(`That was free? I love ${place.label}!`, `No ticket needed. What a treat.`);
  else if (dear >= 0.75) {
    lines.push(`Got the ${item}. ${bought.price} coins though... that stings.`, `Bought it, but ${bought.price} is a lot for ${item}.`, `Worth it? Barely, at ${bought.price}.`);
    if (drawnBy) lines.push(`Pricey, but I was here for the ${drawnBy} anyway.`, `${bought.price} for ${item}... well, the ${drawnBy} is right there.`);
  } else if (dear <= 0.25) lines.push(`${bought.price} coins for ${item}? Bargain!`, `So cheap! I'll tell my friends about ${place.label}.`, `Could have paid more for ${item} this good.`);
  else lines.push(`Nice ${item}. Fair price too.`, `Happy with my ${item}. ${bought.price} coins well spent.`);
  if (place.quality >= 0.7) lines.push(`Lovely! Best ${item} around.`, `${place.label} really knows what it's doing.`);
  else if (place.quality < 0.45) lines.push(`The ${item} was fine. The place could be nicer.`, `Okay ${item}. A bit bare in there.`);
  if (drawnBy && dear < 0.75) lines.push(`Came for the ${drawnBy}, stayed for the ${item}.`, `Lucky this is so close to the ${drawnBy}.`);
  if (place.isNew) lines.push(`First time at ${place.label}. I'll be back.`);
  return pick(lines, seed);
};

/** A customer's own decision from the settlement that produced the visit. */
export const visitLine = (reason: VisitReason, place: string, offer: string | null, price: number, skipped: string | undefined, seed = 0): string => {
  const item = offer?.toLowerCase() ?? 'this';
  if (skipped && offer) return pick([`That's the ${item} sorted. Saves me a trip to ${skipped}.`, `Oh, they had ${item} here. I was on my way to ${skipped}.`], seed);
  switch (reason) {
    case 'price': return pick(["Hmm. At that price, I think I'll leave it.", "I wanted it, but not quite that much.", `I'll come back to ${place} if the price comes down.`], seed);
    case 'budget': return pick(["Let me count again… no, I'm short.", "I can't stretch what's left in my pocket that far.", "Next time. I've only got a few coins on me."], seed);
    case 'soldOut': return pick(["Sold out? Ah, I should've come straight here.", "All gone. I knew I should've stopped earlier.", "Missed the last one. When do you get more?"], seed);
    case 'satisfied': return pick(["Still got some from earlier. I'm good, thanks.", "Another one? Tempting, but I'm sorted.", "I've already got what I came for."], seed);
    case 'scenery': return pick([`I'll stick around a bit now I've got my ${item}. Look at that view.`, `Got my ${item}. Mind if I enjoy the view a minute?`], seed);
    case 'value': return price > 0 ? pick([`Wait, just ${price} for ${item}? Thought it'd be more.`, `${price} for ${item}. I've even got change left.`], seed) : pick([`Hang on, it's free to get into ${place}?`, "I had my coins ready. Turns out it's free."], seed);
    case 'service': return pick([`They took their time with me here. Glad I got the ${item}.`, `Thanks for helping me pick out the ${item}.`], seed);
    case 'recommendation': return pick([`So this is the ${item} everyone told me to try.`, `My friend said to try the ${item}. Glad I listened.`], seed);
    case 'bought': return pick([`Right, got my ${item}. What was the other thing?`, `The ${item}, please. There you go.`, `One ${item} for me. Thanks!`], seed);
    case 'substitute': return pick([`I can get the same thing nearby. That's on my way home.`, `There's another place for that on my way back.`], seed);
    case 'otherNeed': return pick(["Just having a look. I came out for something else.", "I'd better stick to my list today.", `I'll pop back to ${place}. I've an errand to run first.`], seed);
  }
};
