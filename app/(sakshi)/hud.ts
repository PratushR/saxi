import { Rajdhani } from "next/font/google";

/** HUD type for the Animus screens (Timeline, Witness), loaded only by the pages that import it. */
export const hud = Rajdhani({ weight: ["500", "600", "700"], subsets: ["latin"], variable: "--font-hud" });
