import type { Kind, PlaceId } from "../shared/land.ts";
import { clamp } from "../shared/math.ts";

const ONE_SHOTS = [
  // Interface and match.
  "ui", "ui_back", "tick", "start", "win", "lose", "heart",
  // Moving.
  "cross_out", "cross_in", "dash", "jump", "land", "bounce", "splash",
  // Steps, a few for each kind of ground.
  "step_soft0", "step_soft1", "step_soft2", "step_soft3", "step_bone0", "step_bone1", "step_bone2", "wade0", "wade1", "wade2", "wade3",
  // Fighting.
  "hit0", "hit1", "hit2", "hurt0", "hurt1", "hit_cell", "kill", "death", "lysis", "level_up",
  // Things found.
  "take", "take_weapon", "heal", "membrane", "empty",
  // Germ attacks and weapons.
  "virion", "toxin", "spores", "lash", "drill", "sickle", "sickle_back", "acid", "acid_burst", "phages", "clot", "nerve",
  // Traits.
  "trait_virus", "trait_bacterium", "trait_fungus", "trait_amoeba", "trait_parasite", "trait_prion", "trait_ready",
  // The immune system.
  "hunted", "neutrophil_strike", "macrophage_windup", "macrophage_strike", "tcell_strike", "immune_die",
  // The fever and the dead.
  "circle_closes", "circle_closed", "spore", "revive",
  // The bite. The intro_ ones follow client/intro/cues.ts.
  "mosquito_fly", "mosquito_probe", "needle_in", "eject", "intro_garden", "intro_dive", "intro_chatter",
  // The patient, heard from inside. The last one is every beat of the heart, for whoever is beside it.
  "hum", "cough", "groan", "heart_great",
] as const;
export type Sound = (typeof ONE_SHOTS)[number];
const LOOPS = [
  "amb_land", "amb_cell", "amb_brain", "amb_lungs", "amb_spleen", "amb_gut", "amb_stomach", "needle_down",
  "river", "glide", "fire", "infect", "beam", "burn", "music_lobby", "music_match", "music_last",
] as const;
export type Loop = (typeof LOOPS)[number];

/** Where the listener is, for the ambience. */
export type Surroundings = "needle" | "air" | "land" | "cell";
export type Track = "lobby" | "match" | "last";

/** How loud each bed is in each surrounding. The files already carry the mix, so 1 is "as designed". */
const BEDS: Record<Surroundings, Partial<Record<Loop, number>>> = {
  needle: { needle_down: 1, amb_land: 0.6 },
  // The wind can be set with `loop("glide", ...)` after this, to follow how steeply one dives.
  air: { glide: 0.85, amb_land: 0.6 },
  land: { amb_land: 1 },
  cell: { amb_cell: 1 },
};
const SURROUND_BEDS: readonly Loop[] = ["amb_land", "amb_cell", "needle_down", "glide"];
/** What the game sets by distance. */
const NEARBY: readonly Loop[] = ["river", "fire"];
/** Some places add their own layer on top, fainter the more there is between you and it. The heart's is its beat: see `heartbeat`. */
const PLACE_LAYERS: Partial<Record<PlaceId, Loop>> = { brain: "amb_brain", lungs: "amb_lungs", spleen: "amb_spleen", gut: "amb_gut", stomach: "amb_stomach" };
const LAYER_LEVEL: Record<Surroundings, number> = { needle: 0, air: 0, land: 0.75, cell: 0.35 };
/** Loops of the world around you: they go through the membrane when you are in a cell, and step back with the other beds. */
const OUTSIDE: ReadonlySet<Loop> = new Set<Loop>([...Object.values(PLACE_LAYERS), ...NEARBY]);
/** Loops of what you are doing or what is done to you. They neither duck nor muffle. */
const ACTIONS: ReadonlySet<Loop> = new Set<Loop>(["infect", "beam", "burn"]);
/** Loop volumes move in these steps, so that a distance that creeps every frame does not queue a change every frame. */
const VOLUME_STEP = 0.02;

