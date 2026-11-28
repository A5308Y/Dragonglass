import { TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { ChecklistService } from "../checklists/checklist-service";
import { checklistOverview } from "../domain/checklist";
import { moveProject, setProjectStatus } from "../ui/project-moves";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import {
  elmSnapshot,
  parseSomedayReviewCommand,
  type ElmSomedayReviewCommand,
  type ElmReviewChecklistDto,
  type ElmSomedayReviewEvent,
  type ElmSnapshotDto,
} from "./protocol";

/**
 * Hosts the Someday/Maybe Review, where each parked idea gets a decision. It is the Weekly
 * Review's last step, so it also lists the checklists to look over.
 */
export class ElmSomedayReviewHost extends ElmSurface<ElmSomedayReviewEvent> {
  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly checklists: ChecklistService) {
    super("Someday/Maybe Review");
    const app = Elm.SomedayReview.init({ node, flags: { snapshot: this.snapshot(), checklists: this.checklistOverview() } });
    this.connect({
      fromHost: app.ports.somedayFromHost,
      toHost: app.ports.somedayToHost,
      commands: {
        parse: parseSomedayReviewCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Someday/Maybe Review operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => this.refresh(), "Someday/Maybe Review"));
    this.listen(checklists.subscribe(() => this.send({ type: "checklists", checklists: this.checklistOverview() })));
  }

  refresh(): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    this.send({ type: "checklists", checklists: this.checklistOverview() });
  }

  private checklistOverview(): ElmReviewChecklistDto[] {
    const settings = this.services.getSettings().checklists;
    return checklistOverview(this.checklists.getStore(), this.checklists.checklists()).map((checklist) => ({
      ...checklist,
      role: checklist.path === settings.daily ? "daily" : checklist.path === settings.focusReset ? "focus-reset" : null,
    }));
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  private async execute(command: ElmSomedayReviewCommand): Promise<unknown> {
    switch (command.type) {
      case "set-project-status":
        return setProjectStatus(this.services, command.projectId, command.status);
      case "move-subproject":
        return moveProject(this.services, command.projectId, command.status, command.beforeId);
      case "review-someday-project":
        // Keeping an idea is a decision too; the date lets it wake itself up later.
        return this.services.repository.updateProject(command.projectId, { activateAt: command.activateAt, reviewed: localDate() });
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error(`File '${command.path}' no longer exists.`);
        return this.services.openFile(file);
      }
    }
    return assertNever(command);
  }
}
