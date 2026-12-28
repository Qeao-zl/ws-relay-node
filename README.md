# railway-node

Node.js 网页应用：VLESS over WebSocket 节点 + 订阅端点。

## 端点

- `GET /` — 返回纯文本 `ok`（健康检查）
- `GET /sub` — 返回 base64 编码的订阅内容（两条 `vless://` 链接，换行拼接后整体 base64）
- `WS /ws` — VLESS over WebSocket 服务端（TCP 转发，支持 IPv4 / 域名 / IPv6 目标）

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 监听端口（Railway 会自动注入） |
| `UUID` | 代码内固定值 | VLESS 客户端 UUID，服务端校验与订阅链接共用 |
| `NODE_US_HOST` | `us.example.com` | 美国加利福尼亚机房服务的公开域名（写入 /sub） |
| `NODE_SG_HOST` | `sg.example.com` | 新加坡机房服务的公开域名（写入 /sub） |

## 部署（Railway）

1. 把本仓库推到 GitHub 公开仓库。
2. Railway 新建项目，从 GitHub 仓库部署两个服务：
   - 服务 A 区域选 US West（美国加利福尼亚）
   - 服务 B 区域选 Southeast Asia（新加坡）
3. 每个服务生成公开域名，目标端口填应用监听端口（`PORT`，默认 8080）。
4. 拿到两个域名后，在两个服务上都设置环境变量 `NODE_US_HOST` / `NODE_SG_HOST` 为对应域名（可先部署一版占位，域名出来后改变量触发重新部署）。
5. 订阅地址：`https://<任一服务域名>/sub`，导入客户端即可得到两个节点。

订阅链接格式：`vless://<UUID>@<host>:443?encryption=none&security=tls&type=ws&host=<host>&path=/ws&sni=<host>#<备注>`

## 本地运行

```bash
npm install
npm start
curl http://localhost:8080/
curl http://localhost:8080/sub | base64 -d
```
