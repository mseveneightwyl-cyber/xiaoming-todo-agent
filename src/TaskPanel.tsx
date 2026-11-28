import type { TaskSummary } from "./task-client.ts";

interface TaskPanelProps {
  tasks: readonly TaskSummary[] | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onRetry: () => void;
}

interface TaskGroupProps {
  title: string;
  tasks: readonly TaskSummary[];
  completed?: boolean;
}

function TaskGroup({ title, tasks, completed }: TaskGroupProps) {
  return (
    <section className={completed ? "task-group task-group--completed" : "task-group"}>
      <h3>
        {title} <span>{tasks.length} 条</span>
      </h3>
      {tasks.length ? (
        <ul>
          {tasks.map((task) => (
            <li key={task.id}>
              <span className="task-marker" aria-hidden="true" />
              <span>{task.title}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="task-group-empty">{completed ? "暂无已完成事项" : "暂无待办事项"}</p>
      )}
    </section>
  );
}

export function TaskPanel({ tasks, loading, error, onClose, onRetry }: TaskPanelProps) {
  return (
    <aside className="task-panel" id="task-panel" aria-labelledby="task-panel-title">
      <div className="task-panel-heading">
        <h2 id="task-panel-title">任务清单</h2>
        <button
          type="button"
          className="task-panel-close"
          onClick={onClose}
          aria-label="关闭任务清单"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="task-panel-content">
        {loading && (
          <p className="task-panel-notice" role="status">
            {tasks ? "正在更新清单…" : "正在加载任务…"}
          </p>
        )}
        {error && (
          <div className="task-panel-error">
            <p role="alert">{error}</p>
            <button type="button" onClick={onRetry} disabled={loading}>
              重试
            </button>
          </div>
        )}
        {tasks &&
          (tasks.length ? (
            <>
              <TaskGroup title="待办" tasks={tasks.filter((task) => !task.done)} />
              <TaskGroup title="已完成" tasks={tasks.filter((task) => task.done)} completed />
            </>
          ) : (
            <p className="task-panel-empty">清单是空的。可以在聊天里添加待办。</p>
          ))}
      </div>
    </aside>
  );
}