/** What a step sounds like on each kind of ground. */
type Footing = "soft" | "bone" | "wet";
const FOOTING: Record<Kind, Footing | null> = {
  outside: null,
  skin: "soft", fat: "soft", tissue: "soft", muscle: "soft", marrow: "soft", brain: "soft", lung: "soft", heart: "soft", liver: "soft", gall: "soft",
  stomach: "soft", spleen: "soft", kidney: "soft", colon: "soft", gut: "soft", bladder: "soft", eye: "soft", mouth: "soft", tongue: "soft",
  bone: "bone", pipe: "bone",
  acid: "wet", urine: "wet", blood: "wet",
};
/** While one of these sounds, one's own steps step back: a shot fifteen units off is no louder than they are. */
const FIGHTING: ReadonlySet<Sound> = new Set<Sound>([
  "virion", "toxin", "spores", "lash", "drill", "sickle", "sickle_back", "acid", "acid_burst", "phages", "clot", "nerve",
  "neutrophil_strike", "macrophage_windup", "macrophage_strike", "tcell_strike", "hit0", "hit1", "hit2", "hurt0", "hurt1",
]);
const STEPS: Record<Footing, readonly Sound[]> = {
  soft: ["step_soft0", "step_soft1", "step_soft2", "step_soft3"],
  bone: ["step_bone0", "step_bone1", "step_bone2"],
  wet: ["wade0", "wade1", "wade2", "wade3"],
};
/** Units a second below which one stands, and the most a step is counted at: a correction from the server must not rattle. */
const STILL = 2;
const FASTEST = 30;
/** Units from one step to the next: longer the faster one runs, as with any runner. About four a second at full speed, two at a stroll. */
const stride = (speed: number): number => 1.7 + 0.16 * speed;

/** The beat all three tracks are written on. Urgency plays them up to this much faster. */
const MUSIC_BPM = 72;
const MUSIC_RUSH = 0.35;

/** Nothing outside a cell is heard above this while you are in one. */
const CELL_CUTOFF = 900;
const OPEN_CUTOFF = 18000;

/** Where a loop starts inside its file: the file is wrapped on both sides, see assets-src/audio/synth.py. */
const LOOP_FROM = 0.12;
/** Positional sounds are dropped above the first number, your own only above the second. */
const MAX_WORLD_VOICES = 20;
const MAX_VOICES = 30;
/** A crowd firing at once is one sound, not twenty: copies on top of each other only get louder. */
const SAME_SOUND_GAP = 0.04;
/** The browser's compressor adds 3.6 dB of its own make-up gain at these settings. This takes it off again. */
const UNDO_MAKEUP = 0.66;
/** These carry a tune or a timing, so their pitch is not varied. */
const STEADY: ReadonlySet<Sound> = new Set<Sound>([
  "ui", "ui_back", "tick", "start", "win", "lose", "heart", "heart_great", "level_up", "trait_ready", "hunted", "circle_closes", "circle_closed",
  "macrophage_windup", "mosquito_fly", "intro_garden", "intro_dive", "intro_chatter",
]);
/** Moments big enough that the music and ambience step back for them. */
const DUCKS: Partial<Record<Sound, number>> = { lysis: 0.4, death: 0.5, circle_closes: 0.5, circle_closed: 0.55, hunted: 0.08, win: 0.35, lose: 0.35 };

/**
 * The opening film's cue sheet (client/intro/cues.ts), found by how each line starts.
 * Null: the sound of an earlier line is still covering this moment.
 */
const CUES: readonly (readonly [string, Sound | null])[] = [
  ["evening garden", "intro_garden"],
  ["mosquito whine begins", "mosquito_fly"],
  ["whine comes closer", null],
  ["whine loud and close", null],
  ["touchdown", null],
  ["probing tap", "mosquito_probe"],
  ["needle breaks the skin", "needle_in"],
  ["15 Hz", null],
  ["dive", "intro_dive"],
  ["tissue opens", null],
  ["germs in the needle", "intro_chatter"],
  ["warm muffled swell", null],
];

export interface PlayOptions {
  /** Where it happens. Leave out for your own germ and the interface. */
  at?: { x: number; y: number; z: number };
  gain?: number;
  rate?: number;
  /** Heard up to this far, 42 by default. */
  range?: number;
  /** It happens in the same cell as you, so the membrane does not muffle it. */
  inside?: boolean;
}

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
  volume: number;
  rate: number;
}
interface Voice {
  name: Sound;
  source: AudioBufferSourceNode;
  gain: GainNode;
}
interface Graph {
  ctx: AudioContext;
  master: GainNode;
  /** Your own sounds and the interface. */
  near: GainNode;
  /** Everything outside you. It goes through the membrane when you are in a cell. */
  wall: BiquadFilterNode;
  /** Ambience and music, which duck under big moments. */
  beds: GainNode;
  /** The loops of the world around you: they duck like the beds, and go through the membrane like other outside sounds. */
  around: GainNode;
}

