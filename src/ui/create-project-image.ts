import { projectImagePrompt } from "../domain/project-image";
import type { GtdServices } from "./services";
import { showUndoNotice } from "./undo";

/**
 * Has Codex draw a Project's main image from its title and Desired outcome, saves it in the vault and
 * sets it. Undo puts the image before it back; the new file stays, like every earlier one.
 */
export async function createProjectImage(services: GtdServices, projectId: string): Promise<void> {
  const { repository, agent } = services;
  const project = repository.index.getSnapshot().projectsById.get(projectId);
  if (!project) throw new Error("This Project no longer exists.");
  const data = await agent.createImage(projectId, projectImagePrompt(project.title, await repository.readDesiredOutcome(project)));
  // It took a while: what the Project's image is now, not when it was asked for.
  const previous = repository.index.getSnapshot().projectsById.get(projectId)?.image ?? "";
  await repository.setProjectImage(projectId, data);
  showUndoNotice(`New image for “${project.title}”.`, () => repository.updateProject(projectId, { image: previous }));
}
