import type { Refusal } from "./lobby.ts";

/** What one day on Cloudflare's free plan has for all objects of the account together: requests, and seconds in which one object is awake. */
const DAY = { requests: 100_000, seconds: 13_000 / 0.128 } as const;
/**
 * Incoming messages that count as one request. The price list says 20, but calls that "billing-only": whether the free limit counts the same way stands
 * nowhere, and people report that they were cut off early. ponytail: every message counts in full until somebody has tried it out. With 20 there is twenty
 * times as much to play.
 */
const MESSAGES = 1;
/** Shares of the day. From the first on no new match begins, and at the second every line is cut. What is left belongs to the other projects of the account. */
const SHARE = { begin: 0.65, play: 0.8 } as const;
const MS_A_DAY = 86_400_000;

/** `day`: counted since 1970. Cloudflare's days begin at midnight UTC. */
export interface Spent {
  day: number;
  requests: number;
  seconds: number;
}

/** What to tell somebody for whom nothing is left today. */
export const noneLeft = (now: number): Required<Refusal> => ({ text: "The server has no time left for today.", again: (Math.floor(now / MS_A_DAY) + 1) * MS_A_DAY });

/**
 * How much of the day the game has used up. Once a limit of the free plan is reached, everything on the account that keeps an object stands still until
 * midnight UTC, and that is more than this game. So it counts for itself and stops before.
 */
export class Budget {
  constructor(private spent: Spent) {}

  private today(now: number): Spent {
    const day = Math.floor(now / MS_A_DAY);
    if (day !== this.spent.day) this.spent = { day, requests: 0, seconds: 0 };
    return this.spent;
  }
  connection(now: number): void {
    this.today(now).requests++;
  }
  message(now: number): void {
    this.today(now).requests += 1 / MESSAGES;
  }
  awake(now: number, seconds: number): void {
    this.today(now).seconds += seconds;
  }
  /** "last": matches are still played to their end, but no new one begins. */
  stage(now: number): "open" | "last" | "shut" {
    const { requests, seconds } = this.today(now);
    const used = Math.max(requests / DAY.requests, seconds / DAY.seconds);
    return used < SHARE.begin ? "open" : used < SHARE.play ? "last" : "shut";
  }
  /** To be kept while the object sleeps. */
  get state(): Readonly<Spent> {
    return this.spent;
  }
}
