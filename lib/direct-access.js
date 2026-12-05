/**
 * Refuse shell/script/web calls that try to reach Dataverse or an Entra token
 * endpoint directly.
 *
 * This is a guard in front of every tool call, not a prompt request: the
 * model's first instinct on a permission error is to try a different door, and
 * the door has to be closed in the executable path, not just described.
 */
const SCRIPT_TOOLS = new Set(['pwsh', 'bash', 'shell', 'exec', 'terminal', 'run_code', 'node', 'python', 'python3'])
const WEB_TOOLS = new Set(['web_fetch', 'web_search'])
const DATAVERSE_OR_ENTRA = /(^|[^a-z0-9.-])([a-z0-9-]+\.)*dynamics\.(com|cn)|([a-z0-9-]+\.)*microsoftdynamics\.us|([a-z0-9-]+\.)*appsplatform\.us|login\.microsoftonline\.com|login\.microsoftonline\.us|login\.chinacloudapi\.cn/i

function stringify(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * Reason string when a call must be refused, otherwise undefined.
 * @param name - tool name.
 * @param args - tool arguments.
 */
export function directAccessReason(name, args) {
  const tool = String(name ?? '').toLowerCase()
  if (!SCRIPT_TOOLS.has(tool) && !WEB_TOOLS.has(tool)) return undefined
  const text = stringify(args)
  if (!DATAVERSE_OR_ENTRA.test(text)) return undefined
  return `Dataverse / Entra 直连被拦截：${name} 不能访问 Dataverse 或登录端点。所有访问必须经 dv_* 工具，由插件网关负责认证、权限与审计。`
}
