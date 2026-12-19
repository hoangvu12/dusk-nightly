export interface RoomPostRecord {
  botId: string;
  text: string;
  at: number;
}

export interface RoomPostLog {
  posts: RoomPostRecord[];
  trippedAt?: number;
}

export type RoomPostRefusal = "duplicate" | "ring" | "breaker";

export type RoomPostDecision =
  | { allowed: true; log: RoomPostLog }
  | { allowed: false; refusal: RoomPostRefusal; message: string; log: RoomPostLog };

export interface RoomPostAttempt {
  botId: string;
  botName: string;
  text: string;
  now: number;
}

const DUPLICATE_WINDOW_MS = 60_000;
const RING_WINDOW_MS = 120_000;
const BREAKER_COOLDOWN_MS = 5 * 60_000;
const RETENTION_MS = Math.max(DUPLICATE_WINDOW_MS, RING_WINDOW_MS);

export function emptyRoomPostLog(): RoomPostLog {
  return { posts: [] };
}

function closesRing(posts: RoomPostRecord[], now: number, candidate: string): boolean {
  const senders = posts.filter((post) => now - post.at < RING_WINDOW_MS).map((post) => post.botId);
  const tail = [...senders.slice(-3), candidate];
  if (tail.length < 4) return false;
  const [first, second, third, last] = tail;
  return first === last && new Set([first, second, third]).size === 3;
}

/** Refusals are never recorded: counting them would let a blocked bot deepen its own block. */
export function decideRoomPost(log: RoomPostLog, attempt: RoomPostAttempt): RoomPostDecision {
  const { botId, botName, text, now } = attempt;
  const posts = log.posts.filter((post) => now - post.at < RETENTION_MS);
  const tripped = log.trippedAt !== undefined && now - log.trippedAt < BREAKER_COOLDOWN_MS ? log.trippedAt : undefined;
  const kept: RoomPostLog = tripped === undefined ? { posts } : { posts, trippedAt: tripped };
  const refuse = (refusal: RoomPostRefusal, message: string, next = kept): RoomPostDecision => ({ allowed: false, refusal, message, log: next });

  if (tripped !== undefined) {
    return refuse(
      "breaker",
      "Posting into this room is closed: its bots were answering each other in a loop. Do not call post_to_room again for this room, say what you wanted to post in your own reply, where the user will read it.",
    );
  }
  if (posts.some((post) => post.botId === botId && post.text === text && now - post.at < DUPLICATE_WINDOW_MS)) {
    return refuse(
      "duplicate",
      "You already posted that exact message in this room a moment ago, and it is still there. Do not post it again; treat it as delivered and move on.",
    );
  }
  if (closesRing(posts, now, botId)) {
    return refuse(
      "ring",
      `Posting into this room is now closed: ${botName} is completing a loop the room's bots have been passing between themselves. Do not retry, and do not post to another room instead: tell the user what is going round and let them decide.`,
      { posts, trippedAt: now },
    );
  }
  return { allowed: true, log: { posts: [...posts, { botId, text, at: now }] } };
}
