# Security Policy

## 报告问题

请不要在公开 issue 中披露安全问题。请使用 GitHub 仓库的 **Security → Advisories → Report a vulnerability** 私密报告，并附上复现步骤、影响范围与建议修复。

## 凭据约定

- 仓库只提交 `.env.example`，任何真实 `.env`、token、数据库密码都不入库；
- `API_TOKEN` 属于自动化身份（owner 权限），泄露后请立即轮换；
- 生产环境请把 API 与数据库限制在 loopback 或内网，通过反向代理 / SSH 隧道访问；
- 部署时使用独立数据库账号，并定期备份。
