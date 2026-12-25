import type { PlaceId } from "../../../shared/land.ts";

/** The light in one place: the sky overhead, the haze at the horizon, how thick it is, and what colour it gives to ground, things and blood. */
export interface Air {
  a: string;
  b: string;
  density: number;
  /** Their red, green and blue are multiplied by this. Cells are left as they are: their sea green means "go in here" everywhere. */
  tint: readonly [number, number, number];
}
/**
 * Every place has its own light, so a glance says where one is. The haze is deeper in tone than the ground that the lamp falls on, so that far things
 * sink back in layers and what is near stands clear. None of it comes near the colours of germs, fire or white cells. The haze alone was not enough:
 * on foot the ground fills most of the picture, and it was the same red everywhere. So neighbours differ in their tint: the liver is dark brown, the
 * stomach ochre, the thigh red with muscle and the knee cool with gristle.
 */
export const AIR: { open: Air; cell: Air; /** Density of the haze from high up. */ high: number; places: Partial<Record<PlaceId, Air>> } = {
  open: { a: "#37203c", b: "#8c5a66", density: 0.0027, tint: [1, 1, 1] },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, tint: [1, 1, 1] },
  high: 0.00026,
  places: {
    scalp: { a: "#43261f", b: "#9c7052", density: 0.0032, tint: [1.05, 1, 0.92] },
    brain: { a: "#211d42", b: "#66598a", density: 0.0032, tint: [0.86, 0.9, 1.16] },
    mouth: { a: "#3a101e", b: "#8c4448", density: 0.0034, tint: [1.06, 0.86, 0.9] },
    lungs: { a: "#433054", b: "#a07c8e", density: 0.0026, tint: [1.04, 1, 1.06] },
    heart: { a: "#2c0a1c", b: "#78303a", density: 0.0031, tint: [1.08, 0.84, 0.86] },
    liver: { a: "#26110a", b: "#6e3f24", density: 0.0032, tint: [0.84, 0.72, 0.56] },
    stomach: { a: "#37301c", b: "#8c7a46", density: 0.0036, tint: [1.04, 1.14, 0.66] },
    spleen: { a: "#210f30", b: "#62406e", density: 0.0036, tint: [0.88, 0.8, 1.12] },
    kidneys: { a: "#331314", b: "#844a3c", density: 0.0032, tint: [1.1, 0.82, 0.8] },
    gut: { a: "#422236", b: "#98646a", density: 0.0031, tint: [1.08, 0.96, 1] },
    bladder: { a: "#3e2832", b: "#9c7458", density: 0.003, tint: [1.06, 1.06, 0.8] },
    biceps: { a: "#330f14", b: "#7e3a38", density: 0.0027, tint: [1.04, 0.9, 0.9] },
    hand: { a: "#43261c", b: "#966a50", density: 0.0029, tint: [1, 1, 0.96] },
    thigh: { a: "#340f12", b: "#823e3a", density: 0.0027, tint: [1.14, 0.82, 0.76] },
    knee: { a: "#252d3e", b: "#77808a", density: 0.0029, tint: [0.82, 0.98, 1.16] },
    foot: { a: "#43261c", b: "#966a50", density: 0.0029, tint: [1, 1, 0.96] },
  },
};
