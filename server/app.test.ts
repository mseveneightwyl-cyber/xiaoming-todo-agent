import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage, ChatReply } from "../shared/chat.ts";
import { createApp } from "./app.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function startTestApp(t: TestContext, answer: string | ChatReply = "收到") {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "tasks.json");
  const conversations: ChatMessage[][] = [];
  const app = createApp({
    tasks: createJsonTaskStore(filename),
    async reply(messages) {
      conversations.push(messages);
      return answer;
    },
  });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function request(method: string, path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
    };
  }

  return { request, conversations, filename };
}

test("任务 API 可以创建、列出、修改和删除任务", async (t) => {
  const { request } = await startTestApp(t);
  const collection = "/api/tasks";
  assert.deepEqual(await request("GET", collection), { status: 200, body: [] });

  const created = await request("POST", collection, { title: " 买牛奶 " });
  assert.equal(created.status, 201);
  const task = created.body;
  assert.equal(typeof task.id, "string");
  assert.deepEqual(task, { id: task.id, title: "买牛奶", done: false });

  const item = collection + "/" + task.id;
  const completed = await request("PATCH", item, { done: true });
  assert.deepEqual(completed, { status: 200, body: { ...task, done: true } });
  const renamed = await request("PATCH", item, { title: "买面包" });
  assert.deepEqual(renamed, { status: 200, body: { ...task, title: "买面包", done: true } });
  assert.deepEqual((await request("GET", collection)).body, [renamed.body]);

  assert.deepEqual(await request("DELETE", item), { status: 204, body: null });
  assert.deepEqual((await request("GET", collection)).body, []);
});

test("任务 API 拒绝无效输入并区分不存在的任务", async (t) => {
  const { request } = await startTestApp(t);
  assert.equal((await request("POST", "/api/tasks", { title: " " })).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", {})).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", { done: true })).status, 404);
  assert.equal((await request("DELETE", "/api/tasks/missing")).status, 404);
});

test("并发创建同名待办时复用任务，完成后可重新添加", async (t) => {
  const { request } = await startTestApp(t);
  const collection = "/api/tasks";
  const responses = await Promise.all(
    [" 买 ＴＥＡ\t包 ", "买 tea  包", "买 TeA 包"].map((title) =>
      request("POST", collection, { title }),
    ),
  );
  const created = responses.find((response) => response.status === 201);
  assert.ok(created);
  assert.equal(responses.filter((response) => response.status === 200).length, 2);
  for (const response of responses) assert.deepEqual(response.body, created.body);

  const first = created.body;
  assert.deepEqual((await request("GET", collection)).body, [first]);
  const completed = await request("PATCH", collection + "/" + first.id, { done: true });
  assert.deepEqual(completed, { status: 200, body: { ...first, done: true } });

  const second = await request("POST", collection, { title: "买 tea 包" });
  assert.equal(second.status, 201);
  assert.notEqual(second.body.id, first.id);
  assert.deepEqual((await request("GET", collection)).body, [completed.body, second.body]);
});

test("任务 API 拒绝重开或改名成重复待办", async (t) => {
  const { request } = await startTestApp(t);
  const collection = "/api/tasks";
  const first = (await request("POST", collection, { title: "买牛奶" })).body;
  await request("PATCH", collection + "/" + first.id, { done: true });
  const pending = (await request("POST", collection, { title: "买牛奶" })).body;
  const unrelated = (await request("POST", collection, { title: "取快递" })).body;
  assert.equal((await request("PATCH", collection + "/" + first.id, { done: false })).status, 409);
  assert.equal(
    (await request("PATCH", collection + "/" + unrelated.id, { title: " 买牛奶 " })).status,
    409,
  );
  assert.deepEqual((await request("GET", collection)).body, [
    { ...first, done: true },
    pending,
    unrelated,
  ]);
});

test("读取旧清单会持久化同名待办合并，保留第一条和其他记录", async (t) => {
  const { request, filename } = await startTestApp(t);
  const first = { id: "a", title: "买 ＴＥＡ\t包", done: false, priority: 1 };
  const completed = { id: "b", title: "买 tea 包", done: true, createdAt: "keep" };
  const duplicate = { id: "c", title: "买 tea   包", done: false };
  const unrelated = { id: "d", title: "取快递", done: false, note: "keep" };
  await writeFile(filename, JSON.stringify([first, completed, duplicate, unrelated]));

  const expected = [first, completed, unrelated];
  assert.deepEqual(await request("GET", "/api/tasks"), { status: 200, body: expected });
  assert.deepEqual(JSON.parse(await readFile(filename, "utf8")), expected);
  assert.deepEqual(createJsonTaskStore(filename).list(), expected);
});

test("更新已有 JSON 清单时保留其他任务和扩展字段", async (t) => {
  const { request, filename } = await startTestApp(t);
  const first = { id: "a", title: "买牛奶", done: false, priority: 1 };
  const second = { id: "b", title: "取快递", done: false };
  await writeFile(filename, JSON.stringify([first, second]));

  assert.equal((await request("PATCH", "/api/tasks/a", { done: true })).status, 200);
  assert.deepEqual(createJsonTaskStore(filename).list(), [{ ...first, done: true }, second]);
});

test("聊天 API 只将有效的完整对话传给智能体，并返回其回复", async (t) => {
  const { request, conversations } = await startTestApp(t);
  const messages = [
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好！" },
    { role: "user", content: "今天有哪些待办？" },
  ];
  const valid = await request("POST", "/api/chat", { messages });
  assert.deepEqual(valid, { status: 200, body: { reply: "收到" } });

  const invalid = await request("POST", "/api/chat", { messages: messages.slice(0, 2) });
  assert.equal(invalid.status, 400);
  assert.deepEqual(conversations, [messages]);
});

test("聊天 API 将候选引用与回复文字分别返回，并接受助手消息中的引用", async (t) => {
  const selection = {
    refs: ["0123456789abcdef01234567", "89abcdef0123456789abcdef"],
    action: "complete" as const,
  };
  const answer = { reply: "第1条 洗衣服\n第2条 擦鞋子", selection };
  const { request, conversations } = await startTestApp(t, answer);
  const path = "/api/chat";
  const firstMessage = { role: "user", content: "有哪些待办？" };
  assert.deepEqual(await request("POST", path, { messages: [firstMessage] }), {
    status: 200,
    body: answer,
  });

  const messages = [
    firstMessage,
    { role: "assistant", content: answer.reply, selection },
    { role: "user", content: "第一条" },
  ];
  assert.equal((await request("POST", path, { messages })).status, 200);
  assert.equal(
    (await request("POST", path, { messages: [{ ...firstMessage, selection }] })).status,
    400,
  );
  assert.deepEqual(conversations, [[firstMessage], messages]);
});
