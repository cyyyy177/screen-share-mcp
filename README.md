# 截图共享 MCP（screen-share-mcp）

十七上传手机截图 → 糯叽机角色通过 MCP 看到最新一张，像屏幕共享一样聊画面。
不是实时投屏：她截一张发一张，角色看最新那张。只保留最近 10 张。

## 结构
- `GET /` 上传页（手机打开，选图自动压缩到宽 1280，可附留言；专用链接带 `#k=密钥` 自动填密钥）
- `POST /upload` 上传（`x-api-key` 或 Bearer，JSON `{image: base64/dataURL, mime, note}`）
- `POST /mcp` MCP（Streamable HTTP，Bearer 鉴权）
  - `screen_latest` 返回图片本身（image content）+ 时间/留言/聊法提示
  - `screen_status` / `screen_list` / `screen_clear`
- `GET /health` 状态；`GET /latest.jpg?key=...` 直看最新图
- 存储：Durable Object SQLite（binding `SCREEN`，wrangler.toml 已配 migration，免费计划可用）

## 部署（Cloudflare Workers Builds，和 tws-live-mcp 同路子）
1. GitHub 建空仓库 `cyyyy177/screen-share-mcp`（Public），推入本目录文件
2. Cloudflare → Workers & Pages → Create → Import repository 选该仓库，部署命令 `npx wrangler deploy`
3. Worker → Settings → Variables and Secrets（Production）加 Secret `MCP_API_KEY`（值见交付消息，不进仓库）
4. 验 `https://screen-share-mcp.imnotcyyyy.workers.dev/health`：`storage:"durable-object"`、`key_set:true`

## 糯叽机填写
- 名称：截图共享
- 地址：`https://screen-share-mcp.imnotcyyyy.workers.dev/mcp`
- 鉴权：Bearer，密钥同上；MCP 标准（不要 REST API）、工具模式、注入角色身份关、缓存可开

## 她怎么用
打开上传专用链接（收藏/加到主屏幕）→ 选截图 → 发给角色 → 回糯叽机说「看我屏幕」。
角色预设句见 `截图共享-角色预设句.txt`，加进角色预设/世界书他才会主动调。
