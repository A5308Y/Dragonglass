/** An issue as Linear's API answers it: in progress and assigned to the user "me", unless told otherwise. */
export function linearNode(id: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, identifier: `ENG-${id}`, title: `Issue ${id}`, url: `https://linear.app/acme/issue/ENG-${id}/x`, description: "", priority: 0, priorityLabel: "No priority",
    dueDate: null, updatedAt: "2026-12-01T00:00:00Z", state: { name: "In Progress", type: "started" }, assignee: { id: "me", displayName: "Me" }, creator: { id: "max" }, ...fields,
  };
}
