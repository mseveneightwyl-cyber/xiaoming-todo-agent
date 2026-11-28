import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgentReply, type Intent, type IntentInterpreter } from "./agent.ts";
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
    messages.push({ role: "assistant", content: answer.reply, selection: answer.selection });
    return answer.reply;
  };
}

async function deliveryClarification(
  t: TestContext,
  followup: (officeId: string, homeId: string) => Intent | Intent[],
) {
  const tasks = createJsonTaskStore(await taskFile(t));
  const office = tasks.create("取公司快递");
  const home = tasks.create("取家里快递");
  const unrelated = tasks.create("换家里的滤芯");
  const question = "快递那条删了";
  const interpret: IntentInterpreter = async (messages) =>
    messages.at(-1)?.content === question
      ? { kind: "delete", taskIds: [office.id, home.id] }
      : followup(office.id, home.id);
  const say = conversation(createAgentReply(tasks, interpret));

  const clarification = await say(question);
  assert.match(clarification, /取公司快递/);
  assert.match(clarification, /取家里快递/);
  assert.doesNotMatch(clarification, /换家里的滤芯|[0-9a-f]{12,}/i);
  assert.deepEqual(tasks.list(), [office, home, unrelated]);
  return { say, tasks, office, home, unrelated };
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
  assert.doesNotMatch(list, /[0-9a-f]{12,}/i);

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

test("同一句能新增多个待办，重复创建沿用已有的待办 ID", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const interpret: IntentInterpreter = async (messages) => {
    if (messages.at(-1)?.content === "再记一条洗衣服") {
      return { kind: "create", title: "洗衣服" };
    }
    return [
      { kind: "create", title: "洗衣服" },
      { kind: "create", title: "取快递" },
      { kind: "create", title: " 洗衣服 " },
    ];
  };
  const say = conversation(createAgentReply(tasks, interpret));

  const answer = await say("帮我记一下洗衣服、取快递，洗衣服也记一下");
  assert.match(answer, /已添加待办.*洗衣服/);
  assert.match(answer, /已添加待办.*取快递/);
  const created = tasks.list();
  assert.deepEqual(
    created.map(({ title, done }) => ({ title, done })),
    [
      { title: "洗衣服", done: false },
      { title: "取快递", done: false },
    ],
  );

  assert.match(await say("再记一条洗衣服"), /洗衣服.*已在待办中/);
  assert.deepEqual(tasks.list(), created);
});

test("同一句里的两个完成动作各自使用原话中的目标", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const laundry = tasks.create("洗衣服");
  const shoes = tasks.create("擦鞋子");
  const parcel = tasks.create("取快递");
  const interpret: IntentInterpreter = async () => [
    { kind: "complete", taskIds: [laundry.id], reference: "衣服洗好了" },
    { kind: "complete", taskIds: [shoes.id], reference: "鞋子也擦好了" },
  ];
  const say = conversation(createAgentReply(tasks, interpret));

  const answer = await say("衣服洗好了，鞋子也擦好了");
  assert.match(answer, /洗衣服.*已完成/);
  assert.match(answer, /擦鞋子.*已完成/);
  assert.deepEqual(tasks.list(), [{ ...laundry, done: true }, { ...shoes, done: true }, parcel]);
});

test("模型只引用否定分句中的任务名称时，该任务仍保持待办", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const laundry = tasks.create("洗衣服");
  const shoes = tasks.create("擦鞋子");
  const interpret: IntentInterpreter = async () => [
    { kind: "complete", taskIds: [laundry.id], reference: "衣服" },
    { kind: "complete", taskIds: [shoes.id], reference: "鞋子擦好了" },
  ];
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("衣服还没洗好，鞋子擦好了"), /擦鞋子.*已完成/);
  assert.deepEqual(tasks.list(), [laundry, { ...shoes, done: true }]);
});

