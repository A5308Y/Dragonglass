import { Notice, Platform } from "obsidian";
import { askLocalPartner } from "../brainstorm/local-partner";
import { isVaultImage } from "../ui/image-input";
import { openWebLink } from "../ui/open-link";
import { isPathInDirectory } from "../utils/path";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { executeSupportCommand, isSupportCommand, projectDetail } from "./project-detail";
import { elmSnapshot, parseBrainstormCommand, type ElmBrainstormCommand, type ElmBrainstormEvent, type ElmSnapshotDto } from "./protocol";

const WORDS = [
  "alignment", "ambiguity", "attention", "boundary", "breakthrough", "calm", "challenge", "clarity", "coherence", "constraint",
  "contrast", "curiosity", "decision", "empathy", "friction", "generosity", "momentum", "possibility", "question", "simplicity",
  "absorb", "accelerate", "adapt", "align", "amplify", "anchor", "assemble", "balance", "blend", "branch",
  "bridge", "build", "calibrate", "capture", "carve", "cascade", "clarify", "combine", "compress", "connect",
  "algae", "aquifer", "archipelago", "aurora", "avalanche", "bark", "basalt", "blossom", "boulder", "canopy",
  "canyon", "cave", "cedar", "current", "delta", "forest", "glacier", "horizon", "island", "river",
  "anchor", "antenna", "anvil", "arcade", "arrow", "atrium", "axle", "balcony", "beacon", "bellows",
  "blade", "bridge", "compass", "hinge", "key", "lens", "mirror", "pulley", "sieve", "window",
  "airy", "amber", "aromatic", "azure", "bitter", "blurred", "bold", "braided", "brittle", "briny",
  "crisp", "dappled", "echoing", "glowing", "grainy", "luminous", "muted", "rough", "silken", "warm",
];

export class ElmBrainstormHost extends ElmSurface<ElmBrainstormEvent> {
  constructor(private readonly node: HTMLElement, private readonly services: GtdServices) {
    super("Brainstorm");
    const app = Elm.Brainstorm.init({
      node: this.node,
      flags: {
        snapshot: this.snapshot(),
        words: pickRandom(WORDS, 10),
        randomIndex: Math.floor(Math.random() * 1_000_000),
        // The partner is the local model on this Mac, which a phone can't reach.
        partner: Platform.isDesktopApp,
        inspirations: this.inspirations(),
      },
    });
    this.connect({
      fromHost: app.ports.brainstormFromHost,
      toHost: app.ports.brainstormToHost,
      commands: {
        parse: parseBrainstormCommand,
        execute: (command) => this.execute(command),
        failureMessage: "Could not save the brainstorm.",
        // The partner reports its own trouble in the view, without a notice every turn.
        notifyErrors: false,
      },
    });
    this.listen(services.repository.index.subscribe(() => this.refresh(), "Brainstorm"));
  }

  /** Starts a Brainstorm session on a Project, to plan it. */
  plan(projectId: string): void {
    this.send({ type: "plan-project", projectId });
  }

  /** Starts a session on an Action to brainstorm, opened from wherever Actions are listed. */
  brainstorm(actionId: string): void {
    this.send({ type: "brainstorm-action", actionId });
  }

  refresh(): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    // An image added to the folder turns up in the next pass, as any vault change does.
    this.send({ type: "inspirations", urls: this.inspirations() });
  }

  /** The inspiration folder's images, in a stable order, as addresses the view can show. */
  private inspirations(): string[] {
    const folder = this.services.getSettings().brainstorm.imagesDirectory;
    return this.services.app.vault.getFiles()
      .filter((file) => isVaultImage(file) && isPathInDirectory(file.path, folder))
      .sort((left, right) => left.path.localeCompare(right.path))
      .map((file) => this.services.app.vault.getResourcePath(file));
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  private async execute(command: ElmBrainstormCommand): Promise<unknown> {
    if (isSupportCommand(command)) return executeSupportCommand(this.services, command);

    switch (command.type) {
      case "load-project-detail": {
        const project = this.services.repository.index.getSnapshot().projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        const detail = await projectDetail(this.services, project);
        this.send({ type: "brainstorm-project-detail", detail });
        return;
      }
      case "save-brainstorm":
        await this.services.repository.saveBrainstorm(command.actionId, command.ideas, command.desiredOutcome, command.purpose);
        new Notice(command.desiredOutcome === undefined
          ? "Brainstorm captured to Inbox; Action completed."
          : "Brainstorm saved to Project support material; Action completed.");
        return;
      case "save-project-brainstorm": {
        const note = await this.services.repository.saveProjectBrainstorm(
          command.projectId, command.purpose, command.desiredOutcome, command.ideas,
        );
        // Organising is the Project page's: it lists the ideas still open, each one click from what it becomes.
        this.services.showProjectDetail(command.projectId);
        new Notice(note ? "Plan saved. Organise its ideas on the Project page." : "Purpose and Desired outcome saved.");
        return;
      }
      case "save-standalone-brainstorm":
        await this.services.repository.saveStandaloneBrainstorm(command.topic, command.ideas);
        new Notice("Standalone brainstorm captured to Inbox.");
        return;
      case "shuffle-brainstorm-words":
        return pickRandom(WORDS, 10);
      case "focus-brainstorm-ideas": {
        const textarea = this.node.querySelector<HTMLTextAreaElement>("textarea[data-brainstorm-ideas]");
        window.requestAnimationFrame(() => {
          textarea?.focus();
          textarea?.setSelectionRange(command.start, command.end);
        });
        return;
      }
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "open-link":
        openWebLink(command.url);
        return;
      case "suggest-brainstorm-ideas":
        return askLocalPartner(this.services.getSettings().agent, () => this.services.agent.localModelKey(), {
          topic: command.topic,
          desiredOutcome: command.desiredOutcome,
          ideas: command.ideas,
          offered: command.offered,
        });
    }
    return assertNever(command);
  }
}

function pickRandom<T>(items: readonly T[], count: number): T[] {
  const pool = [...items];
  const result: T[] = [];
  while (pool.length && result.length < count) result.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
  return result;
}
