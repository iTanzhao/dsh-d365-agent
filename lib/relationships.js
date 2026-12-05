/**
 * Relationship names whose writes change who can do what.
 *
 * `dv_write action=associate` can link any two rows through any N:N
 * relationship, and some of those links *are* security administration:
 * putting a user in a role, a role on a team, a field-security profile on a
 * principal, a user on a team that already holds roles. Those must not be
 * reachable with `data.write` simply because the request is expressed as an
 * association.
 *
 * The map lives here so the tool (clear error before building the request) and
 * the gateway (the backstop for any other caller) agree on one list.
 */

/** Navigation property → capability it additionally requires. */
export const SENSITIVE_RELATIONSHIPS = new Map([
  ['systemuserroles_association', 'security.write'],
  ['teamroles_association', 'security.write'],
  ['systemuserprofiles_association', 'security.write'],
  ['teamprofiles_association', 'security.write'],
  ['teammembership_association', 'security.write'],
])

/**
 * The capability an association relationship needs, or undefined for ordinary
 * business relationships.
 * @param relationship - navigation property name (systemuserroles_association).
 * @returns string|undefined
 */
export function capabilityForRelationship(relationship) {
  let text = String(relationship ?? '')
  try {
    text = decodeURIComponent(text)
  } catch {
    // keep raw text if malformed percent-encoding
  }
  return SENSITIVE_RELATIONSHIPS.get(text.toLowerCase())
}

/**
 * The same rule, matched against a request path, for the gateway backstop.
 * Only writes are matched: reading an association is a read.
 * @param path - request path inside the service root.
 * @param method - HTTP method.
 * @returns string|undefined
 */
export function capabilityForWritePath(path, method = 'GET') {
  if (String(method).toUpperCase() === 'GET') return undefined
  let text = String(path ?? '')
  try {
    text = decodeURIComponent(text)
  } catch {
    // keep raw text if malformed percent-encoding
  }
  text = text.toLowerCase()
  for (const [relationship, capability] of SENSITIVE_RELATIONSHIPS) {
    if (text.includes(relationship)) return capability
  }
  return undefined
}