test("假设演示中的完成说法不会修改待办", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const milk = tasks.create("买牛奶");
  const interpret: IntentInterpreter = async () => ({
    kind: "complete",
    taskIds: [milk.id],
    reference: "牛奶买好了",
  });
  const say = conversation(createAgentReply(tasks, interpret));

  const answer = await say("如果我说‘牛奶买好了’，你会怎么处理？");
  assert.doesNotMatch(answer, /已将「买牛奶」标记/);
  assert.deepEqual(tasks.list(), [milk]);
});

test("一句话中明确更正新增标题时，不创建已经撤回的标题", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const interpret: IntentInterpreter = async () => [
    { kind: "create", title: "买牛奶" },
    { kind: "create", title: "买豆奶" },
  ];
  const say = conversation(createAgentReply(tasks, interpret));

  const answer = await say("帮我记一下买牛奶。等等，说错了，记买豆奶。");
  assert.match(answer, /已添加待办「买豆奶」/);
  assert.doesNotMatch(answer, /已添加待办「买牛奶」/);
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [{ title: "买豆奶", done: false }],
  );
});

test("衣服已经洗好但还没晾，只完成洗衣服", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const washing = tasks.create("洗衣服");
  const drying = tasks.create("晾衣服");
  const interpret: IntentInterpreter = async () => ({
    kind: "complete",
    taskIds: [washing.id],
    reference: "衣服",
  });
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("衣服洗好了，还没晾。"), /洗衣服.*已完成/);
  assert.deepEqual(tasks.list(), [{ ...washing, done: true }, drying]);
});

test("体检已经约好但人没去，只完成预约体检", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const booking = tasks.create("预约体检");
  const visit = tasks.create("去医院体检");
  const interpret: IntentInterpreter = async () => ({
    kind: "complete",
    taskIds: [booking.id],
    reference: "体检",
  });
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("体检已经约上了，人还没去。"), /预约体检.*已完成/);
  assert.deepEqual(tasks.list(), [{ ...booking, done: true }, visit]);
});

test("引用的待办标题按原话保存，标题中的删除动作不会执行", async (t) => {
  for (const { title, reference } of [
    { title: "提醒室友别删买牛奶", reference: "买牛奶" },
    { title: "把买牛奶删掉", reference: "买牛奶" },
    { title: "把买牛奶删掉", reference: "标题就叫‘把买牛奶删掉’" },
  ]) {
    await t.test(`${title}，模型引用 ${reference}`, async (t) => {
      const tasks = createJsonTaskStore(await taskFile(t));
      const milk = tasks.create("买牛奶");
      const interpret: IntentInterpreter = async () => [
        { kind: "create", title },
        { kind: "delete", taskIds: [milk.id], reference },
      ];
      const say = conversation(createAgentReply(tasks, interpret));

      const answer = await say(`新建一条待办，标题就叫‘${title}’。`);
      assert.ok(answer.includes(`已添加待办「${title}」`));
      assert.doesNotMatch(answer, /已删除「买牛奶」/);
      const remaining = tasks.list();
      assert.equal(remaining.length, 2);
      assert.deepEqual(remaining[0], milk);
      assert.equal(remaining[1]?.title, title);
      assert.equal(remaining[1]?.done, false);
    });
  }
});

test("引号外明确要求删除时，可以删除引号中指定的任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const milk = tasks.create("买牛奶");
  const parcel = tasks.create("取快递");
  const interpret: IntentInterpreter = async () => ({
    kind: "delete",
    taskIds: [milk.id],
    reference: "买牛奶",
  });
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("把‘买牛奶’删掉"), /已删除「买牛奶」/);
  assert.deepEqual(tasks.list(), [parcel]);
});

test("同句有明确和含糊的动作时，先完成明确任务并保留删除澄清", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const laundry = tasks.create("洗衣服");
  const office = tasks.create("取公司快递");
  const home = tasks.create("取家里快递");
  const interpret: IntentInterpreter = async (messages) => {
    if (messages.at(-1)?.content === "第二条") return { kind: "help" };
    return [
      { kind: "complete", taskIds: [laundry.id], reference: "衣服洗好了" },
      { kind: "delete", taskIds: [office.id, home.id], reference: "快递那条删了" },
    ];
  };
  const say = conversation(createAgentReply(tasks, interpret));

  const answer = await say("衣服洗好了，快递那条删了");
  assert.match(answer, /洗衣服.*已完成/);
  assert.match(answer, /取公司快递/);
  assert.match(answer, /取家里快递/);
  assert.deepEqual(tasks.list(), [{ ...laundry, done: true }, office, home]);

  assert.match(await say("第二条"), /已删除.*取家里快递/);
  assert.deepEqual(tasks.list(), [{ ...laundry, done: true }, office]);
});

