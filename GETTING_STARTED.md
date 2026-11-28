# 本地开发指南

## 启动

Windows 日常使用可以双击项目根目录的 `小明.exe`。首次启动时在弹出的窗口输入 DeepSeek API Key，点击「保存并启动」后会直接打开小明。密钥由 Windows 加密保存在当前账号的应用数据目录。托盘菜单的「退出并停止小明」会停止启动器启动的服务。

运行小明需要 Node.js 24.12 或更高版本（含 npm）。使用开发模式或其他系统时，在终端执行以下命令。

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>。前后端共用这个地址，修改服务端代码后服务会自动重启。修改聊天界面的 TSX 后，在另一个终端运行 `npm run build` 并刷新页面。若 3000 端口已占用，可以用 `PORT=3001 npm run dev` 指定其他端口（macOS / Linux）。

## 使用 .env 接入 DeepSeek

使用 Windows 启动器时，也可以先按以下步骤配置密钥。启动器读取到已有密钥后会直接打开小明。

1. 在项目根目录将 `.env.example` 复制为 `.env`。
2. 在 `.env` 中填写 [DeepSeek 开放平台](https://platform.deepseek.com/) 的 API Key。可通过 `DEEPSEEK_MODEL` 更换模型。
3. 重启开发服务。在服务端使用 [server/model.ts](server/model.ts) 导出的 `getModelClient()` 获取客户端，使用 `model` 读取配置的模型名称。只有发起模型请求才会产生调用费用。

## 代码入口

| 文件                                         | 用途                                       |
| -------------------------------------------- | ------------------------------------------ |
| [public/index.html](public/index.html)       | 模板提供的 HTML 入口，加载样式与聊天脚本   |
| [src/App.tsx](src/App.tsx)                   | 聊天界面，发送当前页面的对话历史并显示回复 |
| [server/index.ts](server/index.ts)           | 接入智能体与任务存储，启动服务             |
| [server/agent.ts](server/agent.ts)           | 解析待办意图、执行任务操作并生成回复       |
| [server/model.ts](server/model.ts)           | 服务端 DeepSeek 客户端与模型配置           |
| [server/tasks.ts](server/tasks.ts)           | 任务 API 的输入校验和 HTTP 响应            |
| [server/app.ts](server/app.ts)               | 接收对话历史，调用智能体并挂载任务 API     |
| [server/task-store.ts](server/task-store.ts) | 读写本地 JSON 任务清单                     |
| [server/openapi.yaml](server/openapi.yaml)   | 任务请求和响应的完整定义                   |
| [launcher/Launcher.cs](launcher/Launcher.cs) | Windows 双击启动器源码                     |

## 手动验证接口

启动服务后，在另一个终端发送聊天消息。

```sh
curl -sS http://127.0.0.1:3000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"我有哪些任务？"}]}'
```

配置密钥后，`reply` 字段是显示给用户的内容。响应带有 `selection` 时，浏览器会把它放在对应的助手消息中，在下一轮原样发回，用于匹配用户选择的编号。

任务 API 是本地程序用来读写任务的 HTTP 接口。`GET /api/tasks` 查看清单，`POST /api/tasks` 创建任务，`PATCH /api/tasks/{id}` 更新标题或状态，`DELETE /api/tasks/{id}` 删除任务。这里的 `id` 用来区分同名任务，聊天正文只显示标题、状态或供用户选择的编号。

创建一条任务，然后检查列表。

```sh
curl -sS http://127.0.0.1:3000/api/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title":"买牛奶"}'
curl -sS http://127.0.0.1:3000/api/tasks
```

首次创建任务时，服务会在项目根目录创建 `data/tasks.json`。这些任务会保留到下次启动，浏览器中的聊天记录则会在刷新后清空。

## 本地检查

```sh
npm test
npm run typecheck
npm run lint
npm run fmt:check
npm run build
```

测试使用独立的临时目录。要预览构建产物，先停止开发服务，再运行 `npm start` 并打开同一地址。
