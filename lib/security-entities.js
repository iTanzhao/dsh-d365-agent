/**
 * Entities whose writes are security administration, not business data.
 *
 * `dv_write action=create/update/upsert` reaches any entity set the caller
 * names; without this map, `data.write` alone could PATCH `roles`,
 * `fieldpermissions` or `systemusers`, which is exactly the "open the gate for
 * myself" this project refuses. The relationship whitelist in
 * `lib/relationships.js` covers association paths; this covers row writes.
 *
 * The gateway applies the same map to every write path, so a caller that skips
 * the tool layer still gets stopped.
 */

/** Logical name or entity set → capability it additionally requires. */
export const SENSITIVE_ENTITIES = new Map([
  ['systemuser', 'security.write'],
  ['systemusers', 'security.write'],
  ['team', 'security.write'],
  ['teams', 'security.write'],
  ['role', 'security.write'],
  ['roles', 'security.write'],
  ['roleprivileges', 'security.write'],
  ['fieldpermission', 'security.write'],
  ['fieldpermissions', 'security.write'],
  ['fieldsecurityprofile', 'security.write'],
  ['fieldsecurityprofiles', 'security.write'],
  ['businessunit', 'security.write'],
  ['businessunits', 'security.write'],
  ['principalobjectaccess', 'security.write'],
  // Automation and extension records: a plain `data.write` to `workflows`
  // would flip a live process on, and `sdkmessageprocessingsteps` would run
  // code on the next message. Their dedicated tools already check the class;
  // the map makes the gateway enforce the same rule for any caller.
  ['workflow', 'workflow.write'],
  ['workflows', 'workflow.write'],
  ['webresource', 'webresource.write'],
  ['webresources', 'webresource.write'],
  // Solutions and publishers: a plain `data.write` here could swap a managed
  // package or mint a patch, which is `solution.write` territory.
  ['solution', 'solution.write'],
  ['solutions', 'solution.write'],
  ['publisher', 'solution.write'],
  ['publishers', 'solution.write'],
  ['plugintype', 'plugin.write'],
  ['plugintypes', 'plugin.write'],
  ['pluginassembly', 'plugin.write'],
  ['pluginassemblies', 'plugin.write'],
  ['sdkmessageprocessingstep', 'plugin.write'],
  ['sdkmessageprocessingsteps', 'plugin.write'],
  ['sdkmessageprocessingstepimage', 'plugin.write'],
  ['sdkmessageprocessingstepimages', 'plugin.write'],
  ['sdkmessagefilter', 'plugin.write'],
  ['sdkmessagefilters', 'plugin.write'],
])

/** Capability required to write one entity, by logical or set name. */
export function capabilityForEntity(name) {
  return SENSITIVE_ENTITIES.get(String(name ?? '').toLowerCase())
}

/**
 * The same rule for a request path (`roles(…)/…`, `systemusers(...)`).
 * Only writes are matched: reading these tables is still a read.
 * @returns string|undefined
 */
export function capabilityForSecurityPath(path, method = 'GET') {
  if (String(method).toUpperCase() === 'GET') return undefined
  let raw = String(path ?? '')
  try {
    raw = decodeURIComponent(raw)
  } catch {
    // keep raw text if malformed percent-encoding
  }
  const clean = raw.split(/[?#]/)[0].replace(/^\/+/, '').toLowerCase()
  const segments = clean.split('/')
  for (const seg of segments) {
    const head = seg.split('(')[0]
    const cap = SENSITIVE_ENTITIES.get(head)
    if (cap) return cap
  }
  return undefined
}
