import type { TaskRecord } from "@/lib/types";
import { collator } from "@/lib/locale";

// Flat task records → a shaped tree. Records arrive ordered by position with
// the ULID tiebreak; children nest under parent_id.
export interface TreeNode {
  task: TaskRecord;
  children: TreeNode[];
}

export function buildTree(records: TaskRecord[]): TreeNode[] {
  const byID = new Map<string, TreeNode>();
  for (const record of records) {
    byID.set(record.id, { task: record, children: [] });
  }

  const roots: TreeNode[] = [];
  for (const record of records) {
    const node = byID.get(record.id)!;
    if (record.parent_id) {
      byID.get(record.parent_id)?.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Siblings sort by position with the ULID tiebreak, regardless of input
  // order (server rows arrive position-ordered, but do not rely on it).
  const siblingOrder = (a: TreeNode, b: TreeNode) =>
    collator().compare(a.task.position, b.task.position) || collator().compare(a.task.id, b.task.id);
  roots.sort(siblingOrder);
  for (const node of byID.values()) {
    node.children.sort(siblingOrder);
  }

  return roots;
}
