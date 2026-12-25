import { BTN } from "../shared/body.ts";
import { clamp } from "../shared/math.ts";

export type Action = keyof typeof BTN;
export interface Sample {
  mx: number;
  mz: number;
  buttons: number;
  /** Those that have just gone down. */
  pressed: number;
}
const KEYS: Partial<Record<string, Action>> = {
  Space: "jump", ShiftLeft: "dash", ShiftRight: "dash", KeyE: "trait",
};
/** Keys somebody presses who wants to play. Others, like the ones for switching windows, must not catch the mouse. */
const PLAYS = /^(Key[WASDEFZ]|Arrow\w+|Space|Shift\w+)$/;
/** Also means "let me out" while still in the needle. Running does not: whoever only tries the keys should not fall out by accident. */
const LEAVES = BTN.jump;

const PITCH_MAX = 1.35;
const STICK_RADIUS = 58;
/** Shares of the stick's radius: nothing below the first, full speed from the second on. */
const STICK_DEAD = 0.14;
const STICK_FULL = 0.6;
/** A touch this short and this still is a tap. Not everybody has a quick finger, and a still one means nothing else. */
const TAP_MS = 500;
const TAP_PX = 12;
const MOUSE_TURN = 0.0023;
/** Radians per pixel of a slow finger; a fast swipe turns up to `top` times as far, so turning round takes one. */
const TOUCH_TURN = { base: 0.0046, slow: 0.75, perSpeed: 0.7, top: 2.1 };

interface Finger {
  x: number;
  y: number;
  t: number;
  startX: number;
  startY: number;
  startT: number;
}

/** Turns keyboard, mouse and fingers into the same few numbers. */
export class Controls {
  yaw = 0;
  pitch = -0.12;
  look = 1;
  enabled = false;
  onPing: () => void = () => {};
  /** The action button, on the keyboard or on the screen. */
  onAct: () => void = () => {};
  onMap: () => void = () => {};
  onMenu: () => void = () => {};
  /** A tap or click on the picture, whatever is going on, and where. With the mouse caught that is the crosshair. The game decides what it means (skip, next to watch, land there). */
  onTap: (x: number, y: number) => void = () => {};
  /** Set by the HUD while only watching: a click then must not catch the mouse, or "Play again" is out of reach. */
  watching = false;
  /** Set by the HUD while the body map is open and needs the mouse. */
  reading = false;

  private fingered = false;
  private readonly keys = new Set<string>();
  private held = 0;
  private tapped = 0;
  private turnedAt = performance.now();
  /** How far the view was swung just now, fading within a tenth of a second. */
  private swung = 0;
  private stickId: number | null = null;
  private stickX = 0;
  private stickY = 0;
  private stickDown: Finger | null = null;
  private stickDx = 0;
  private stickDy = 0;
  private readonly lookers = new Map<number, Finger>();

  constructor(
    private readonly surface: HTMLElement,
    private readonly stick: HTMLElement,
    private readonly knob: HTMLElement,
  ) {
    this.touch = matchMedia("(pointer: coarse)").matches;
    window.addEventListener("keydown", (e) => this.key(e, true));
    window.addEventListener("keyup", (e) => this.key(e, false));
    window.addEventListener("blur", () => this.release());
    document.addEventListener("visibilitychange", () => this.release());
    // Ctrl+W closes the tab, and a hand slips: ask first while a match is being played.
    window.addEventListener("beforeunload", (e) => {
      if (this.enabled && !this.touch) e.preventDefault();
    });
    document.addEventListener("mousemove", (e) => {
      if (document.pointerLockElement === surface) this.turn(e.movementX * MOUSE_TURN, e.movementY * MOUSE_TURN);
    });
    surface.addEventListener("mousedown", (e) => this.mouse(e));
    window.addEventListener("mouseup", (e) => {
      if (e.button === 0) this.held &= ~BTN.attack;
      if (e.button === 2) this.held &= ~BTN.trait;
    });
    window.addEventListener("contextmenu", (e) => e.preventDefault());
    surface.addEventListener("pointerdown", (e) => this.down(e));
    window.addEventListener("pointermove", (e) => this.moved(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e));
  }

  /** True once a finger has touched the screen; aim help and the buttons on screen depend on it. */
  get touch(): boolean {
    return this.fingered;
  }
  set touch(on: boolean) {
    this.fingered = on;
    document.documentElement.classList.toggle("touch", on);
  }

