type Child = Node | string | null;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string>> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v !== undefined) e.setAttribute(k, v);
  for (const c of children) if (c !== null) e.append(c);
  return e;
}
export function button(label: string, onClick: () => void, props: Partial<Record<string, string>> = {}): HTMLButtonElement {
  const b = el("button", { type: "button", ...props }, label);
  b.addEventListener("click", onClick);
  return b;
}
export function byId<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Missing #${id}`);
  return e as T;
}
/** Writes text only when it changed, so the HUD can run every frame. */
export function setText(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}
export function show(e: HTMLElement, on: boolean): void {
  if (e.hidden === on) e.hidden = !on;
}

/** A row of choices where one is picked. */
export function choice<T extends string>(label: string, options: readonly { value: T; text: string }[], value: T, onPick: (v: T) => void): { root: HTMLElement; set(v: T): void } {
  const group = el("div", { class: "choice", role: "radiogroup", "aria-label": label });
  const buttons = options.map((o) => {
    const b = button(o.text, () => {
      set(o.value);
      onPick(o.value);
    }, { role: "radio" });
    group.append(b);
    return b;
  });
  function set(v: T): void {
    options.forEach((o, i) => buttons[i].setAttribute("aria-checked", String(o.value === v)));
  }
  set(value);
  return { root: el("div", { class: "field" }, el("span", { class: "label" }, label), group), set };
}

/** Distances are given in real micrometres: a bacterium is about 2 µm long, and 1.7 units here. */
export const microns = (units: number): string => `${Math.max(1, Math.round(units * 1.2))} µm`;
export const clock = (seconds: number): string => {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const ordinal = (n: number): string => {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${tail}`;
};
