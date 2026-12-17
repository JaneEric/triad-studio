import { existsSync } from 'node:fs'
const checks = [
  ['Node.js 24+', +process.versions.node.split('.')[0] >= 24, process.version],
  ['npm ci', existsSync('node_modules/vite/package.json'), '构建依赖'],
  ['调度脚本', ['quota-check','claude-advisor','codex-dispatch','codex-exec-shim','tri-body-telemetry']
    .every(name => existsSync(new URL('../runtime/scripts/' + name + '.mjs',import.meta.url))), 'runtime/scripts']
]
for (const [name, ok, detail] of checks) console.log(ok ? '✓' : '✗', name, detail)
if (checks.some(([,ok]) => !ok)) process.exitCode = 1
else {
  const { discoverClis } = await import('../dist-server/adapters/discover.js')
  const detected = (await discoverClis()).filter(cli => cli.path)
  for (const cli of detected) console.log(cli.name, cli.state, cli.linked ? '已连接' : '未连接')
  if (!detected.length) console.log('未发现 CLI。请安装并登录至少一个工具，或在「设置 → 本地 CLI」指定路径。')
  console.log('检测结果仅供参考。请在工作台确认角色和账号的模型权限。')
}
