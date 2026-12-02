# SmartWMS 整合版验证记录

## 1. 成员实现复验

2026-12-02 在整合分支复跑：

| 实现 | 命令 | 结果 |
| --- | --- | --- |
| 成员一 | `python -m unittest discover -s tests -v` | 23/23 通过 |
| 成员二 | `python -m unittest discover -s tests -t tests -v` | 91/91 通过 |
| 成员三 | `node --test tests/*.test.js` | 36/36 通过 |

## 2. 整合版复跑证据

- 整合版自动化测试：38/38 通过。
- 空库真实 HTTP 启动：通过，健康、首页和静态资源均正常。
- 10 AGV、60 任务、1800 tick：60/60 完成，P95 约 8.58 ms，安全违规 0。
- 30 AGV、60 任务、1800 tick：60/60 完成，P95 约 12.30 ms，安全违规 0。
- 500 个完整 22×16 仓图场景：500/500 成功，2,846/2,846 任务完成，车辆对安全检查 1,145,610 次，无违规；本轮持续运行耗时约 703.2 秒。
- 同条件 25 场景对比：main 基线约 33.8 秒，优化版约 35.7 秒，单批差约 5.6%，未观察到算法级回退。
- 真实 Edge 浏览器：22 组断言通过，完整检查约 18.05 秒，最低 FPS 60。
- 30 分钟墙钟运行：1800.003 秒，174/174 任务完成，安全违规 0。
- 5 分钟文件数据库浏览器运行：44/44 任务完成，最低采样 59 FPS，磁盘快照与内存一致。

证据来源：

```text
evidence/benchmark-results.json
evidence/conflict-scenarios-2026-11-20.json
evidence/soak-results.json
evidence/browser-results.json
evidence/browser-results-disk-sustain-2026-11-20.json
```

## 3. 整合版附加验证

整合版新增：

- `/ready` 就绪检查。
- `HOST` 环境变量支持容器绑定。
- AGV 状态、活动任务、冲突、死锁、恢复和进程运行时长指标。
- Node 24 非 root 镜像。
- Compose 的 Nginx、Prometheus、Grafana 拓扑。

- `/health` 返回 `smartwms-integrated` 1.0.1。
- `/ready` 返回数据库检查 `ok`。
- `/metrics` 返回 10 台 AGV、运行时长和任务/交通指标。
- `/openapi.json` 返回 OpenAPI 3.1 契约。
- SQLite 数据库结构校验、备份、恢复和恢复后校验均通过。
- 旧版事件表迁移、SQL 事件筛选、数据库/回放保留策略均有自动化测试。