test("旧清单的重复待办保留首个 ID，完成后的同名任务可以再次添加", async (t) => {
  const filename = await taskFile(t);
  const first = { id: "first", title: "洗衣服", done: false, tag: "保留" };
  const duplicate = { id: "duplicate", title: " 洗衣服 ", done: false };
  const history = { id: "history", title: "洗衣服", done: true };
  const other = { id: "other", title: "取快递", done: false };
  await writeFile(filename, JSON.stringify([first, duplicate, history, other]), "utf8");
  const tasks = createJsonTaskStore(filename);
  const interpret: IntentInterpreter = async () => ({ kind: "create", title: "洗衣服" });
  const say = conversation(createAgentReply(tasks, interpret));

  assert.deepEqual(tasks.list(), [first, history, other]);
  assert.match(await say("帮我记一下洗衣服"), /洗衣服.*已在待办中/);
  assert.deepEqual(tasks.list(), [first, history, other]);

  const completed = tasks.update(first.id, { done: true });
  assert.deepEqual(completed, { ...first, done: true });
  assert.match(await say("再记一条洗衣服"), /已添加待办.*洗衣服/);
  const reopened = createJsonTaskStore(filename).list();
  assert.deepEqual(reopened.slice(0, 3), [completed, history, other]);
  const newLaundry = reopened[3];
  assert.equal(reopened.length, 4);
  assert.equal(newLaundry.title, "洗衣服");
  assert.equal(newLaundry.done, false);
  assert.notEqual(newLaundry.id, first.id);
  assert.notEqual(newLaundry.id, duplicate.id);
  assert.notEqual(newLaundry.id, history.id);
});

test("同名任务澄清后，阿拉伯数字和中文编号都保留原来的删除意图", async (t) => {
  for (const number of ["第2条", "第二条"]) {
    await t.test(number, async (t) => {
      const tasks = createJsonTaskStore(await taskFile(t));
      const completed = tasks.create("交报告");
      const first = tasks.update(completed.id, { done: true });
      assert.ok(first);
      const second = tasks.create("交报告");
      const interpret: IntentInterpreter = async (messages) => {
        if (messages.at(-1)?.content === number) {
          return { kind: "complete", taskIds: [first.id] };
        }
        return { kind: "delete", taskIds: [first.id] };
      };
      const say = conversation(createAgentReply(tasks, interpret));

      const clarification = await say("把交报告删了");
      assert.match(clarification, /交报告/);
      assert.match(clarification, /第2条/);
      assert.doesNotMatch(clarification, /[0-9a-f]{12,}/i);
      assert.deepEqual(tasks.list(), [first, second]);

      assert.match(await say(number), /已删除.*交报告/);
      assert.deepEqual(tasks.list(), [first]);
    });
  }
});

test("选用旧清单的编号时拒绝修改新位置上的任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const first = tasks.create("提交周报告");
  const second = tasks.create("提交月报告");
  const third = tasks.create("提交季度报告");
  const interpret: IntentInterpreter = async (messages) => {
    if (messages.at(-1)?.content === "第二条") {
      return { kind: "delete", taskIds: [third.id] };
    }
    return { kind: "delete", taskIds: [first.id, second.id, third.id] };
  };
  const say = conversation(createAgentReply(tasks, interpret));

  assert.match(await say("把报告删了"), /第2条.*提交月报告/);
  assert.equal(tasks.remove(second.id), true);

  assert.doesNotMatch(await say("第二条"), /已删除/);
  assert.deepEqual(tasks.list(), [first, third]);
});

