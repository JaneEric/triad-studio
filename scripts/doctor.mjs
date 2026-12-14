import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const agy = join(homedir(), '.local/bin/agy')
const checks = [
  ['Node.js 24+', +process.versions.node.split('.')[0] >= 24, process.version],
  ['npm ci', existsSync('node_modules/vite/package.json'), '构建依赖'],
  ['调度脚本', ['quota-check','claude-advisor','codex-dispatch','codex-exec-shim','tri-body-telemetry']
    .every(name => existsSync(new URL('../runtime/scripts/' + name + '.mjs',import.meta.url))), 'runtime/scripts']
]
for (const [name, bin] of [['agy', process.env.AGY_BIN || (existsSync(agy) ? agy : 'agy')], ['codex', process.env.CODEX_BIN || 'codex']]) {
  const result = spawnSync(bin, ['--version'], { timeout: 5000, encoding: 'utf8' })
  checks.push([name, result.status === 0, result.status === 0 ? (result.stdout || result.stderr).split('\n')[0] : '未找到可用命令，请参阅 docs/install.md'])
}
for (const [name, ok, detail] of checks) console.log(ok ? '✓' : '✗', name, detail)
if (process.platform !== 'darwin') console.log('提示：原生文件夹选择仅支持 macOS，其他平台请尝试手动输入路径。')
console.log('仅检查本地环境。请用 agy models 和 codex login status 确认账户与模型权限。')
if (checks.some(([,ok]) => !ok)) process.exitCode = 1
