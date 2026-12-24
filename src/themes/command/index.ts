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
import approachBed from "./music/approach-bed.mp3" with { type: "bytes" };
import approachDrums from "./music/approach-drums.mp3" with { type: "bytes" };
import approachPulse from "./music/approach-pulse.mp3" with { type: "bytes" };
import commandBed from "./music/command-bed.mp3" with { type: "bytes" };
import commandDrums from "./music/command-drums.mp3" with { type: "bytes" };
import commandPulse from "./music/command-pulse.mp3" with { type: "bytes" };
import signalBed from "./music/signal-bed.mp3" with { type: "bytes" };
import signalDrums from "./music/signal-drums.mp3" with { type: "bytes" };
import signalPulse from "./music/signal-pulse.mp3" with { type: "bytes" };
import watchBed from "./music/watch-bed.mp3" with { type: "bytes" };
import watchDrums from "./music/watch-drums.mp3" with { type: "bytes" };
import watchPulse from "./music/watch-pulse.mp3" with { type: "bytes" };
import launch from "./sounds/launch.mp3" with { type: "bytes" };
import segment1 from "./sounds/segment-01.mp3" with { type: "bytes" };
import segment2 from "./sounds/segment-02.mp3" with { type: "bytes" };
import segment3 from "./sounds/segment-03.mp3" with { type: "bytes" };
import segment4 from "./sounds/segment-04.mp3" with { type: "bytes" };
import segment5 from "./sounds/segment-05.mp3" with { type: "bytes" };
import segment6 from "./sounds/segment-06.mp3" with { type: "bytes" };
import segment7 from "./sounds/segment-07.mp3" with { type: "bytes" };
import segment8 from "./sounds/segment-08.mp3" with { type: "bytes" };
import segment9 from "./sounds/segment-09.mp3" with { type: "bytes" };
import segment10 from "./sounds/segment-10.mp3" with { type: "bytes" };
import segment11 from "./sounds/segment-11.mp3" with { type: "bytes" };
import segment12 from "./sounds/segment-12.mp3" with { type: "bytes" };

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
    view: [back],
    open: [open],
    alert: [alert],
    stamp: [stamp1, stamp2, stamp3],
    focus: [focus],
    done: [done],
    clear: [clear],
    launch: [launch],
    segment: [
      segment1, segment2, segment3, segment4, segment5, segment6, segment7, segment8, segment9, segment10, segment11, segment12,
    ],
  },
  music: {
    mix: {
      today: { bed: 0.95, pulse: 0.22, drums: 0.12 },
      work: { bed: 0.85, pulse: 0.45, drums: 0.3 },
      sitting: { bed: 0.7, pulse: 0.75, drums: 0.65 },
    },
    tracks: [
      { name: "Command", loop: 720 / 19, layers: { bed: commandBed, pulse: commandPulse, drums: commandDrums } },
      { name: "Watch", loop: 36, layers: { bed: watchBed, pulse: watchPulse, drums: watchDrums } },
      { name: "Approach", loop: 1440 / 43, layers: { bed: approachBed, pulse: approachPulse, drums: approachDrums } },
      { name: "Signal", loop: 40, layers: { bed: signalBed, pulse: signalPulse, drums: signalDrums } },
    ],
  },
  gate: 1900,
  report: true,
};
