# 交互式 Run 的 Skill 与 MCP 热插拔验收

2026-11-30。使用独立 service home、Pi 1.7.0、真实模型 `deepseek/deepseek-flash` 和一个本地 stdio MCP echo server。Run 启动时的 Skill 与 MCP 选择均为空。每次更改都在 Run 等待输入时提交，随后发给模型的请求用相同措辞询问当前报告。

| 当前选择 | 模型回复与独立观测 |
| --- | --- |
| 挂载 `report-amber` 与 echo server | 模型返回 Skill 中的 `AMBER-F61K`。服务端日志记录了一次带这个值的工具调用。 |
| 卸载 amber，挂载 `report-jade`，卸载 echo server | 模型返回 `JADE-G73P`，指出当前没有 echo 工具。这次请求没有产生 MCP 调用。 |
| 卸载 jade | 模型回复 `NO ACTIVE SKILL`。历史里的两份指导仍然存在。 |

六项挂载或卸载操作均得到 worker 确认。三次报告沿用 Run `599a5065-b67c-456b-9fd3-609855eea9fa` 和 Pi session `01a22b88-0344-71e9-896c-22db04729cc9`。验收脚本核对了回复、session ID、持久变更记录，以及 echo 进程的调用与关闭日志，随后停止了隔离服务。

回归测试另用真实 Pi 和确定性本地 provider 检查模型请求的工具定义、旧指导的保留、direct/codemode/deferred 三条路径的撤销、其余连接的连续性、失败回滚、忙时拒绝和服务重启后的历史。以上实测使用本地测试 MCP server。
