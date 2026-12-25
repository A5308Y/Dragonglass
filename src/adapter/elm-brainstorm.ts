import { Notice, Platform, type TFile } from "obsidian";
import { askLocalPartner } from "../brainstorm/local-partner";
import { noteExcerpt, pickRandom, pickWords } from "../domain/brainstorm-stimuli";
import { isVaultImage, resolveVaultImage } from "../ui/image-input";
import { openWebLink } from "../ui/open-link";
import { isPathInDirectory } from "../utils/path";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { executeSupportCommand, isSupportCommand, projectDetail } from "./project-detail";
import { elmSnapshot, parseBrainstormCommand, type ElmBrainstormCommand, type ElmBrainstormEvent, type ElmSnapshotDto } from "./protocol";
import { noticeUnlessSeen } from "../ui/notices";

/** Notes younger than this aren't offered as an excerpt from the vault: the point is to meet something forgotten. */
const EXCERPT_MIN_AGE_DAYS = 30;

/** How many notes are read at most to find one with enough prose for an excerpt. */
const EXCERPT_TRIES = 8;

/** How long a new Project may take to appear in the index before its page is opened anyway. */
const INDEX_WAIT_MS = 3_000;

export class ElmBrainstormHost extends ElmSurface<ElmBrainstormEvent> {
  constructor(private readonly node: HTMLElement, private readonly services: GtdServices) {
    super("Brainstorm");
    const app = Elm.Brainstorm.init({
      node: this.node,
      flags: {
        snapshot: this.snapshot(),
        words: pickWords(),
        randomIndex: Math.floor(Math.random() * 1_000_000),
        // The partner is the local model on this Mac, which a phone can't reach.
        partner: Platform.isDesktopApp,
        inspirations: this.inspirations(),
        // How the shortcuts are written: ⌘↵ or Ctrl+Enter.
        mac: Platform.isMacOS,
        touch: Platform.isMobile,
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
        noticeUnlessSeen(note ? "Plan saved. Organise its ideas on the Project page." : "Purpose and Desired outcome saved.");
        return;
      }
      case "save-standalone-brainstorm":
        await this.services.repository.saveStandaloneBrainstorm(command.topic, command.ideas);
        new Notice("Standalone brainstorm captured to Inbox.");
        return;
      case "save-plan": {
        const projectId = await this.services.repository.savePlan(command.plan);
        await this.indexed(projectId);
        this.services.showProjectDetail(projectId);
        noticeUnlessSeen(command.plan.projectId ? "Added to the Project." : "Project created from your ideas.");
        return;
      }
      case "shuffle-brainstorm-words":
        return pickWords();
      case "brainstorm-material":
        return this.material(command.projectId);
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

  /** Waits until the index shows a Project written a moment ago, so its page has something to open; not for long. */
  private indexed(projectId: string): Promise<void> {
    const { index } = this.services.repository;
    const shown = () => index.getSnapshot().projectsById.has(projectId);
    if (shown()) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        window.clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const timer = window.setTimeout(finish, INDEX_WAIT_MS);
      const unsubscribe = index.subscribe(() => { if (shown()) finish(); }, "Brainstorm plan");
    });
  }

  /**
   * Material from the vault for a session: the Project's cover and the images in its support folder (shown
   * before the inspiration folder's), and an excerpt from one of its notes, or, without a Project or with
   * no prose there, from an older note elsewhere in the vault. Read only; nothing leaves the vault.
   */
  private async material(projectId: string): Promise<{ images: string[]; excerpt: { title: string; text: string; fromProject: boolean } | null }> {
    const { app } = this.services;
    const project = projectId ? this.services.repository.index.getSnapshot().projectsById.get(projectId) : undefined;
    const supportPath = project?.supportPath;
    const supportFiles = supportPath ? app.vault.getFiles().filter((file) => isPathInDirectory(file.path, supportPath)) : [];
    const cover = project?.image ? resolveVaultImage(app, project.image, project.file.path) : null;
    const images = [...(cover ? [cover] : []), ...supportFiles.filter((file) => isVaultImage(file) && file.path !== cover?.path)]
      .map((file) => app.vault.getResourcePath(file));

    const fromProject = await this.excerptFrom(supportFiles.filter((file) => file.extension === "md"));
    if (fromProject) return { images, excerpt: { ...fromProject, fromProject: true } };
    const fromVault = await this.excerptFrom(this.olderNotes());
    return { images, excerpt: fromVault ? { ...fromVault, fromProject: false } : null };
  }

  /** Notes outside Dragonglass's own folders, untouched for a while. */
  private olderNotes(): TFile[] {
    const settings = this.services.getSettings();
    const own = [settings.inboxDirectory, settings.projectsDirectory, settings.actionsDirectory, settings.checklists.directory, settings.chat.directory]
      .filter((folder) => folder.trim() !== "");
    const before = Date.now() - EXCERPT_MIN_AGE_DAYS * 86_400_000;
    return this.services.app.vault.getMarkdownFiles()
      .filter((file) => file.stat.mtime < before && !own.some((folder) => isPathInDirectory(file.path, folder)));
  }

  private async excerptFrom(notes: readonly TFile[]): Promise<{ title: string; text: string } | null> {
    for (const file of pickRandom(notes, EXCERPT_TRIES)) {
      const text = noteExcerpt(await this.services.app.vault.cachedRead(file));
      if (text) return { title: file.basename, text };
    }
    return null;
  }
}
