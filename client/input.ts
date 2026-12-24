import { BTN } from "../shared/body.ts";
import { clamp } from "../shared/math.ts";

export type Action = keyof typeof BTN;
export interface Sample {
  mx: number;
  mz: number;
  buttons: number;
}
const KEYS: Record<string, Action> = {
  Space: "jump", ShiftLeft: "dash", ShiftRight: "dash", KeyE: "use", KeyF: "heal", KeyQ: "throw", KeyR: "trait",
};
const STICK_RADIUS = 58;

/** Turns keyboard, mouse and fingers into the same few numbers. */
export class Controls {
  yaw = 0;
  pitch = -0.12;
  /** True once a finger has touched the screen; aiming help and button size depend on it. */
  touch = matchMedia("(pointer: coarse)").matches;
  look = 1;
  enabled = false;
  onSlot: (slot: 0 | 1 | 2) => void = () => {};
  onSwap: () => void = () => {};
  onThrowable: () => void = () => {};
  onPing: () => void = () => {};
  onMap: () => void = () => {};
  onMenu: () => void = () => {};
  /** A tap or click while watching. */
  onTap: () => void = () => {};

  private readonly keys = new Set<string>();
  private held = 0;
  private tapped = 0;
  private stickId: number | null = null;
  private stickX = 0;
  private stickY = 0;
  private stickDx = 0;
  private stickDy = 0;
  private readonly lookers = new Map<number, { x: number; y: number }>();

  constructor(
    private readonly surface: HTMLElement,
    private readonly stick: HTMLElement,
    private readonly knob: HTMLElement,
  ) {
    window.addEventListener("keydown", (e) => this.key(e, true));
    window.addEventListener("keyup", (e) => this.key(e, false));
    window.addEventListener("blur", () => this.release());
    document.addEventListener("visibilitychange", () => this.release());
    document.addEventListener("mousemove", (e) => {
      if (document.pointerLockElement === surface) this.turn(e.movementX * 0.0023, e.movementY * 0.0023);
    });
    surface.addEventListener("mousedown", (e) => this.mouse(e));
    window.addEventListener("mouseup", (e) => {
      if (e.button === 0) this.held &= ~BTN.attack;
      if (e.button === 2) this.held &= ~BTN.throw;
    });
    window.addEventListener("contextmenu", (e) => e.preventDefault());
    surface.addEventListener("wheel", () => this.enabled && this.onSwap(), { passive: true });
    surface.addEventListener("pointerdown", (e) => this.down(e));
    window.addEventListener("pointermove", (e) => this.moved(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e));
  }

  /** Makes an on-screen button press an action. Dragging on it also turns the camera. */
  bind(el: HTMLElement, action: Action): void {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.touch = e.pointerType !== "mouse";
      this.held |= BTN[action];
      this.tapped |= BTN[action];
      el.classList.add("down");
      this.lookers.set(e.pointerId, { x: e.clientX, y: e.clientY });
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

  /** The state for one tick. A tap shorter than a tick still counts once. */
  sample(): Sample {
    let mx = 0;
    let mz = 0;
    if (this.enabled) {
      const k = (c: string) => (this.keys.has(c) ? 1 : 0);
      mx = k("KeyD") + k("ArrowRight") - k("KeyA") - k("ArrowLeft") + this.stickDx;
      mz = k("KeyW") + k("ArrowUp") - k("KeyS") - k("ArrowDown") - this.stickDy;
      const l = Math.hypot(mx, mz);
      if (l > 1) {
        mx /= l;
        mz /= l;
      }
    }
    const buttons = this.enabled ? this.held | this.tapped : 0;
    this.tapped = 0;
    return { mx, mz, buttons };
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
    this.yaw -= dx * this.look;
    this.pitch = clamp(this.pitch - dy * this.look, -1.25, 1.2);
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (e.target instanceof HTMLInputElement) return;
    if (!this.enabled) {
      this.keys.delete(e.code);
      return;
    }
    if (e.code === "Tab" || e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    const action = KEYS[e.code];
    if (down) {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (action) {
        this.held |= BTN[action];
        this.tapped |= BTN[action];
      } else if (e.code === "Digit1") this.onSlot(0);
      else if (e.code === "Digit2") this.onSlot(1);
      else if (e.code === "Digit3") this.onSlot(2);
      else if (e.code === "KeyX") this.onSwap();
      else if (e.code === "KeyT") this.onThrowable();
      else if (e.code === "KeyZ") this.onPing();
      else if (e.code === "KeyM" || e.code === "Tab") this.onMap();
      else if (e.code === "Escape") this.onMenu();
    } else {
      this.keys.delete(e.code);
      if (action) this.held &= ~BTN[action];
    }
  }

  private mouse(e: MouseEvent): void {
    if (this.touch) return;
    if (!this.enabled) {
      this.onTap();
      return;
    }
    if (document.pointerLockElement !== this.surface) {
      this.lock();
      return;
    }
    if (e.button === 0) {
      this.held |= BTN.attack;
      this.tapped |= BTN.attack;
    } else if (e.button === 2) {
      this.held |= BTN.throw;
      this.tapped |= BTN.throw;
    } else if (e.button === 1) this.onPing();
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === "mouse") return;
    this.touch = true;
    if (!this.enabled) {
      this.onTap();
      this.lookers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (this.stickId === null && e.clientX < innerWidth * 0.42) {
      this.stickId = e.pointerId;
      this.stickX = clamp(e.clientX, STICK_RADIUS + 8, innerWidth);
      this.stickY = clamp(e.clientY, STICK_RADIUS + 8, innerHeight - STICK_RADIUS - 8);
      this.stick.style.left = `${this.stickX}px`;
      this.stick.style.top = `${this.stickY}px`;
      this.stick.style.bottom = "auto";
      this.stick.classList.add("down");
      this.push(e.clientX, e.clientY);
    } else this.lookers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  private moved(e: PointerEvent): void {
    if (e.pointerId === this.stickId) {
      this.push(e.clientX, e.clientY);
      return;
    }
    const at = this.lookers.get(e.pointerId);
    if (!at) return;
    const k = 0.0062 * (900 / Math.max(500, Math.min(1200, innerWidth))) ** 0.5;
    this.turn((e.clientX - at.x) * k, (e.clientY - at.y) * k * 0.8);
    at.x = e.clientX;
    at.y = e.clientY;
  }
  private up(e: PointerEvent): void {
    this.lookers.delete(e.pointerId);
    if (e.pointerId === this.stickId) this.dropStick();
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
    // A dead zone in the middle, then full speed well before the rim.
    const g = l < 0.16 ? 0 : clamp((l - 0.16) / 0.5, 0, 1) / Math.max(0.001, Math.min(1, l));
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