test("模型误选一个真实 ID 时，衣服洗好了也不会完成擦鞋子", async (t) => {
  for (const titles of [
    ["擦鞋子", "洗衣服"],
    ["洗衣服", "擦鞋子"],
  ]) {
    await t.test(titles.join("、"), async (t) => {
      const tasks = createJsonTaskStore(await taskFile(t));
      const original = titles.map((title) => tasks.create(title));
      const shoes = original.find(({ title }) => title === "擦鞋子");
      assert.ok(shoes);
      const interpret: IntentInterpreter = async () => ({ kind: "complete", taskIds: [shoes.id] });
      const say = conversation(createAgentReply(tasks, interpret));

      const answer = await say("衣服洗好了");
      const after = tasks.list();
      assert.deepEqual(
        after.find(({ id }) => id === shoes.id),
        shoes,
      );
      assert.deepEqual(
        after.map(({ id, title }) => ({ id, title })),
        original.map(({ id, title }) => ({ id, title })),
      );
      assert.doesNotMatch(answer, /擦鞋子.*(?:标记为已完成|已经完成)/);
    });
  }
});

test("快递有多个候选时先澄清，回复家里的只删除家里的快递", async (t) => {
  const { say, tasks, office, unrelated } = await deliveryClarification(t, (_officeId, homeId) => ({
    kind: "delete",
    taskIds: [homeId],
  }));

  assert.match(await say("家里的"), /已删除.*取家里快递/);
  assert.deepEqual(tasks.list(), [office, unrelated]);
});

test("澄清时只删除选定的家里快递，显式保留公司快递", async (t) => {
  const { say, tasks, office, unrelated } = await deliveryClarification(t, (officeId, homeId) => [
    { kind: "delete", taskIds: [officeId], reference: "公司那条" },
    { kind: "delete", taskIds: [homeId], reference: "家里那条" },
  ]);

  const answer = await say("家里那条，公司那条留着。");
  assert.match(answer, /已删除「取家里快递」/);
  assert.doesNotMatch(answer, /已删除「取公司快递」/);
  assert.deepEqual(tasks.list(), [office, unrelated]);
});

test("取消上一轮删除时，查询只展示当前待办", async (t) => {
  const { say, tasks, office, home, unrelated } = await deliveryClarification(
    t,
    (officeId, homeId) => [
      { kind: "delete", taskIds: [officeId, homeId], reference: "两条都留着" },
      { kind: "list", filter: "pending" },
    ],
  );

  const answer = await say("算了，两条都留着。现在还有哪些待办？");
  assert.match(answer, /待办[\s\S]*取公司快递[\s\S]*取家里快递/);
  assert.doesNotMatch(answer, /已删除|你想删除哪一条|没找到要删除的任务/);
  assert.deepEqual(tasks.list(), [office, home, unrelated]);
});

test("取消删除并改为完成时，目标仍限定在上轮快递候选", async (t) => {
  for (const reference of ["家里的", "完成"]) {
    await t.test(`模型引用「${reference}」`, async (t) => {
      const { say, tasks, office, home, unrelated } = await deliveryClarification(
        t,
        (_officeId, homeId) => [
          { kind: "delete", taskIds: [homeId], reference: "家里的" },
          { kind: "complete", taskIds: [homeId], reference },
        ],
      );

      const answer = await say("家里的不用删，帮我标记完成就行。");
      assert.match(answer, /取家里快递.*已完成/);
      assert.doesNotMatch(answer, /已删除|换家里的滤芯.*已完成/);
      assert.deepEqual(tasks.list(), [office, { ...home, done: true }, unrelated]);
    });
  }
});