/** All sound. Silent until the first tap, because browsers require one. */
export class Sounds {
  private graph: Graph | null = null;
  private readonly buffers = new Map<Sound | Loop, AudioBuffer>();
  private lengths: Record<string, number> = {};
  private readonly loops = new Map<Loop, Playing>();
  private readonly wanted = new Map<Loop, { volume: number; rate: number }>();
  private readonly live = new Set<Voice>();
  private readonly lastPlayed = new Map<Sound, number>();
  private volume = 0.8;
  private where: Surroundings | null = null;
  private spot: PlaceId | null = null;
  /** The opening film is playing. */
  private film = false;
  private earX = 0;
  private earY = 0;
  private earZ = 0;
  private rightX = 1;
  private rightZ = 0;
  private nextHeart = 0;
  /** Units run since the last step, and how many there are to the next. */
  private walked = 0;
  private ahead = stride(0);
  private stepped = 0;
  private leftFoot = false;

  /** Call from a tap or key press. */
  unlock(): void {
    if (this.graph) {
      if (this.graph.ctx.state !== "running") void this.graph.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 8;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.2;
    const trim = ctx.createGain();
    trim.gain.value = UNDO_MAKEUP;
    limiter.connect(trim).connect(ctx.destination);
    const master = ctx.createGain();
    master.gain.value = this.volume;
    master.connect(limiter);
    const near = ctx.createGain();
    near.connect(master);
    const wall = ctx.createBiquadFilter();
    wall.type = "lowpass";
    wall.Q.value = 0.5;
    wall.frequency.value = this.where === "cell" ? CELL_CUTOFF : OPEN_CUTOFF;
    wall.connect(master);
    const beds = ctx.createGain();
    beds.connect(master);
    const around = ctx.createGain();
    around.connect(wall);
    this.graph = { ctx, master, near, wall, beds, around };
    void this.load(ctx);
  }

  /** The rest of the sounds wait for this. On a slow line the pictures of the opening come first. */
  hold: Promise<unknown> = Promise.resolve();

  setVolume(v: number): void {
    this.volume = v;
    if (this.graph) this.graph.master.gain.value = v;
  }

  private async load(ctx: AudioContext): Promise<void> {
    const res = await fetch("audio/loops.json");
    if (!res.ok) throw new Error(`audio/loops.json: ${res.status}`);
    this.lengths = (await res.json()) as Record<string, number>;
    const one = async (name: Sound | Loop): Promise<void> => {
      const r = await fetch(`audio/${name}.mp3`);
      if (!r.ok) throw new Error(`audio/${name}.mp3: ${r.status}`);
      this.buffers.set(name, await ctx.decodeAudioData(await r.arrayBuffer()));
      const want = this.wanted.get(name as Loop);
      if (want) this.loop(name as Loop, want.volume, want.rate);
    };
    // What the menu needs comes first.
    const first: (Sound | Loop)[] = ["ui", "ui_back", "music_lobby", "amb_land"];
    await Promise.all(first.map(one));
    await this.hold;
    // A few at a time, so that the shapes of the body, which come at the same moment, get most of the line.
    const rest = [...LOOPS, ...ONE_SHOTS].filter((n) => !first.includes(n));
    const line = async (): Promise<void> => {
      for (let n = rest.shift(); n; n = rest.shift()) await one(n);
    };
    await Promise.all([line(), line(), line()]);
  }

  /** The listener: a point, and the way it faces around the vertical. Looking up or down changes nothing. */
  hear(x: number, y: number, z: number, yaw: number): void {
    this.earX = x;
    this.earY = y;
    this.earZ = z;
    this.rightX = Math.cos(yaw);
    this.rightZ = -Math.sin(yaw);
  }

  play(name: Sound, o: PlayOptions = {}): void {
    const graph = this.graph;
    const buffer = this.buffers.get(name);
    if (!graph || !buffer || graph.ctx.state !== "running") return;
    const { ctx } = graph;
    let gain = o.gain ?? 1;
    let pan = 0;
    let far = 0;
    let own = true;
    if (o.at) {
      const dx = o.at.x - this.earX;
      const dz = o.at.z - this.earZ;
      const d = Math.sqrt(dx * dx + dz * dz + (o.at.y - this.earY) ** 2);
      const range = o.range ?? 42;
      if (d >= range) return;
      // What happens within arm's reach is yours: full, centred and not behind the membrane.
      own = d < 2.5;
      far = d / range;
      gain *= own ? 1 : (1 - far) ** 1.6;
      pan = own ? 0 : clamp((dx * this.rightX + dz * this.rightZ) / d, -1, 1) * 0.75;
    }
    if (gain < 0.01) return;
    if (this.live.size >= (own ? MAX_VOICES : MAX_WORLD_VOICES)) return;
    if (ctx.currentTime - (this.lastPlayed.get(name) ?? -1) < SAME_SOUND_GAP) return;
    this.lastPlayed.set(name, ctx.currentTime);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = (o.rate ?? 1) * (STEADY.has(name) ? 1 : 0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = gain;
    let last: AudioNode = source;
    // Water eats the high notes with distance.
    if (far > 0.2) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.Q.value = 0.5;
      f.frequency.value = 800 + 9000 * (1 - far) ** 2;
      last = last.connect(f);
    }
    if (pan !== 0) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      last = last.connect(p);
    }
    // The heart is the patient's, so it is outside you too.
    const outside = name === "heart" || name === "heart_great" || (!own && !o.inside);
    last.connect(g).connect(outside ? graph.wall : graph.near);
    const voice: Voice = { name, source, gain: g };
    this.live.add(voice);
    source.onended = () => {
      this.live.delete(voice);
      g.disconnect();
    };
    source.start();

    const duck = DUCKS[name];
    if (duck !== undefined && own) {
      for (const { gain: level } of [graph.beds, graph.around]) {
        level.cancelScheduledValues(ctx.currentTime);
        level.setTargetAtTime(duck, ctx.currentTime, 0.03);
        level.setTargetAtTime(1, ctx.currentTime + Math.min(1.5, buffer.duration * 0.7), 0.4);
      }
    }
  }

