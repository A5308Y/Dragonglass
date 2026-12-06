import type { TFile } from "obsidian";
import { projectBriefText, type ProjectBrief } from "../domain/chat";
import { exportTree, type ExportNode } from "../domain/project-export";
import type { GtdIndex } from "../repository/gtd-index";
import type { GtdRepository } from "../repository/gtd-repository";
import type { ProjectBriefReader } from "./chat-service";

/**
 * Reads an attached Project note as the Project: built from the index for every reply, so the chat
 * sees the Project as the Project page shows it now, not the note's raw text.
 */
export function projectBriefReader(index: GtdIndex, repository: GtdRepository): ProjectBriefReader {
  return async (file: TFile) => {
    const snapshot = index.getSnapshot();
    const project = snapshot.projects.find((candidate) => candidate.file.path === file.path);
    if (!project) return null;
    const tree = exportTree(project.id, snapshot.projects, snapshot.actions, { includeDone: false });
    return projectBriefText(await brief(tree, repository));
  };
}

async function brief(node: ExportNode, repository: GtdRepository): Promise<ProjectBrief> {
  const [purpose, desiredOutcome, children] = await Promise.all([
    repository.readProjectPurpose(node.project),
    repository.readDesiredOutcome(node.project),
    Promise.all(node.children.map((child) => brief(child, repository))),
  ]);
  return { title: node.project.title, status: node.project.status, purpose, desiredOutcome, actions: node.actions, children };
}
