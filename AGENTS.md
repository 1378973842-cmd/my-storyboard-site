# DreamGrid 工程协作纪律

1. **先只读核对，再最小修改**。改动前必须先以只读方式核对目标文件与行号。禁止扩大改动范围或擅自进行未要求的大规模重构。
2. **密钥与环境红线**。严禁读取、打印、硬编码或提交 `.env` 中的任何真实密钥。提交清单绝不包含 `.env` 或未跟踪的临时文件。
3. **审 Diff 再提交**。未收到明确指示前，严禁执行 `git commit`、`git push` 或线上部署。每次修改完成后必须暂停，输出改动文件清单、`git diff --stat` 与门禁结果。
4. **Canvas Agent 硬不变量**。除非任务明确要求增删工具或剧本，否则必须保持以下四项不变量。
   - `coreCanvasTools === 15`
   - `allRegisteredTools === 38`
   - `LIVE_DISPATCH_TOOL_NAMES === 38`
   - `agentPlaybooks === 8`
   - 仅画布用户可切换节点锁。Agent 对 `locked === true` 的节点只读，返修须新建独立版本，禁止用 `replacesNodeId` 标废原节点。
5. **必跑门禁**
   - `npx tsc --noEmit`（退出码 0）
   - `npx tsx src/features/canvas-agent/check.ts`（退出码 0）
   - `node init.mjs`（critical checks 必须 15/15 全部通过）
6. **本地 3005 验活规范**。需要重启本地开发服务时，先执行 `npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=.dev-server.mjs` 重建入口，再重启 3005 端口上的服务，并验证 `http://127.0.0.1:3005/` 返回 HTTP 200。
