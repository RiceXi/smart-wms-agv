# SmartWMS 整合版运维手册

## 1. 本地启动

```powershell
cd merged-release
node src/server.js
```

检查：

```powershell
Invoke-RestMethod http://127.0.0.1:3033/health
Invoke-RestMethod http://127.0.0.1:3033/ready
Invoke-WebRequest http://127.0.0.1:3033/metrics
```

## 2. 容器拓扑

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f app gateway
```

入口：

- SmartWMS: `http://127.0.0.1:8080`
- Prometheus: `http://127.0.0.1:9090`
- Grafana: `http://127.0.0.1:3000`

## 3. 数据备份

先停止 Node 服务，再执行：

```powershell
python scripts\database.py backup --db runtime\wms-member3.db --output backups\wms-backup.sqlite
```

校验：

```powershell
python scripts\database.py verify --db backups\wms-backup.sqlite
```

## 4. 数据恢复

```powershell
python scripts\database.py restore --db runtime\wms-member3.db --input backups\wms-backup.sqlite --force
```

恢复后重新启动服务并检查 `/ready`、最近事件和回放帧。

事件和回放默认保留策略：

```text
WMS_EVENT_RETENTION_TICKS=100000
WMS_REPLAY_RETENTION_FRAMES=10000
```

调整后重启服务。保留策略每 100 个 tick 执行一次。

## 5. 验证命令

```powershell
npm test
npm run benchmark
npm run conflict-scenarios
npm run browser-test
npm run soak
```

`conflict-scenarios` 和 `soak` 默认耗时较长，发布前执行。调试时可缩小场景数或秒数，但缩小结果不能替代正式验收。

## 6. 故障排查

### 服务无法启动

- 检查 `PORT` 是否被占用。
- 检查 `WMS_DB` 所在目录是否可写。
- 如提示数据库锁，确认没有另一个 Node 实例使用同一数据库。

### `/ready` 失败

- 检查数据库路径和进程锁。
- 查看容器日志或本地控制台错误。

### 页面无实时更新

- 检查 `/api/stream`。
- 确认 Nginx 对 SSE 关闭代理缓冲。
- 检查浏览器控制台和网络连接。

### Grafana 无数据

- 检查 Prometheus Targets。
- 确认 `app:3033/metrics` 可访问。
- 检查 `deploy/prometheus/prometheus.yml`。
- 检查数据库体积、错误率和持久化耗时面板。

## 7. 发布流程

1. 运行 `npm test`。
2. 运行正式 500 场景和 30 分钟 soak。
3. 运行浏览器测试。
4. 构建 Docker 镜像。
5. 校验 Compose 和 Prometheus 配置。
6. 启动新版本并检查 `/ready`。
7. 保留上一版本数据库备份。
