import type { App, TFile } from "obsidian";
import {
  HOMEBREW_BIN,
  cleanTranscript,
  ffmpegArgs,
  isAudioExtension,
  modelFileProblem,
  whisperArgs,
  whisperProblem,
  type TranscriptionSettings,
} from "../domain/transcription";
import { inTemporaryFolder, nodeModules, run, type NodeModules } from "./local-program";

/** A long memo takes whisper.cpp a while; one that takes longer than this is stuck. */
const WHISPER_TIMEOUT_MS = 20 * 60_000;
const FFMPEG_TIMEOUT_MS = 2 * 60_000;

/**
 * Transcribes voice memos with whisper.cpp on this Mac (see `src/domain/transcription.ts`).
 * One at a time: whisper.cpp uses every core it gets, and a second memo would only wait.
 */
export class Transcriber {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly app: App, private readonly getSettings: () => TranscriptionSettings) {}

  /** Whether this device can transcribe: the desktop app, with a model chosen. */
  available(desktop: boolean): boolean {
    return desktop && Boolean(this.getSettings().modelPath);
  }

  transcribe(file: TFile): Promise<string> {
    const done = this.queue.then(() => this.transcribeNow(file));
    this.queue = done.catch(() => undefined);
    return done;
  }

  private async transcribeNow(file: TFile): Promise<string> {
    const node = nodeModules();
    if (!node) throw new Error("Transcribing needs the desktop app.");
    if (!isAudioExtension(file.extension)) throw new Error("This Inbox Item isn't a recording.");
    const settings = this.getSettings();
    const model = expandHome(node, settings.modelPath);
    if (!model) throw new Error("Choose a whisper.cpp model in Dragonglass's settings first (Transcribing voice memos).");
    await checkModel(node, model);
    const whisper = await program(node, settings.whisperPath, "whisper-cli", "brew install whisper-cpp");
    const ffmpeg = await program(node, settings.ffmpegPath, "ffmpeg", "brew install ffmpeg");

    return inTemporaryFolder(node, "dragonglass-transcribe-", async (folder) => {
      // Named apart: a WAV recording would otherwise be both ffmpeg's input and its output.
      const input = node.path.join(folder, `recording.${file.extension}`);
      const wav = node.path.join(folder, "for-whisper.wav");
      await node.fs.writeFile(input, new Uint8Array(await this.app.vault.readBinary(file)));
      await run(node, ffmpeg, ffmpegArgs(input, wav), FFMPEG_TIMEOUT_MS, "ffmpeg couldn't read the recording");
      const transcript = cleanTranscript(await run(node, whisper, whisperArgs(model, wav, settings.language), WHISPER_TIMEOUT_MS, "whisper.cpp failed", whisperProblem));
      if (!transcript) throw new Error("whisper.cpp heard no speech in this recording.");
      return transcript;
    });
  }
}

/** Reads the model file's size and first bytes, to say plainly what is wrong before whisper.cpp tries. */
async function checkModel(node: NodeModules, model: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof node.fs.open>>;
  try {
    handle = await node.fs.open(model, "r");
  } catch {
    throw new Error(`The whisper.cpp model isn't at ${model}.`);
  }
  try {
    const { size } = await handle.stat();
    const head = new Uint8Array(32);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const problem = modelFileProblem(size, head.slice(0, bytesRead));
    if (problem) throw new Error(`${problem} (${model})`);
  } finally {
    await handle.close();
  }
}

function expandHome(node: NodeModules, path: string): string {
  const trimmed = path.trim();
  return trimmed.startsWith("~/") ? node.path.join(node.os.homedir(), trimmed.slice(2)) : trimmed;
}

/** The program as set, or else where Homebrew puts it; Obsidian doesn't get the shell's PATH. */
async function program(node: NodeModules, configured: string, name: string, install: string): Promise<string> {
  const candidates = configured.trim() ? [expandHome(node, configured)] : HOMEBREW_BIN.map((folder) => node.path.join(folder, name));
  for (const candidate of candidates) {
    try {
      await node.fs.access(candidate);
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  throw new Error(configured.trim() ? `${name} isn't at ${configured.trim()}.` : `${name} wasn't found. Install it with “${install}”.`);
}
