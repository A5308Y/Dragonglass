import type { Theme } from "../theme";
import css from "./theme.css" with { type: "text" };
import calm from "./calm.webp" with { type: "bytes" };
import unrest from "./unrest.webp" with { type: "bytes" };
import saira from "./fonts/saira-condensed-600.woff2" with { type: "bytes" };
import titillium from "./fonts/titillium-web-400.woff2" with { type: "bytes" };
import titilliumBold from "./fonts/titillium-web-600.woff2" with { type: "bytes" };
import alert from "./sounds/alert.mp3" with { type: "bytes" };
import back from "./sounds/back.mp3" with { type: "bytes" };
import clear from "./sounds/clear.mp3" with { type: "bytes" };
import done from "./sounds/done.mp3" with { type: "bytes" };
import focus from "./sounds/focus.mp3" with { type: "bytes" };
import hover1 from "./sounds/hover-1.mp3" with { type: "bytes" };
import hover2 from "./sounds/hover-2.mp3" with { type: "bytes" };
import hover3 from "./sounds/hover-3.mp3" with { type: "bytes" };
import hover4 from "./sounds/hover-4.mp3" with { type: "bytes" };
import open from "./sounds/open.mp3" with { type: "bytes" };
import select1 from "./sounds/select-1.mp3" with { type: "bytes" };
import select2 from "./sounds/select-2.mp3" with { type: "bytes" };
import select3 from "./sounds/select-3.mp3" with { type: "bytes" };
import stamp1 from "./sounds/stamp-1.mp3" with { type: "bytes" };
import stamp2 from "./sounds/stamp-2.mp3" with { type: "bytes" };
import stamp3 from "./sounds/stamp-3.mp3" with { type: "bytes" };

/** Dark glass, thin light and heavy machinery, after the menus of XCOM 2. */
export const COMMAND: Theme = {
  id: "command",
  name: "Command",
  css,
  files: {
    "calm.webp": { bytes: calm, type: "image/webp" },
    "unrest.webp": { bytes: unrest, type: "image/webp" },
    "saira-condensed-600.woff2": { bytes: saira, type: "font/woff2" },
    "titillium-web-400.woff2": { bytes: titillium, type: "font/woff2" },
    "titillium-web-600.woff2": { bytes: titilliumBold, type: "font/woff2" },
  },
  sounds: {
    hover: [hover1, hover2, hover3, hover4],
    select: [select1, select2, select3],
    back: [back],
    open: [open],
    alert: [alert],
    stamp: [stamp1, stamp2, stamp3],
    focus: [focus],
    done: [done],
    clear: [clear],
  },
};
