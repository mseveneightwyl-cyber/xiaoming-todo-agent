import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const storedTask = z.looseObject({ id: z.string(), title: z.string(), done: z.boolean() });
const taskList = z.array(storedTask);
type Task = z.infer<typeof storedTask>;
type TaskChanges = Partial<Pick<Task, "title" | "done">>;

export interface TaskStore {
  list(): Task[];
  create(title: string): Task;
  createOrReuse(title: string): { task: Task; created: boolean };
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
  removeMany(ids: readonly string[]): Task[];
}

export class PendingTaskConflictError extends Error {
  constructor() {
    super("已存在同名的待办事项。");
    this.name = "PendingTaskConflictError";
  }
}

export function pendingTitleKey(title: string): string {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function findPending(tasks: Task[], title: string, except?: Task): Task | undefined {
  const key = pendingTitleKey(title);
  return tasks.find((task) => task !== except && !task.done && pendingTitleKey(task.title) === key);
}

export function createJsonTaskStore(filename: string): TaskStore {
  function list(): Task[] {
    if (!existsSync(filename)) return [];
    const stored = taskList.parse(JSON.parse(readFileSync(filename, "utf8")));
    const seen = new Set<string>();
    const tasks = stored.filter((task) => {
      if (task.done) return true;
      const key = pendingTitleKey(task.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (tasks.length !== stored.length) save(tasks);
    return tasks;
  }

  // 同一服务进程内同步完成读写；替换文件前，原清单始终完整可读。
  function save(tasks: Task[]) {
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + ".tmp";
    writeFileSync(temporary, JSON.stringify(tasks, null, 2) + "\n");
    renameSync(temporary, filename);
  }

  function createOrReuse(title: string) {
    const tasks = list();
    const existing = findPending(tasks, title);
    if (existing) return { task: existing, created: false };

    const task = { id: randomUUID(), title, done: false };
    save([...tasks, task]);
    return { task, created: true };
  }

  function removeMany(ids: readonly string[]): Task[] {
    const tasks = list();
    const selected = new Set(ids);
    const removed = tasks.filter((task) => selected.has(task.id));
    if (removed.length) save(tasks.filter((task) => !selected.has(task.id)));
    return removed;
  }

  return {
    list,

    create(title) {
      return createOrReuse(title).task;
    },

    createOrReuse,

    update(id, changes) {
      const tasks = list();
      const task = tasks.find((item) => item.id === id);
      if (!task) return undefined;

      const title = changes.title ?? task.title;
      const done = changes.done ?? task.done;
      if (!done && findPending(tasks, title, task)) throw new PendingTaskConflictError();

      Object.assign(task, { title, done });
      save(tasks);
      return task;
    },

    remove(id) {
      return removeMany([id]).length > 0;
    },
    removeMany,
  };
}
