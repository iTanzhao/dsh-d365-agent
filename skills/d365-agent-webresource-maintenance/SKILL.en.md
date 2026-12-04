---
name: d365-agent-webresource-maintenance
description: "Safe change and publish flow for web resources: find which forms and command bars use it, back up the old content, write in small steps, publish, then regress. Applies to script/style/HTML edits, rollbacks, pre-publish impact checks."
---

# Web resource change and publish

Covers the web resource itself; form fields and views belong to `d365-agent-field-usage`.

## When to use

- Changing a live JS/CSS/HTML resource — know who uses it first.
- A broken script needs the last working version back.
- Adding a resource to bind to a form event or command bar (the binding itself happens in the UI; this skill owns the content and publish).
- Confirming a resource is not depended on elsewhere before publishing.

## Pre-checks

1. `dv_webresource action=list name=<prefix>/`: confirm the name (`prefix/path/file.js`, slash required after the prefix), type, and whether unpublished local changes exist.
2. `dv_webresource action=get name=<resource> saveTo=<backup path>`: write the current content to disk. This backup is the only rollback basis.
3. Find references: `dv_metadata_read resource=forms entity=<table> select=name,formxml` and search the `Library`/`Handler` nodes. Command bar (ribbon) references are not in forms, and this plug-in cannot read the ribbon diff — confirm via Ribbon Workbench or the solution XML.
4. Gauge blast radius: a shared `common.js` used by many forms is riskier than a single-form script; say which it is.

## Steps

1. Read current state: `action=get` returns decoded text — never edit base64. Note dependency names, globals and version comments.
2. Edit locally. Self-check before writing: syntax errors, external library load order, deprecated `Xrm` API usage.
3. Write: `dv_webresource action=update name=<resource> file=<local path>`. One resource at a time; several resources means several rounds, publishing and verifying each.
4. Publish: `action=publish name=<resource>` — just this one, never an organisation-wide publish.
5. Regress: ask the user to hard-refresh (Ctrl+F5) and open the form or button that uses the resource; check the browser console if needed. This plug-in cannot render the page, so the verification belongs to the user.
6. New resource: `action=create type=js|css|html` + `file`, prefix-compliant name, then `action=publish` immediately — an unpublished resource never loads.

## Verify

- `action=get` returns exactly what you wrote (byte-level), proving the write landed.
- The resource loads as expected with no console errors (user confirms).
- If a shared script changed, spot-check at least two forms that use it.
- The backup file still exists and its path is in your reply.

## Failure and rollback

- Rollback: `action=update` with the backup file, then `action=publish`. This is why step 2 exists.
- White screen or dead button after publishing: roll back to the backup first, debug locally, never iterate on live.
- This plug-in cannot delete or rename a resource. Both break every reference irreversibly and must be done by a person in the solution or UI; say so — do not improvise by creating a new name and emptying the old content.
- Publishing is globally visible (resources are cached per client): state the blast radius and that users must hard-refresh.
- Size and type limits are platform-side; oversized images/files fail. Explain and suggest another carrier.

## Inputs

`environment`, resource name (with prefix), type, local file path, backup path, whether to publish, and the forms to regress afterwards.
