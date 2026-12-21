import { describe, expect, it } from "vitest";
import { isBrainstormTopic } from "../src/domain/brainstorm-topics";
import type { Project } from "../src/domain/types";
import { action, project } from "./fake-elm";

const projects = (...list: Project[]) => new Map(list.map((item) => [item.id, item]));

describe("isBrainstormTopic", () => {
  it("takes open Actions with brainstorm in the title, in any case", () => {
    const tree = projects(project("P1"));
    expect(isBrainstormTopic(action("A1", { title: "BrainStorm the garden" }), tree)).toBe(true);
    expect(isBrainstormTopic(action("A2", { title: "Plant the garden" }), tree)).toBe(false);
    expect(isBrainstormTopic(action("A3", { title: "Brainstorm names", status: "done" }), tree)).toBe(false);
    expect(isBrainstormTopic(action("A4", { title: "Brainstorm names", status: "waiting" }), tree)).toBe(true);
  });

  it("leaves out Someday/Maybe Projects and everything below them", () => {
    const tree = projects(project("P1", { status: "someday" }), project("P2", { status: "backlog", parentProjectId: "P1" }));
    expect(isBrainstormTopic(action("A1", { title: "Brainstorm a trip", projectId: "P1" }), tree)).toBe(false);
    expect(isBrainstormTopic(action("A2", { title: "Brainstorm a trip", projectId: "P2" }), tree)).toBe(false);
  });

  it("takes Actions without a Project", () => {
    const { projectId: _, ...loose } = action("A1", { title: "Brainstorm" });
    expect(isBrainstormTopic(loose, projects())).toBe(true);
  });
});
