/**
 * The capability gate.
 *
 * Policy lives next to the environments (`<dataDir>/config.json`), not with the
 * tools: removing a tool cannot widen anything, and adding one does not either.
 * Effective value = per-environment override ?? the class default in
 * `capabilities.js`.
 */
import { CAPABILITIES, CAPABILITY_BY_ID } from './capabilities.js'
import { DvError, permissionDenied } from './errors.js'

/**
 * Merge defaults with the per-environment overrides into the exact matrix the
 * settings page and the gateway both read.
 * @param policy - `config.policy` ({ environments: { dev: { 'data.write': true } } }).
 * @param envKey - environment key.
 */
export function effectiveCapabilities(policy, envKey) {
  const overrides = policy?.environments?.[envKey] ?? {}
  return CAPABILITIES.map((capability) => {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, capability.id)
    const granted = hasOverride ? Boolean(overrides[capability.id]) : capability.default
    return {
      id: capability.id,
      label: capability.label,
      group: capability.group,
      granted,
      source: hasOverride ? 'override' : 'default',
    }
  })
}

/**
 * Refuse one capability unless the environment granted it.
 * @param policy - `config.policy`.
 * @param envKey - environment key.
 * @param capabilityId - one of `CAPABILITIES` ids.
 */
export function assertCapability(policy, envKey, capabilityId) {
  const capability = CAPABILITY_BY_ID.get(capabilityId)
  if (!capability) {
    throw new DvError(`未知操作类 ${capabilityId}`, {
      code: 'unknown-capability',
      hint: '操作类清单由代码定义；请使用环境配置页里列出的操作类。',
    })
  }
  const granted = effectiveCapabilities(policy, envKey).find((item) => item.id === capabilityId)?.granted
  if (!granted) {
    throw permissionDenied(
      `环境 ${envKey} 未开启「${capability.label}」，操作已拒绝。`,
      { environment: envKey, capability: capabilityId },
    )
  }
}

/**
 * Return a policy with one capability changed, without mutating the input.
 * @param policy - current `config.policy`.
 * @param envKey - environment key.
 * @param capabilityId - capability to set.
 * @param enabled - desired value.
 */
export function setCapability(policy, envKey, capabilityId, enabled) {
  if (!CAPABILITY_BY_ID.has(capabilityId)) {
    throw new DvError(`未知操作类 ${capabilityId}`, { code: 'unknown-capability' })
  }
  const next = structuredClone(policy ?? {})
  next.environments ??= {}
  next.environments[envKey] ??= {}
  next.environments[envKey][capabilityId] = Boolean(enabled)
  return next
}

/** Human-readable matrix rows, used by `dv_env action=permissions`. */
export function describeMatrix(policy, envKey) {
  return effectiveCapabilities(policy, envKey).map((item) => ({
    class: item.id,
    label: item.label,
    group: item.group,
    granted: item.granted,
    source: item.source,
  }))
}
