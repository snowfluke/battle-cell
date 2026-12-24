import type { Region } from "../shared/human.ts";
import { clamp } from "../shared/math.ts";

const ONE_SHOTS = [
  "step0", "step1", "step2", "hit0", "hit1", "hit2", "jump", "land", "dash", "climb", "bounce", "swing", "swing_big", "stab", "kick", "hurt", "zap",
  "disc", "disc_hit", "nail", "squeeze", "splat", "mites", "powder", "wax", "pickup", "pickup_weapon", "healed", "crack", "hatch", "death", "kill",
  "warn", "crate_fall", "crate_land", "tick", "start", "ui", "win", "lose", "heart", "needle", "noticed", "tagged", "gulp", "cell_die",
  "trait_virus", "trait_bacterium", "trait_fungus", "trait_amoeba", "trait_parasite", "trait_prion", "mosquito",
] as const;
export type Sound = (typeof ONE_SHOTS)[number];
const LOOPS = ["amb_blood", "amb_lungs", "amb_gut", "amb_brain", "foam", "feed", "music_lobby", "music_tense"] as const;
type Loop = (typeof LOOPS)[number];
const LOOP_FROM = 0.12;
const MAX_VOICES = 26;

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/** All sound. Silent until the first tap, because browsers require one. */
export class Sounds {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private lengths: Record<string, number> = {};
  private readonly loops = new Map<Loop, Playing>();
  private readonly wanted = new Map<Loop, number>();
  private volume = 0.8;
  private voices = 0;
  private earX = 0;
  private earY = 0;
  private earZ = 0;
  private rightX = 1;
  private rightZ = 0;
  private nextHeart = 0;

  /** Call from a tap or key press. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    const squash = ctx.createDynamicsCompressor();
    squash.threshold.value = -14;
    squash.ratio.value = 5;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(squash).connect(ctx.destination);
    void this.load(ctx);
  }
  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  private async load(ctx: AudioContext): Promise<void> {
    const res = await fetch("audio/loops.json");
    if (!res.ok) throw new Error(`audio/loops.json: ${res.status}`);
    this.lengths = (await res.json()) as Record<string, number>;
    await Promise.all(
      [...LOOPS, ...ONE_SHOTS].map(async (n) => {
        const r = await fetch(`audio/${n}.mp3`);
        if (!r.ok) throw new Error(`audio/${n}.mp3: ${r.status}`);
        this.buffers.set(n, await ctx.decodeAudioData(await r.arrayBuffer()));
        const v = this.wanted.get(n as Loop);
        if (v !== undefined) this.loop(n as Loop, v);
      }),
    );
  }

  hear(x: number, y: number, z: number, yaw: number): void {
    this.earX = x;
    this.earY = y;
    this.earZ = z;
    this.rightX = Math.cos(yaw);
    this.rightZ = -Math.sin(yaw);
  }

  play(name: Sound, o: { at?: { x: number; y: number; z: number }; gain?: number; rate?: number; range?: number } = {}): void {
    const { ctx, master } = this;
    const buffer = this.buffers.get(name);
    if (!ctx || !master || !buffer || ctx.state !== "running" || this.voices >= MAX_VOICES) return;
    let gain = o.gain ?? 1;
    let pan = 0;
    let muffle = 0;
    if (o.at) {
      const dx = o.at.x - this.earX;
      const dz = o.at.z - this.earZ;
      const d = Math.sqrt(dx * dx + dz * dz + (o.at.y - this.earY) ** 2);
      const range = o.range ?? 42;
      if (d > range) return;
      gain *= (1 - d / range) ** 1.7;
      pan = d < 1.5 ? 0 : clamp((dx * this.rightX + dz * this.rightZ) / d, -1, 1) * 0.75;
      muffle = d / range;
    }
    if (gain < 0.01) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = (o.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = gain;
    let last: AudioNode = source;
    if (muffle > 0.25) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = 9000 * (1 - muffle) + 700;
      last = last.connect(f);
    }
    if (pan !== 0) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      last = last.connect(p);
    }
    last.connect(g).connect(master);
    this.voices++;
    source.onended = () => {
      this.voices--;
      g.disconnect();
    };
    source.start();
  }

  /** Sets how loud a loop should be. Zero fades it out and stops it. */
  loop(name: Loop, volume: number, rate = 1): void {
    this.wanted.set(name, volume);
    const { ctx, master } = this;
    const buffer = this.buffers.get(name);
    if (!ctx || !master || !buffer) return;
    let p = this.loops.get(name);
    if (!p) {
      if (volume <= 0) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = LOOP_FROM;
      source.loopEnd = LOOP_FROM + this.lengths[name];
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(master);
      source.start(0, LOOP_FROM);
      p = { source, gain };
      this.loops.set(name, p);
    }
    p.source.playbackRate.setTargetAtTime(rate, ctx.currentTime, 0.4);
    p.gain.gain.setTargetAtTime(volume, ctx.currentTime, 0.25);
    if (volume <= 0) {
      p.source.stop(ctx.currentTime + 1.6);
      this.loops.delete(name);
    }
  }
  /** What an organ sounds like from inside. */
  ambience(region: Region | null): void {
    const want: Loop = region === "brain" ? "amb_brain" : region === "lung" ? "amb_lungs" : region === "gut" || region === "stomach" || region === "liver" ? "amb_gut" : "amb_blood";
    for (const a of ["amb_blood", "amb_lungs", "amb_gut", "amb_brain"] as const) this.loop(a, region !== null && a === want ? 0.42 : 0);
  }
  music(which: "music_lobby" | null): void {
    this.loop("music_lobby", which ? 0.42 : 0);
    this.loop("music_tense", 0);
  }

  /** The host's pulse. It is the clock of the match: fewer bugs left, faster heart. */
  heartbeat(now: number, perMinute: number, gain: number): boolean {
    if (now < this.nextHeart) return false;
    this.nextHeart = now + 60 / perMinute;
    this.play("heart", { gain });
    return true;
  }
}
