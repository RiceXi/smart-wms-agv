# SmartWMS 整合系统架构

## 1. 选型结论

整合运行核心采用成员三的 Node.js 实现。该版本在三份个人实现中具备最完整的规模与稳定性证据：10/30 AGV 批量任务完成、500 个完整仓图冲突场景、30 分钟墙钟持续运行、真实 Edge 浏览器检查以及文件数据库持续运行实验。

成员一的系统基础层继续复用：

- Nginx 边缘代理和 SSE 参数。
- Prometheus 指标抓取。
- Grafana 预置运营面板。
- SQLite 备份恢复脚本。
- Docker Compose 和 GitHub Actions。

成员二的设计被作为对照依据，包括调度评分四因子、严格优先级抢占、纯算法模块边界和结构化场景回归。

## 2. 运行组件

| 组件 | 职责 |
| --- | --- |
| 浏览器控制台 | Canvas 地图、任务车辆详情、事件查询、统计和回放 |
| Node HTTP 服务 | REST、JSON-RPC、SSE、静态资源和指标 |
| Engine | WMS 状态、调度、tick 仿真、冲突、死锁、充电和统计 |
| Planner | 时空 A*、等待动作、格点与有向边原子预约 |
| Map Engine | 网格节点、边、障碍、路径连续性和地图版本 |
| SQLite Store | 业务快照、完整事件、回放帧、事务和进程锁 |
| Nginx | 统一入口、安全响应头、SSE 反向代理 |
| Prometheus | 每 5 秒抓取 `/metrics` |
| Grafana | 业务与交通控制面板 |

## 3. 数据流

```text
创建订单
  -> 原子预占库存
  -> 释放订单生成任务
  -> 调度评分选择 AGV
  -> 时空 A*
  -> 预约格点和有向边
  -> tick 仿真
  -> 装卸确认
  -> 扣减库存并完成订单
```

运行中如发生封路、故障、充电或等待图成环，系统只修改受影响的计划和状态。所有业务状态与事件由 Engine 写入，浏览器不得直接改变业务事实。

## 4. 一致性设计

- 地图版本不可原地修改，封路和解封生成新版本。
- 预约批量申请必须原子成功，失败不保留部分键。
- 同一 tick 的格点和反向边冲突都被拒绝。
- 任务状态只由调度和仿真推进，终态不能复活。
- SQLite 事务同时保存业务快照、事件和回放帧。
- 事件查询在 SQLite 中完成筛选和分页，不再全量加载后过滤。
- 事件表和回放表按配置的 tick/帧数执行保留策略。
- 数据库文件带进程锁，同一文件只允许一个服务实例写入。

## 5. 可观测性

整合服务提供：

- `wms_up`
- `wms_process_uptime_seconds`
- `wms_tick`
- `wms_agvs`
- `wms_tasks_active`
- `wms_tasks_completed`
- `wms_agvs_idle`
- `wms_agvs_charging`
- `wms_agvs_fault`
- `wms_conflicts`
- `wms_deadlocks`
- `wms_recoveries`
- `wms_http_requests_total`
- `wms_http_errors_total`
- `wms_http_request_duration_ms_sum`
- `wms_http_request_duration_ms_count`
- `wms_events_stored`
- `wms_replay_frames_stored`
- `wms_database_size_bytes`
- `wms_persistence_duration_ms`

## 6. 安全边界

- Nginx 添加 `X-Content-Type-Options`、`X-Frame-Options` 和 `Referrer-Policy`。
- 应用请求体上限为 1 MB。
- 容器使用非 root 用户和 `no-new-privileges`。
- 当前系统没有账号认证和 TLS，仅适合本机或受控内网演示。
