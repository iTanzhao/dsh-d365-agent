/**
 * `dv_translate` — read and write localized display names.
 *
 * The Web API does not expose `ExportTranslation` / `ImportTranslation` or the
 * `localizedlabels` table, so the only supported path is the metadata itself:
 * `DisplayName.LocalizedLabels` is read and written per language, then the
 * table is published. A zip export/import still has to go through the maker
 * portal.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, json } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['get', 'set']
const TYPE_CAST = {
  String: 'StringAttributeMetadata',
  Memo: 'MemoAttributeMetadata',
  Integer: 'IntegerAttributeMetadata',
  BigInt: 'BigIntAttributeMetadata',
  Decimal: 'DecimalAttributeMetadata',
  Double: 'DoubleAttributeMetadata',
  Money: 'MoneyAttributeMetadata',
  DateTime: 'DateTimeAttributeMetadata',
  Boolean: 'BooleanAttributeMetadata',
  Picklist: 'PicklistAttributeMetadata',
  State: 'StateAttributeMetadata',
  Status: 'StatusAttributeMetadata',
  MultiSelectPicklist: 'MultiSelectPicklistAttributeMetadata',
  Lookup: 'LookupAttributeMetadata',
  Owner: 'OwnerAttributeMetadata',
  Customer: 'CustomerAttributeMetadata',
  Uniqueidentifier: 'UniqueIdentifierAttributeMetadata',
  Image: 'ImageAttributeMetadata',
  File: 'FileAttributeMetadata',
}

function attributePath(entity, column) {
  return `EntityDefinitions(LogicalName='${assertEntityName(entity)}')/Attributes(LogicalName='${assertEntityName(column)}')`
}

function labelsOf(displayName) {
  return (displayName?.LocalizedLabels ?? []).map((l) => ({
    language: l.LanguageCode,
    label: l.Label,
    managed: l.IsManaged ?? false,
  }))
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_translate',
    description:
      'Read or set a localized display name (table or column) per language, then publish. '
      + 'The Web API has no translation zip import/export: this tool edits metadata labels directly. '
      + 'Needs `metadata.read` to read, `metadata.write` (+ `solution.write` to publish) to set.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'get / set.' },
        entity: { type: 'string', description: 'Table logical name.' },
        column: { type: 'string', description: 'Column logical name; omit for the table display name.' },
        language: { type: 'integer', description: 'For set: LCID, e.g. 1033 (en-US), 2052 (zh-CN).' },
        label: { type: 'string', description: 'For set: the label in that language.' },
        publish: { type: 'boolean', description: 'For set: publish after writing (default true).' },
        environment: { type: 'string', description: 'Environment key; the default is used when omitted.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string' } },
      },
      render(_args, value) {
        return [{ type: 'text', text: value?.text ?? '' }]
      },
    },
    async execute(args, exec) {
      const { key, env } = await runtime.findEnv(args)
      const config = await runtime.cfg()
      const signal = exec?.signal
      const entity = assertEntityName(args.entity)
      const path = args.column ? attributePath(entity, args.column) : `EntityDefinitions(LogicalName='${entity}')`
      const what = args.column ? `${entity}.${args.column}` : entity

      if (args.action === 'get') {
        assertCapability(config.policy, key, 'metadata.read')
        const response = await runtime.gateway.request(key, env, {
          path,
          query: { $select: 'DisplayName' },
          capability: 'metadata.read',
          signal,
          tool: 'dv_translate',
        })
        const labels = labelsOf(response.data?.DisplayName)
        if (labels.length === 0) {
          return textOut(`${what} 没有任何本地化标签（可能只有基础语言，且尚未发布）。`)
        }
        return textOut(
          `${what} 的显示名：\n${labels.map((l) => `  ${l.language}: ${l.label}${l.managed ? '（托管）' : ''}`).join('\n')}`,
        )
      }

      // set
      if (args.language === undefined || args.label === undefined) {
        throw new DvError('set 需要 language 与 label。', { code: 'bad-args', hint: '例如 language=1033 label="Customer".' })
      }
      assertCapability(config.policy, key, 'metadata.write')
      const language = Number(args.language)
      if (!Number.isInteger(language) || language <= 0) {
        throw new DvError('language 必须是 LCID 整数。', { code: 'bad-args', hint: '例如 1033 en-US、2052 zh-CN。' })
      }

      const [current, typeRow] = await Promise.all([
        runtime.gateway.request(key, env, {
          path,
          query: { $select: 'DisplayName' },
          capability: 'metadata.read',
          signal,
          tool: 'dv_translate',
        }),
        args.column
          ? runtime.gateway.request(key, env, {
            path,
            query: { $select: 'AttributeType' },
            capability: 'metadata.read',
            signal,
            tool: 'dv_translate',
          })
          : Promise.resolve(null),
      ])
      const labels = labelsOf(current.data?.DisplayName)
      const next = labels.filter((l) => l.language !== language)
      next.push({ language, label: String(args.label), managed: false })

      let cast
      if (args.column) {
        const attributeType = String(typeRow?.data?.AttributeType ?? '')
        cast = TYPE_CAST[attributeType]
        if (!cast) {
          throw new DvError(`不支持的类型：${attributeType || '（未知）'}`, {
            code: 'bad-args',
            hint: '该工具只覆盖常见 Column 类型；其他类型请到 maker portal 改。',
          })
        }
      } else {
        cast = 'EntityMetadata'
      }

      const body = {
        '@odata.type': `#Microsoft.Dynamics.CRM.${cast}`,
        DisplayName: {
          LocalizedLabels: next.map((l) => ({ Label: l.label, LanguageCode: l.language })),
          UserLocalizedLabel: null,
        },
      }

      // Same for translation: publish is a separate grant; a late denial would
      // leave the label written but invisible to users.
      if (args.publish !== false) assertCapability(config.policy, key, 'solution.write')
      const confirmed = await runtime.confirm(ctx, exec, {
        header: '修改本地化标签',
        question: `把 ${what} 在 ${language} 的显示名改为「${args.label}」？`,
        detail: `环境: ${key}（${env.url}）\n`
          + `现有标签: ${labels.map((l) => `${l.language}=${l.label}`).join(', ') || '（无）'}\n`
          + (args.publish === false ? '本次不发布，界面暂时看不到变化。' : '写入后会发布这张表。'),
        exec,
      })
      if (!confirmed) return textOut('已取消。')

      await runtime.gateway.request(key, env, {
        method: 'PUT',
        path,
        body,
        capability: 'metadata.write',
        signal,
        tool: 'dv_translate',
      }).catch((error) => {
        const message = String(error?.message ?? '')
        if (message.includes('is not a valid language')) {
          throw new DvError(error.message, {
            code: 'dataverse-error',
            hint: '这个组织没有启用该语言：管理员在「设置 → 语言」里启用后，标签才能写入。',
          })
        }
        throw error
      })

      let published = false
      if (args.publish !== false) {
        assertCapability(config.policy, key, 'solution.write')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'PublishXml',
          body: { ParameterXml: `<importexportxml><entities><entity>${entity}</entity></entities></importexportxml>` },
          capability: 'solution.write',
          signal,
          tool: 'dv_translate',
        })
        published = true
      }

      return textOut(`已更新 ${what} 的 ${language} 标签：${args.label}${published ? '，并已发布' : ''}。`)
    },
  })
}
