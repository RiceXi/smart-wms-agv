# SmartWMS 整合版

SmartWMS 是软工导论课程中三名成员独立实现后的整合版本。运行核心选择成员三的 Node.js 实现，原因是该版本已完成 30 AGV、500 个完整仓图冲突场景和 30 分钟墙钟持续运行验证。成员一提供容器化、监控、备份恢复和运维基础层；成员二提供任务评分、抢占总预约、结构化管理接口等设计参考。

## 功能范围

- SKU、库位、库存批次、有效期、FIFO/FEFO 和库存流水。
- 多明细出库订单、原子库存预占、幂等释放和订单状态机。
- 任务优先级、取消、故障重派和终态约束。
- 时空 A*、等待动作、格点预约、有向边预约和反向边冲突检查。
- tick 仿真、暂停、单步、1/4/8 倍速度、固定 seed 和真实回放。
- 临时封路、局部重规划、充电排队、故障与离线恢复。
- Canvas 实时地图、路径、轨迹、告警、事件分页、趋势和利用率。
- SQLite 持久化、进程锁、事件历史、回放帧和跨进程恢复。
- SQL 级事件筛选/分页、事件与回放保留策略。
- REST、JSON-RPC over HTTP、SSE 和 Prometheus 指标。
- Nginx、Docker Compose、Prometheus、Grafana 和 GitHub Actions。

## 运行环境

- Node.js 24 或更高版本。
- 无第三方 npm 运行时依赖。
- 默认数据文件：`runtime/wms-member3.db`。

## 本地运行

```powershell
cd merged-release
node src/server.js
```

访问：

```text
http://127.0.0.1:3033
```

支持环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址；容器内使用 `0.0.0.0` |
| `PORT` | `3033` | HTTP 端口 |
| `WMS_DB` | `runtime/wms-member3.db` | SQLite 文件 |
| `WMS_EVENT_RETENTION_TICKS` | `100000` | 事件保留 tick 数 |
| `WMS_REPLAY_RETENTION_FRAMES` | `10000` | 回放帧保留数量 |

健康与就绪检查：

```text
GET /health
GET /ready
GET /metrics
```

## 容器部署

```powershell
cd merged-release
docker compose up --build -d
```

服务入口：

| 服务 | 地址 |
| --- | --- |
| SmartWMS | `http://127.0.0.1:8080` |
| Prometheus | `http://127.0.0.1:9090` |
| Grafana | `http://127.0.0.1:3000` |

Grafana 默认账号 `admin`，默认密码 `smartwms`。共享环境应通过 `GRAFANA_ADMIN_USER` 和 `GRAFANA_ADMIN_PASSWORD` 覆盖。

## 测试

完整自动化验收：

```powershell
npm test
```

当前整合核心包含 38 项测试，覆盖订单、库存、任务状态、路径预约、冲突、死锁、封路、充电、统计、回放、SQL 事件分页、旧数据库迁移和跨进程恢复。

性能与稳定性脚本：

```powershell
npm run benchmark
npm run conflict-scenarios
npm run browser-test
npm run soak
```

其中 `conflict-scenarios` 默认运行 500 个完整仓图场景，`soak` 默认运行 30 分钟。正式结果和运行条件见成员三原始证据及 [验证记录](docs/verification.md)。

## 数据备份与恢复

停止服务后可使用通用 SQLite 备份脚本：

```powershell
python scripts\database.py backup --db runtime\wms-member3.db --output backups\wms-backup.sqlite
```

恢复：

```powershell
python scripts\database.py restore --db runtime\wms-member3.db --input backups\wms-backup.sqlite --force
```

恢复前必须停止 Node 服务并确认进程锁已释放。

## 接口

- 详细业务接口见 [API.md](API.md)。
- 机器可读 OpenAPI 见 [openapi.json](openapi.json)，运行中访问 `/openapi.json`。
- 调度和一致性设计见 [DESIGN.md](DESIGN.md)。
- 系统架构见 [docs/architecture.md](docs/architecture.md)。
- 部署和运维见 [docs/operations.md](docs/operations.md)。

## 已知限制

- 单进程、单 SQLite 写入者，不支持多实例共享同一个数据库。
- 事件和回放帧未压缩，长期运行会增加数据库体积。
- 时空搜索有界，不保证任意地图和任意交通状态下全局最优。
- 30 分钟持续测试使用内存 SQLite 并关闭回放；另有 5 分钟文件数据库浏览器测试，但不等于 30 分钟磁盘和浏览器同时持续运行。
- 没有真实 AGV、PLC、ROS/MQTT 硬件接入。
- 没有账号权限体系；公网部署前必须增加 TLS、认证、限流和审计。
