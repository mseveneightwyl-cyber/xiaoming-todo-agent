import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChatMessage } from "../shared/chat.ts";
import { requestReply } from "./chat-client.ts";
import { ChatHistory } from "./ChatHistory.tsx";
import { TaskPanel } from "./TaskPanel.tsx";
import { requestTasks, type TaskSummary } from "./task-client.ts";

function isSendShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  // 中文输入法会用 Enter 确认选词，部分浏览器此时只报告键码 229。
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [taskLoading, setTaskLoading] = useState(true);
  const [taskError, setTaskError] = useState("");
  const [taskRefresh, setTaskRefresh] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const panelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!panelOpen) return;
    const controller = new AbortController();
    const { signal } = controller;

    async function updateTasks() {
      setTaskLoading(true);
      setTaskError("");
      try {
        const latest = await requestTasks(signal);
        if (!signal.aborted) setTasks(latest);
      } catch {
        if (!signal.aborted) setTaskError("暂时无法读取任务清单，请重试。");
      } finally {
        if (!signal.aborted) setTaskLoading(false);
      }
    }

    void updateTasks();
    return () => controller.abort();
  }, [panelOpen, taskRefresh]);

  function refreshTasks() {
    setTaskRefresh((version) => version + 1);
  }

  async function send(text: string) {
    const content = text.trim();
    if (!content || pending) return;
    const outgoing: ChatMessage[] = [...messages, { role: "user", content }];
    setMessages(outgoing);
    setDraft("");
    setPending(true);
    setError("");
    try {
      const { reply, selection } = await requestReply(outgoing);
      setMessages([...outgoing, { role: "assistant", content: reply, selection }]);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
    } finally {
      refreshTasks();
      setPending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  return (
    <div className="app">
      <header>
        <img src="/logo.png" alt="" />
        <strong>TokeNow</strong>
        <span>小明智能体</span>
        <button
          className="task-panel-toggle"
          type="button"
          ref={panelButton}
          aria-expanded={panelOpen}
          aria-controls="task-panel"
          onClick={() => setPanelOpen((open) => !open)}
        >
          {panelOpen ? "收起清单" : "查看清单"}
        </button>
      </header>
      <div className={panelOpen ? "workspace workspace--panel-open" : "workspace"}>
        <main className="chat-layout">
          <ChatHistory messages={messages} pending={pending} onSelectPrompt={send} />
          <div className="compose">
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send(draft);
              }}
            >
              <textarea
                aria-label="消息"
                ref={input}
                placeholder="输入消息…"
                rows={2}
                value={draft}
                readOnly={pending}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (isSendShortcut(event)) {
                    event.preventDefault();
                    void send(draft);
                  }
                }}
              />
              <button className="send" disabled={pending || !draft.trim()} aria-label="发送消息">
                ↑
              </button>
            </form>
            <small>Enter 发送 · Shift + Enter 换行</small>
          </div>
        </main>
        {panelOpen && (
          <TaskPanel
            tasks={tasks}
            loading={taskLoading}
            error={taskError}
            onClose={() => {
              setPanelOpen(false);
              panelButton.current?.focus();
            }}
            onRetry={refreshTasks}
          />
        )}
      </div>
    </div>
  );
}