  /**
   * The steps of your own germ. Call every frame with how fast it goes over the ground, and what it runs on: null when it is not on the ground.
   * In a cell the ground is soft, whatever lies under the cell.
   */
  feet(dt: number, speed: number, ground: Kind | null): void {
    const footing = ground && (this.where === "cell" ? "soft" : FOOTING[ground]);
    if (!footing || speed < STILL) {
      // Off the ground the landing has its own sound. Standing, the first step comes soon after one sets off.
      this.walked = footing ? this.ahead * 0.6 : 0;
      return;
    }
    // A long frame, as after a hidden tab, is not a long way.
    this.walked += Math.min(speed, FASTEST) * Math.min(dt, 0.1);
    if (this.walked < this.ahead) return;
    this.walked = 0;
    // Nobody runs like a machine.
    this.ahead = stride(Math.min(speed, FASTEST)) * (0.9 + Math.random() * 0.2);
    this.leftFoot = !this.leftFoot;
    // Steps give way first when much else is going on.
    if (this.live.size >= MAX_WORLD_VOICES) return;
    const set = STEPS[footing];
    let gain = 0.8 + Math.random() * 0.35;
    for (const v of this.live) if (FIGHTING.has(v.name)) {
      gain *= 0.5;
      break;
    }
    // Never the same one twice in a row.
    this.stepped = (this.stepped + 1 + Math.floor(Math.random() * (set.length - 1))) % set.length;
    this.play(set[this.stepped], { gain, rate: this.leftFoot ? 1 : 0.93 });
  }

  /** Fades out a one-shot that is still playing, such as the opening film's when it is skipped. */
  cut(name: Sound): void {
    const graph = this.graph;
    if (!graph) return;
    for (const v of this.live) {
      if (v.name !== name) continue;
      v.gain.gain.setTargetAtTime(0, graph.ctx.currentTime, 0.04);
      v.source.stop(graph.ctx.currentTime + 0.25);
    }
  }

  /** One line of the opening film's cue sheet, at its moment. The ambience stays silent until `place` is called again. */
  cue(what: string): void {
    this.place(null, null);
    this.film = true;
    const found = CUES.find(([start]) => what.startsWith(start));
    if (!found) console.warn(`No sound for the opening cue "${what}"`);
    else if (found[1]) this.play(found[1], { gain: what.includes("firmer") ? 1.4 : 1 });
  }

