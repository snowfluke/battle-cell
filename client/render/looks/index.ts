import type { OrganId } from "../../../shared/world.ts";
import { brain } from "./brain.ts";
import { liver } from "./liver.ts";
import type { OrganLook } from "./look.ts";
import { lungs } from "./lungs.ts";
import { skin } from "./skin.ts";
import { spleen } from "./spleen.ts";

/** One muted family of colours per organ, so a glance says where you are. The saturated colours belong to germs, items and immune cells. */
export const LOOKS: Record<OrganId, OrganLook> = { skin, brain, liver, spleen, lungs };