test("否定句和疑问句不会完成任务，即使模型误判为完成", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const laundry = tasks.create("洗衣服");
  const interpret: IntentInterpreter = async () => ({ kind: "complete", taskIds: [laundry.id] });
  const say = conversation(createAgentReply(tasks, interpret));

  for (const message of ["衣服还没洗好", "衣服洗好了吗？"]) {
    await say(message);
    assert.deepEqual(tasks.list(), [laundry], message);
  }

  assert.match(await say("衣服洗好了"), /洗衣服.*标记为已完成/);
  assert.deepEqual(tasks.list(), [{ ...laundry, done: true }]);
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

test("多个目标的选择和单个目标有歧义使用不同的计划", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const office = tasks.create("拿公司的快递");
  const home = tasks.create("拿家里的快递");
  const ship = tasks.create("寄快递");
  const say = conversation(
    createAgentReply(tasks, async (messages) => {
      const reference = messages.at(-1)?.content;
      return {
        kind: "complete",
        scope: reference === "快递都拿了" ? "all" : "clarify",
        reference,
        taskIds: [home.id, office.id],
      };
    }),
  );

  assert.match(await say("快递拿了"), /哪一条/);
  assert.deepEqual(tasks.list(), [office, home, ship]);
  assert.match(await say("快递都拿了"), /公司.*已完成。\n.*家里.*已完成/);
  assert.deepEqual(tasks.list(), [{ ...office, done: true }, { ...home, done: true }, ship]);
});

test("上轮只请求删一条时，选中两条需要确认后才会删除", async (t) => {
  for (const split of [false, true]) {
    await t.test(split ? "模型拆成两个动作" : "模型返回一个批量动作", async (t) => {
      const { say, tasks, office, home, unrelated } = await deliveryClarification(
        t,
        (officeId, homeId) =>
          split
            ? [
                { kind: "delete", scope: "one", reference: "公司", taskIds: [officeId] },
                { kind: "delete", scope: "one", reference: "家里的快递", taskIds: [homeId] },
              ]
            : {
                kind: "delete",
                scope: "all",
                reference: "公司和家里的快递",
                taskIds: [officeId, homeId],
              },
      );
      assert.match(await say("公司和家里的快递"), /一起删除.*公司.*家里.*确认/);
      assert.deepEqual(tasks.list(), [office, home, unrelated]);
      assert.match(await say("确认"), /已删除.*公司.*\n已删除.*家里/);
      assert.deepEqual(tasks.list(), [unrelated]);
    });
  }
});

test("包在引号中及含错字的撤回不依赖模型，也不会被后续确认恢复", async (t) => {
  for (const input of ["「先不删了，两条都留着。」", "先不删了，两天都留着"]) {
    await t.test(input, async (t) => {
      const { say, tasks, office, home, unrelated } = await deliveryClarification(t, () =>
        assert.fail("单独撤回应由服务端处理"),
      );
      assert.match(await say(input), /取消.*公司.*家里.*仍在/);
      assert.match(await say("对，就这样。"), /好的/);
      assert.deepEqual(tasks.list(), [office, home, unrelated]);
    });
  }
});

test("超出候选范围后可纠正，删除并重建的同名任务不能使用旧编号删除", async (t) => {
  const { say, tasks, office, home, unrelated } = await deliveryClarification(t, () =>
    assert.fail("带待确认候选的编号应在服务端处理"),
  );
  assert.match(await say("删第 3 条。"), /范围.*1.*2/);
  assert.deepEqual(tasks.list(), [office, home, unrelated]);
  assert.ok(tasks.remove(office.id));
  const recreated = tasks.create(office.title);
  assert.match(await say("按刚才的编号，删第一条。"), /已不存在.*同名.*确认/);
  assert.deepEqual(tasks.list(), [home, unrelated, recreated]);
  assert.match(await say("确认"), /已删除.*取公司快递/);
  assert.deepEqual(tasks.list(), [home, unrelated]);
});

test("条件删除在模型返回后按服务端最新状态检查", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const office = tasks.create("取公司快递");
  tasks.update(office.id, { done: true });
  const say = conversation(
    createAgentReply(tasks, async () => {
      tasks.update(office.id, { done: false });
      return {
        kind: "delete",
        scope: "one",
        condition: "done",
        reference: "『取公司快递』已经勾上就删掉",
        taskIds: [office.id],
      };
    }),
  );
  assert.match(await say("『取公司快递』已经勾上就删掉，还在待办就留着。"), /仍是待办.*保留/);
  assert.deepEqual(tasks.list(), [office]);
});