  /**
   * Sets how loud a loop should be. Zero fades it out and stops it. Cheap to call every frame.
   * For `infect`, raise the rate with the progress: 1 + 0.6 * progress climbs as the cell is about to burst.
   * `river` and `fire` are for the game to set by the distance to the nearest of each, `glide` by how fast one falls.
   */
  loop(name: Loop, volume: number, rate = 1): void {
    const level = Math.round(volume / VOLUME_STEP) * VOLUME_STEP;
    this.wanted.set(name, { volume: level, rate });
    const graph = this.graph;
    const buffer = this.buffers.get(name);
    if (!graph || !buffer) return;
    const { ctx } = graph;
    let p = this.loops.get(name);
    if (!p) {
      if (level <= 0) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = LOOP_FROM;
      source.loopEnd = LOOP_FROM + this.lengths[name];
      source.playbackRate.value = rate;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const action = ACTIONS.has(name);
      source.connect(gain).connect(OUTSIDE.has(name) ? graph.around : action ? graph.near : graph.beds);
      // A place never sounds the same twice; a tune starts at its beginning.
      const tune = name.startsWith("music") || action;
      source.start(0, LOOP_FROM + (tune ? 0 : Math.random() * this.lengths[name]));
      p = { source, gain, volume: 0, rate };
      this.loops.set(name, p);
    }
    if (rate !== p.rate) {
      p.source.playbackRate.setTargetAtTime(rate, ctx.currentTime, 0.3);
      p.rate = rate;
    }
    // The action's own loops answer at once, and the wind is gone when one lands; places and music cross-fade.
    const quick = name === "infect" || name === "beam";
    if (level !== p.volume) {
      p.gain.gain.setTargetAtTime(level, ctx.currentTime, quick ? 0.06 : name === "glide" ? 0.15 : 0.35);
      p.volume = level;
    }
    if (level <= 0) {
      p.source.stop(ctx.currentTime + (quick ? 0.4 : name === "glide" ? 1 : 2.2));
      this.loops.delete(name);
    }
  }

  /** Cross-fades the ambience to where you are, and muffles everything outside while you are in a cell. `at`: the place with a name, or null. */
  place(where: Surroundings | null, at: PlaceId | null): void {
    if (where === this.where && at === this.spot) return;
    // Back in the game: whatever the film still has playing ends here, also when it was skipped.
    if (where && this.film) {
      this.film = false;
      for (const [, sound] of CUES) if (sound) this.cut(sound);
    }
    const moved = where !== this.where;
    this.where = where;
    this.spot = at;
    if (this.graph) this.graph.wall.frequency.setTargetAtTime(where === "cell" ? CELL_CUTOFF : OPEN_CUTOFF, this.graph.ctx.currentTime, 0.12);
    // Only when the surrounding changes, so that what the game has set since stays while one runs from place to place.
    if (moved) for (const bed of SURROUND_BEDS) this.loop(bed, where ? (BEDS[where][bed] ?? 0) : 0);
    if (!where) for (const bed of NEARBY) this.loop(bed, 0);
    const layer = at ? PLACE_LAYERS[at] : undefined;
    for (const bed of Object.values(PLACE_LAYERS)) this.loop(bed, where && bed === layer ? LAYER_LEVEL[where] : 0);
  }

  /** `urgency` 0..1 plays the track faster and a little louder. */
  music(which: Track | null, urgency = 0): void {
    const u = clamp(urgency, 0, 1);
    // Steps, so that a value that creeps every frame does not queue a change every frame.
    const step = Math.round(u * 20) / 20;
    for (const track of ["lobby", "match", "last"] as const) {
      this.loop(`music_${track}`, track === which ? 1 + 0.25 * step : 0, track === "lobby" ? 1 : 1 + MUSIC_RUSH * step);
    }
  }

  /** The heart rate at which the music's pulse and the heart agree. */
  static tempo(urgency: number): number {
    return MUSIC_BPM * (1 + MUSIC_RUSH * clamp(urgency, 0, 1));
  }

  /** The host's pulse. It is the clock of the match: fewer bugs left, faster heart. True on each beat. */
  heartbeat(now: number, perMinute: number, gain = 1): boolean {
    // A new match may start its clock again from zero.
    if (now < this.nextHeart && this.nextHeart - now < 3) return false;
    this.nextHeart = now + 60 / perMinute;
    // Beside the heart the match's own beat is the great one, so that there are never two hearts out of step.
    if (this.spot === "heart" && (this.where === "land" || this.where === "cell")) this.play("heart_great", { gain: Math.min(gain, 1.1) });
    else this.play("heart", { gain });
    return true;
  }
}