  /** Seconds since the player last turned the view. */
  get lookIdle(): number {
    return (performance.now() - this.turnedAt) / 1000;
  }
  /** A sharp swing of the view, in radians: the player wants to look at something else. */
  get flick(): number {
    return this.swung * Math.exp(-this.lookIdle / 0.1);
  }
  /** Forgets the swing so far: only what comes now counts. */
  settle(): void {
    this.swung = 0;
  }
  /** How far the view leans with the ground right now, in radians. It is part of `pitch`, so whatever is under the crosshair is what one aims at. */
  leaning = 0;
  lean(to: number, dt: number): void {
    const before = this.pitch;
    this.pitch = clamp(before + (to - this.leaning) * (1 - Math.exp(-dt * 3.2)), -PITCH_MAX, PITCH_MAX);
    // Only what the view has really done: at its limit it would come back further than it went.
    this.leaning += this.pitch - before;
  }
  /** Turns the view for the player. Does not count as looking. */
  nudge(dyaw: number, dpitch: number): void {
    this.yaw += dyaw;
    this.pitch = clamp(this.pitch + dpitch, -PITCH_MAX, PITCH_MAX);
  }

  /** Makes an on-screen button press an action. A finger dragging from the attack button also turns the view. */
  bind(el: HTMLElement, action: Action): void {
    el.addEventListener("pointerdown", (e) => {
      // With the mouse locked, clicks belong to the game, not to a button under the pointer.
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.touch = e.pointerType !== "mouse";
      this.held |= BTN[action];
      this.tapped |= BTN[action];
      el.classList.add("down");
      if (action === "attack") this.lookers.set(e.pointerId, finger(e));
      const end = (u: PointerEvent) => {
        if (u.pointerId !== e.pointerId) return;
        this.held &= ~BTN[action];
        el.classList.remove("down");
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
      };
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
  }

  /** Makes an on-screen button do something once, the moment the finger comes down. */
  tap(el: HTMLElement, what: () => void): void {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.touch = e.pointerType !== "mouse";
      el.classList.add("down");
      const end = () => {
        el.classList.remove("down");
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
      };
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      what();
    });
  }
  /** The action button. In the needle it means "let me out". */
  act(): void {
    if (!this.enabled) return;
    this.tapped |= BTN.leave;
    this.onAct();
  }

  /** To the right and ahead, as the keys or the left thumb say, at most of length 1. */
  get steer(): { mx: number; mz: number } {
    if (!this.enabled) return { mx: 0, mz: 0 };
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    const mx = k("KeyD") + k("ArrowRight") - k("KeyA") - k("ArrowLeft") + this.stickDx;
    const mz = k("KeyW") + k("ArrowUp") - k("KeyS") - k("ArrowDown") - this.stickDy;
    const l = Math.max(1, Math.hypot(mx, mz));
    return { mx: mx / l, mz: mz / l };
  }
  /** The state for one tick. A tap shorter than a tick still counts once. */
  sample(): Sample {
    let buttons = 0;
    if (this.enabled) {
      buttons = this.held | this.tapped;
      if (buttons & LEAVES) buttons |= BTN.leave;
    }
    const pressed = this.enabled ? this.tapped : 0;
    this.tapped = 0;
    return { ...this.steer, buttons, pressed };
  }
  get attacking(): boolean {
    return (this.held & BTN.attack) !== 0;
  }

  lock(): void {
    // Rejected when the browser wants a fresh click; the next click asks again.
    if (!this.touch) void Promise.resolve(this.surface.requestPointerLock()).catch(() => {});
  }
  release(): void {
    this.keys.clear();
    this.held = this.tapped = 0;
    this.lookers.clear();
    this.dropStick();
  }

