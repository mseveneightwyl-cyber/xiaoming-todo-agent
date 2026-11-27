import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgentReply, type IntentInterpreter } from "./agent.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function taskFile(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-chat-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "tasks.json");
}

function conversation(reply: ReturnType<typeof createAgentReply>) {
  const messages: ChatMessage[] = [];
  return async (content: string) => {
    messages.push({ role: "user", content });
    const answer = await reply(messages.slice());
    messages.push({ role: "assistant", content: answer });
    return answer;
  };
}

test("中文任务管理对话更新清单，重新创建智能体后仍可查询", async (t) => {
  const filename = await taskFile(t);
  const tasks = createJsonTaskStore(filename);
  const interpret: IntentInterpreter = async (messages, currentTasks) => {
    switch (messages.at(-1)?.content) {
      case "帮我记一下买牛奶":
        return { kind: "create", title: " 买牛奶 " };
      case "再记一条取快递":
        assert.equal(messages[0]?.content, "帮我记一下买牛奶");
        return { kind: "create", title: "取快递" };
      case "我有哪些任务？":
      case "再给我看看清单":
        return { kind: "list" };
      case "牛奶买好了":
        return {
          kind: "complete",
          taskIds: currentTasks.filter((task) => task.title === "买牛奶").map((task) => task.id),
        };
      case "取快递这条删掉吧":
        return {
          kind: "delete",
          taskIds: currentTasks.filter((task) => task.title === "取快递").map((task) => task.id),
        };
      default:
        assert.fail("测试收到未预期的用户消息");
    }
  };
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("帮我记一下买牛奶"), /买牛奶/);
  assert.match(await say("再记一条取快递"), /取快递/);
  const list = await say("我有哪些任务？");
  assert.match(list, /买牛奶/);
  assert.match(list, /取快递/);
  assert.match(list, /待办|未完成/);

  await say("牛奶买好了");
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [
      { title: "买牛奶", done: true },
      { title: "取快递", done: false },
    ],
  );

  await say("取快递这条删掉吧");
  const reopenedTasks = createJsonTaskStore(filename);
  const newConversation = conversation(createAgentReply(reopenedTasks, interpret));
  const reopenedList = await newConversation("再给我看看清单");
  assert.match(reopenedList, /已完成[^\n]*\n[^\n]*「买牛奶」/);
  assert.doesNotMatch(reopenedList, /取快递/);
  assert.deepEqual(
    reopenedTasks.list().map(({ title, done }) => ({ title, done })),
    [{ title: "买牛奶", done: true }],
  );
});

test("同名任务需要澄清，明确给出编号后只删除对应项", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const first = tasks.create("交报告");
  const second = tasks.create("交报告");
  const interpret: IntentInterpreter = async (messages) => {
    if (messages.at(-1)?.content === "第2条") {
      assert.equal(messages.at(-2)?.role, "assistant");
      return { kind: "delete", taskIds: [second.id], selectedByNumber: true };
    }
    return { kind: "delete", taskIds: [first.id] };
  };
  const say = conversation(createAgentReply(tasks, interpret));

  const clarification = await say("把交报告删了");
  assert.match(clarification, /交报告/);
  assert.match(clarification, /编号/);
  assert.deepEqual(tasks.list(), [first, second]);

  await say("第2条");
  assert.deepEqual(tasks.list(), [first]);
});

test("选用旧清单的编号时拒绝修改新位置上的同名任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const first = tasks.create("交报告");
  const second = tasks.create("交报告");
  const third = tasks.create("交报告");
  const interpret: IntentInterpreter = async (messages) => {
    if (messages.at(-1)?.content === "第2条") {
      return { kind: "delete", taskIds: [third.id], selectedByNumber: true };
    }
    return { kind: "delete", taskIds: [first.id] };
  };
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("把交报告删了"), /第2条/);
  assert.equal(tasks.remove(first.id), true);

  assert.match(await say("第2条"), /编号/);
  assert.deepEqual(tasks.list(), [second, third]);
});

test("拒绝不存在的任务、空标题和模型调用期间发生变动的任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const existing = tasks.create("缴电费");
  const interpret: IntentInterpreter = async (messages) => {
    switch (messages.at(-1)?.content) {
      case "把修车删掉":
        return { kind: "delete", taskIds: ["unknown-id"] };
      case "帮我记一下":
        return { kind: "create", title: " " };
      case "缴电费删掉":
        tasks.update(existing.id, { title: "缴水费" });
        return { kind: "delete", taskIds: [existing.id] };
      default:
        assert.fail("测试收到未预期的用户消息");
    }
  };
  const say = conversation(createAgentReply(tasks, interpret));

  assert.ok(await say("把修车删掉"));
  assert.deepEqual(tasks.list(), [existing]);
  assert.ok(await say("帮我记一下"));
  assert.deepEqual(tasks.list(), [existing]);
  assert.ok(await say("缴电费删掉"));
  assert.deepEqual(tasks.list(), [{ ...existing, title: "缴水费" }]);
});