test("撤回覆盖原来的全部候选时，不会改删原范围以外的任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const weekly = tasks.create("给研发组发周报");
  const testReport = tasks.create("给研发组发测试报告");
  const other = tasks.create("给产品组发测试报告");
  const say = conversation(
    createAgentReply(tasks, async () => ({
      kind: "delete",
      scope: "one",
      reference: "删掉发给研发组的报告那条",
      taskIds: [other.id],
    })),
  );
  assert.match(
    await say("删掉发给研发组的报告那条。等一下，研发周报要留，研发测试报告也别删。"),
    /研发组发周报.*研发组发测试报告.*保留/,
  );
  assert.deepEqual(tasks.list(), [weekly, testReport, other]);
});

test("批量完成和撤销完成按清单状态选取，保留同名冲突的完成记录", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const oldReport = tasks.update(tasks.create("做汇报").id, { done: true });
  assert.ok(oldReport);
  const report = tasks.create("做汇报");
  const laundry = tasks.create("洗衣服");
  const say = conversation(
    createAgentReply(tasks, async () => assert.fail("整张清单的状态操作可以直接执行")),
  );

  assert.match(await say("标记所有待办为完成"), /洗衣服.*已完成/);
  assert.deepEqual(tasks.list(), [
    oldReport,
    { ...report, done: true },
    { ...laundry, done: true },
  ]);
  const answer = await say("撤销所有完成的代办");
  assert.match(answer, /做汇报.*已有同名待办/);
  assert.match(answer, /洗衣服.*恢复为待办/);
  assert.deepEqual(tasks.list(), [
    { ...oldReport, done: false },
    { ...report, done: true },
    laundry,
  ]);
});

test("清空清单需要确认，只删除确认前列出的记录", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const pending = tasks.create("交电费");
  const completed = tasks.update(tasks.create("做汇报").id, { done: true });
  const say = conversation(createAgentReply(tasks, async () => ({ kind: "help" })));

  assert.match(await say("清除所有清单"), /2 条.*确认删除/);
  assert.deepEqual(tasks.list(), [pending, completed]);
  assert.match(await say("取消"), /已取消/);
  assert.deepEqual(tasks.list(), [pending, completed]);
  assert.match(await say("清空清单"), /确认删除/);
  const newTask = tasks.create("新建的待办");
  assert.match(await say("确认删除"), /已删除.*交电费[\s\S]*已删除.*做汇报/);
  assert.deepEqual(tasks.list(), [newTask]);
});

test("三种清空指令只删除各自范围内的任务", async (t) => {
  for (const [request, expectedCount, expectedDeleted] of [
    ["清空已完成清单", /1 条已完成任务/, "done"],
    ["清空代办", /2 条待办任务/, "pending"],
    ["清空待办清单", /2 条待办任务/, "pending"],
    ["全部清空", /3 条任务，包括待办和已完成/, "all"],
  ] as const) {
    await t.test(request, async (t) => {
      const tasks = createJsonTaskStore(await taskFile(t));
      const old = tasks.update(tasks.create("交电费").id, { done: true });
      assert.ok(old);
      const pending = [tasks.create("交电费"), tasks.create("拿快递")];
      const say = conversation(
        createAgentReply(tasks, async () => assert.fail("明确范围的清空指令不需要模型")),
      );

      const prompt = await say(request);
      assert.match(prompt, expectedCount);
      assert.match(prompt, /确认删除/);
      assert.deepEqual(tasks.list(), [old, ...pending]);
      assert.match(await say("确认删除"), /已删除/);
      const expected =
        expectedDeleted === "all" ? [] : expectedDeleted === "done" ? pending : [old];
      assert.deepEqual(tasks.list(), expected);
    });
  }
});

test("确认时重新核对状态，空分组无需确认", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const first = tasks.create("发周报");
  const second = tasks.create("拿快递");
  const say = conversation(
    createAgentReply(tasks, async () => assert.fail("明确范围的清空指令不需要模型")),
  );

  assert.match(await say("清空已完成清单"), /没有已完成任务/);
  assert.match(await say("把待办都清空"), /2 条待办任务/);
  const updated = tasks.update(second.id, { done: true });
  assert.match(await say("确认清空"), /已经发生变动/);
  assert.deepEqual(tasks.list(), [first, updated]);
});