  private turn(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    if (this.reading) return;
    this.swung = this.flick + Math.hypot(dx, dy) * this.look;
    this.yaw -= dx * this.look;
    this.pitch = clamp(this.pitch - dy * this.look, -PITCH_MAX, PITCH_MAX);
    this.turnedAt = performance.now();
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (e.target instanceof HTMLInputElement) return;
    // The map works while watching too.
    if (down && !e.repeat && (e.code === "KeyM" || e.code === "Tab") && !document.querySelector("dialog[open]")) {
      if (this.enabled || e.code === "KeyM") {
        e.preventDefault();
        this.onMap();
      }
      return;
    }
    if (!this.enabled) {
      this.keys.delete(e.code);
      return;
    }
    if (e.ctrlKey || e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    const action = KEYS[e.code];
    if (!down) {
      this.keys.delete(e.code);
      if (action) this.held &= ~BTN[action];
      return;
    }
    if (e.repeat) return;
    // Reason enough to catch the mouse. Someone who starts with the keyboard would not know why it does not turn the view.
    if (PLAYS.test(e.code) && !e.metaKey && !this.watching && !this.reading && document.pointerLockElement !== this.surface && !document.querySelector("dialog[open]")) this.lock();
    this.keys.add(e.code);
    if (action) {
      this.held |= BTN[action];
      this.tapped |= BTN[action];
    } else if (e.code === "KeyF") this.act();
    else if (e.code === "KeyZ") this.onPing();
    else if (e.code === "Escape") this.reading ? this.onMap() : this.onMenu();
  }

  private mouse(e: MouseEvent): void {
    // Browsers fake a mouse press after a touch; the finger has already been handled.
    if (this.touch) return;
    // Beside the open map: that puts it away.
    if (this.reading) {
      this.onMap();
      return;
    }
    const caught = document.pointerLockElement === this.surface;
    if (e.button === 0) this.onTap(caught ? innerWidth / 2 : e.clientX, caught ? innerHeight / 2 : e.clientY);
    if (!this.enabled || this.watching) return;
    if (!caught) {
      this.lock();
      return;
    }
    if (e.button === 0) {
      this.held |= BTN.attack;
      this.tapped |= BTN.attack;
    } else if (e.button === 2) {
      this.held |= BTN.trait;
      this.tapped |= BTN.trait;
    } else if (e.button === 1) this.onPing();
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === "mouse") {
      this.touch = false;
      return;
    }
    this.touch = true;
    if (this.reading) {
      this.onMap();
      return;
    }
    // The left thumb gets a stick wherever it lands in the lower left of the screen.
    if (this.enabled && this.stickId === null && e.clientX < innerWidth * 0.45 && e.clientY > innerHeight * 0.3) {
      this.stickId = e.pointerId;
      this.stickX = clamp(e.clientX, STICK_RADIUS + 8, innerWidth);
      this.stickY = clamp(e.clientY, STICK_RADIUS + 8, innerHeight - STICK_RADIUS - 8);
      this.stick.style.left = `${this.stickX}px`;
      this.stick.style.top = `${this.stickY}px`;
      this.stick.style.bottom = "auto";
      this.stick.classList.add("down");
      this.stickDown = finger(e);
      this.push(e.clientX, e.clientY);
    } else this.lookers.set(e.pointerId, finger(e));
  }
  private moved(e: PointerEvent): void {
    if (e.pointerId === this.stickId) {
      this.push(e.clientX, e.clientY);
      return;
    }
    const f = this.lookers.get(e.pointerId);
    if (!f) return;
    const dx = e.clientX - f.x;
    const dy = e.clientY - f.y;
    const speed = Math.hypot(dx, dy) / Math.max(8, e.timeStamp - f.t);
    const k = TOUCH_TURN.base * clamp(TOUCH_TURN.slow + speed * TOUCH_TURN.perSpeed, TOUCH_TURN.slow, TOUCH_TURN.top);
    this.turn(dx * k, dy * k * 0.8);
    f.x = e.clientX;
    f.y = e.clientY;
    f.t = e.timeStamp;
  }
  private up(e: PointerEvent): void {
    let f = this.lookers.get(e.pointerId) ?? null;
    this.lookers.delete(e.pointerId);
    if (e.pointerId === this.stickId) {
      f = this.stickDown;
      this.dropStick();
    }
    // A tap on the picture itself, not on a button; where the stick would appear counts too.
    if (!f || e.type !== "pointerup" || e.target !== this.surface) return;
    if (e.timeStamp - f.startT > TAP_MS || Math.hypot(e.clientX - f.startX, e.clientY - f.startY) > TAP_PX) return;
    this.onTap(e.clientX, e.clientY);
  }
  private push(x: number, y: number): void {
    let dx = (x - this.stickX) / STICK_RADIUS;
    let dy = (y - this.stickY) / STICK_RADIUS;
    const l = Math.hypot(dx, dy);
    if (l > 1) {
      dx /= l;
      dy /= l;
    }
    this.knob.style.transform = `translate(${dx * STICK_RADIUS * 0.7}px, ${dy * STICK_RADIUS * 0.7}px)`;
    const g = l < STICK_DEAD ? 0 : clamp((l - STICK_DEAD) / (STICK_FULL - STICK_DEAD), 0, 1) / Math.min(1, l);
    this.stickDx = dx * g;
    this.stickDy = dy * g;
  }
  private dropStick(): void {
    this.stickId = null;
    this.stickDx = this.stickDy = 0;
    this.stick.classList.remove("down");
    this.stick.removeAttribute("style");
    this.knob.style.transform = "";
  }
}

const finger = (e: PointerEvent): Finger => ({ x: e.clientX, y: e.clientY, t: e.timeStamp, startX: e.clientX, startY: e.clientY, startT: e.timeStamp });
