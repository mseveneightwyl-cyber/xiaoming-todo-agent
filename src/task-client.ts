export interface TaskSummary {
  id: string;
  title: string;
  done: boolean;
}

function isTaskSummary(value: unknown): value is TaskSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "done" in value &&
    typeof value.done === "boolean"
  );
}

export async function requestTasks(signal: AbortSignal): Promise<TaskSummary[]> {
  const response = await fetch("/api/tasks", { cache: "no-store", signal });
  if (!response.ok) throw new Error("读取任务清单失败");
  const body: unknown = await response.json();
  if (!Array.isArray(body) || !body.every(isTaskSummary)) throw new Error("任务清单格式有误");
  return body;
}