test("撤销完成和明确纠正一条已完成事项都保留原任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const report = tasks.create("做汇报");
  const laundry = tasks.create("洗衣服");
  tasks.update(report.id, { done: true });
  tasks.update(laundry.id, { done: true });
  const say = conversation(
    createAgentReply(tasks, async (messages) => {
      const reference = messages.at(-1)?.content ?? "";
      const task = reference.includes("汇报") ? report : laundry;
      return { kind: "reopen", scope: "one", reference, taskIds: [task.id] };
    }),
  );

  assert.match(await say("衣服还没洗吗？"), /保持原样/);
  assert.deepEqual(tasks.list(), [
    { ...report, done: true },
    { ...laundry, done: true },
  ]);
  assert.match(await say("撤销做汇报"), /做汇报.*恢复为待办/);
  assert.match(await say("衣服还没洗"), /洗衣服.*恢复为待办/);
  assert.deepEqual(tasks.list(), [report, laundry]);
});

test("删除请求中的明确标题不存在时，不使用相似记录替代", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const other = tasks.create("取消牙医预约");
  const task = tasks.create("预约眼科");
  const quoted = tasks.create("[自查「发票」字段]");
  const say = conversation(
    createAgentReply(tasks, async (messages) => {
      const reference = messages.at(-1)?.content ?? "";
      if (reference.startsWith("另一个说法"))
        return { kind: "clarify", action: "delete", taskIds: [other.id] };
      return {
        kind: "delete",
        scope: "one",
        reference,
        taskIds: [
          reference.includes(quoted.title)
            ? quoted.id
            : reference.includes("眼科")
              ? task.id
              : other.id,
        ],
      };
    }),
  );

  assert.match(await say("删除「预约牙医」这条。"), /没有.*预约牙医/);
  assert.match(await say("另一个说法，删除「预约牙医」。"), /没有.*预约牙医/);
  assert.deepEqual(tasks.list(), [other, task, quoted]);
  assert.match(await say("删「预约眼科」。"), /已删除.*预约眼科/);
  assert.match(await say("删除「[自查「发票」字段]」"), /已删除.*发票/);
  assert.deepEqual(tasks.list(), [other]);
});

test("状态提问和不用做的陈述均不会被模型转成直接写入", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const parcel = tasks.create("拿快递");
  const electric = tasks.create("交电费");
  const files = tasks.create("删除旧文件");
  const say = conversation(
    createAgentReply(tasks, async (messages) => {
      const reference = messages.at(-1)?.content ?? "";
      return reference.includes("快递")
        ? { kind: "complete", scope: "one", reference, taskIds: [parcel.id] }
        : {
            kind: "delete",
            scope: "one",
            reference,
            taskIds: [reference.includes("旧文件") ? files.id : electric.id],
          };
    }),
  );

  await say("快递拿了吗");
  await say("交电费不用做了");
  await say("删除旧文件不用做了");
  assert.deepEqual(tasks.list(), [parcel, electric, files]);
  await say("电费不用交了，直接从清单移除");
  assert.deepEqual(tasks.list(), [parcel, files]);
});

test("「公司的」能从待确认选项中选中唯一的任务", async (t) => {
  const tasks = createJsonTaskStore(await taskFile(t));
  const office = tasks.create("拿公司的快递");
  const home = tasks.create("拿家里的快递");
  const unrelated = tasks.create("寄公司的文件");
  const say = conversation(
    createAgentReply(tasks, async (messages) => {
      const reference = messages.at(-1)?.content;
      assert.equal(reference, "快递已经拿了");
      return { kind: "complete", scope: "clarify", reference, taskIds: [office.id, home.id] };
    }),
  );

  assert.match(await say("快递已经拿了"), /哪一条/);
  assert.match(await say("公司的"), /公司的快递.*已完成/);
  assert.deepEqual(tasks.list(), [{ ...office, done: true }, home, unrelated]);
});
