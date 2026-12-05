/**
 * `dv_duplicate` — duplicate rules, duplicate lookup and merge.
 *
 * Three jobs, one primitive:
 *
 *   rules   — which duplicate detection rules the org has and what they match
 *             (rules are the org's definition of "duplicate"; without reading
 *             them, "this looks duplicated" is just an opinion).
 *   check   — run the platform's own matching engine: `RetrieveDuplicates` is a
 *             function whose `BusinessEntity` parameter is a *record payload*,
 *             not an id. Passing an id therefore says nothing about matching
 *             columns, and passing a whole read row is rejected the moment it
 *             contains an entity reference (`CRM do not support direct update of
 *             Entity Reference properties`). So `values` is the honest input.
 *   merge   — the `Merge` action: target survives, subordinate is deactivated
 *             (`merged=true`, `statecode=1`) and keeps existing as an audit
 *             trail; children move to the target. Merge only exists for account
 *             and contact, and it cannot be undone, so it confirms first.
 *
 * The function needs `PagingInfo` (the service rejects a call without it:
 * "Required field 'PagingInfo' is missing") and complex parameters must travel
 * as `@pN` aliases in the URL — both learned by probing, both encoded below.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertRecordKey, json, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['rules', 'check', 'merge']
const MERGEABLE = ['account', 'contact']

const RULE_STATES = { 0: '草稿', 1: '已发布', 2: '已停止' }

function typeOf(entity) {
  return `Microsoft.Dynamics.CRM.${entity}`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_duplicate',
    description:
      'Duplicate detection and merge: list the org\'s duplicate rules (`rules`), ask the platform whether a record '
      + 'payload matches existing records (`check` with `values`), or merge two account/contact records (`merge`: '
      + 'target survives, subordinate is deactivated and kept). check/rules need `data.read`; merge needs `data.write` '
      + 'and always confirms. To check one existing record, read its matching columns with dv_query first and pass them '
      + 'as `values`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'rules | check | merge.' },
        entity: { type: 'string', description: 'Table logical name, e.g. account (required for check/merge).' },
        values: {
          type: 'object',
          additionalProperties: true,
          description: 'For check: column values to match, e.g. { "name": "Contoso", "emailaddress1": "a@b.c" }.',
        },
        top: { type: 'integer', description: 'For check: max duplicates to return (default 10, max 50).' },
        ruleId: { type: 'string', description: 'For rules: show one rule with its conditions.' },
        target: { type: 'string', description: 'For merge: GUID of the record that survives.' },
        subordinate: { type: 'string', description: 'For merge: GUID of the record merged into the target.' },
        updateContent: {
          type: 'object',
          additionalProperties: true,
          description: 'For merge: optional column values to set on the target while merging.',
        },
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
      const signal = exec?.signal

      if (args.action === 'rules') {
        if (args.ruleId) {
          const id = assertRecordKey(args.ruleId)
          const rule = await runtime.gateway.request(key, env, {
            path: `duplicaterules(${id})`,
            capability: 'data.read',
            signal,
            tool: 'dv_duplicate',
          })
          const conditions = await runtime.gateway.request(key, env, {
            path: 'duplicateruleconditions',
            query: {
              $filter: `_duplicateruleid_value eq ${id}`,
              $select: 'attributename,operatorcode',
            },
            capability: 'data.read',
            signal,
            tool: 'dv_duplicate',
          })
          return textOut([
            `重复检测规则 ${id}`,
            json(rule.data ?? {}, 2000),
            `\n条件：`,
            json((conditions.data?.value ?? []).map((row) => ({ ...row })), 2000),
          ].join('\n'))
        }

        const response = await runtime.gateway.request(key, env, {
          path: 'duplicaterules',
          query: {
            $select: 'duplicateruleid,name,baseentityname,statecode,statuscode,description',
            ...(args.entity ? { $filter: `baseentityname eq '${assertEntityName(args.entity)}'` } : {}),
            $orderby: 'name',
          },
          capability: 'data.read',
          signal,
          tool: 'dv_duplicate',
        })
        const rules = (response.data?.value ?? []).map((row) => ({
          id: row.duplicateruleid,
          name: row.name,
          entity: row.baseentityname,
          state: RULE_STATES[row.statecode] ?? row.statecode,
        }))
        if (rules.length === 0) {
          return textOut(`环境 ${key}：没有${args.entity ? `针对 ${args.entity} 的` : ''}重复检测规则。没有规则时 check 永远返回空——先让人在管理界面建规则。`)
        }
        return textOut([
          `环境 ${key}：${rules.length} 条重复检测规则`,
          table(rules, [
            { key: 'name', label: '规则' },
            { key: 'entity', label: '表' },
            { key: 'state', label: '状态' },
            { key: 'id', label: 'id' },
          ]),
          '\n用 ruleId 看条件；check 用 values 跑命中；merge 只能用于 account/contact。',
        ].join('\n'))
      }

      if (args.action === 'check') {
        if (!args.entity) throw new DvError('check 需要 entity。', { code: 'bad-args', hint: '例如 entity=account。' })
        if (!args.values || typeof args.values !== 'object' || Object.keys(args.values).length === 0) {
          throw new DvError('check 需要 values（列值），不接受 id。', {
            code: 'bad-args',
            hint: 'RetrieveDuplicates 匹配的是「记录数据」：先用 dv_query 读出要查的列，例如 values={"name":"Contoso","emailaddress1":"a@b.c"}。',
          })
        }
        const entity = String(args.entity).toLowerCase()
        const top = Math.min(Math.max(Number(args.top) || 10, 1), 50)
        const businessEntity = { '@odata.type': typeOf(entity), ...args.values }
        const pagingInfo = { '@odata.type': 'Microsoft.Dynamics.CRM.PagingInfo', Count: top, PageNumber: 1 }
        const response = await runtime.gateway.request(key, env, {
          path: 'RetrieveDuplicates',
          query: {
            BusinessEntity: `@businessEntity`,
            MatchingEntityName: `'${entity}'`,
            PagingInfo: `@pagingInfo`,
            '@businessEntity': JSON.stringify(businessEntity),
            '@pagingInfo': JSON.stringify(pagingInfo),
          },
          capability: 'data.read',
          signal,
          tool: 'dv_duplicate',
        })
        const matches = response.data?.value ?? []
        if (matches.length === 0) {
          return textOut(`没有命中重复（${entity}）。规则只覆盖它定义的列，没命中不等于没有重复。`)
        }
        const rows = matches.map((row) => ({
          id: row.accountid ?? row.contactid ?? Object.entries(row).find(([k]) => /^[a-z]+id$/.test(k) && typeof row[k] === 'string')?.[1] ?? '',
          name: row.name ?? row.fullname ?? '(未命名)',
          merged: row.merged === true ? '已合并' : '',
        }))
        return textOut([
          `命中 ${matches.length} 条重复（${entity}）：`,
          table(rows, [
            { key: 'name', label: '名称' },
            { key: 'merged', label: '标记' },
            { key: 'id', label: 'id' },
          ]),
          '\n要合并用 merge（目标保留、从属停用），合并不是删除。',
        ].join('\n'))
      }

      if (args.action === 'merge') {
        const entity = String(args.entity ?? '').toLowerCase()
        if (!MERGEABLE.includes(entity)) {
          throw new DvError(`Merge 只支持 ${MERGEABLE.join(' / ')}。`, { code: 'bad-args', hint: '其他表没有对应的 Merge 动作。' })
        }
        const targetId = assertRecordKey(args.target)
        const subordinateId = assertRecordKey(args.subordinate)
        if (targetId === subordinateId) {
          throw new DvError('目标与从属不能是同一条记录。', { code: 'bad-args' })
        }
        const primaryField = entity === 'contact' ? 'fullname' : 'name'
        const [targetRow, subordinateRow] = await Promise.all([
          runtime.gateway.request(key, env, {
            path: `${entity === 'account' ? 'accounts' : 'contacts'}(${targetId})`,
            query: { $select: primaryField },
            capability: 'data.read',
            signal,
            tool: 'dv_duplicate',
          }),
          runtime.gateway.request(key, env, {
            path: `${entity === 'account' ? 'accounts' : 'contacts'}(${subordinateId})`,
            query: { $select: primaryField },
            capability: 'data.read',
            signal,
            tool: 'dv_duplicate',
          }),
        ])
        const targetName = targetRow.data?.[primaryField] ?? targetId
        const subordinateName = subordinateRow.data?.[primaryField] ?? subordinateId
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `合并${entity === 'account' ? '客户' : '联系人'}：${targetName}`,
          question: `把「${subordinateName}」合并进「${targetName}」？`,
          detail: [
            `环境：${key}（${env.url}）`,
            `目标（保留）：${targetName}`,
            `从属（停用并保留为合并记录）：${subordinateName}`,
            args.updateContent ? `同时写入目标：${JSON.stringify(args.updateContent)}` : '',
            '',
            'Merge 不可撤销：从属记录 statecode 变为 1（merged=true），子记录会移到目标。',
          ].filter(Boolean).join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消本次操作。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'Merge',
          body: {
            Target: { '@odata.type': typeOf(entity), [`${entity}id`]: targetId },
            Subordinate: { '@odata.type': typeOf(entity), [`${entity}id`]: subordinateId },
            ...(args.updateContent ? { UpdateContent: { '@odata.type': typeOf(entity), ...args.updateContent } } : {}),
            PerformParentingChecks: false,
          },
          capability: 'data.write',
          signal,
          tool: 'dv_duplicate',
        })
        const after = await runtime.gateway.request(key, env, {
          path: `${entity === 'account' ? 'accounts' : 'contacts'}(${subordinateId})`,
          query: { $select: 'statecode,merged' },
          capability: 'data.read',
          signal,
          tool: 'dv_duplicate',
        })
        return textOut([
          `已合并：从属 ${subordinateId} → 目标 ${targetId}。`,
          `从属当前状态：statecode=${after.data?.statecode ?? '?'}，merged=${after.data?.merged ?? '?'}（预期 1 / true）。`,
          '需要彻底清掉从属记录的话，再用 dv_delete 单独删。',
        ].join('\n'))
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
    },
  })
}
