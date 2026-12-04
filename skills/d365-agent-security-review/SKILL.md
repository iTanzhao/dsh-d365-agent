---
name: d365-agent-security-review
description: "回答谁能看、谁能改什么：用户角色与团队继承、角色权限深度、跨环境角色对比、记录级访问来源、列级安全。适用于权限核对、加人前确认现状、发版前安全差异检查。"
---

# 权限与安全核查

本技能以读为主，授权是最后一步；每次授权后都要回读，确认有效权限真的变了。

## 适用场景

- "为什么这个用户看不到那条记录"、"这个用户到底有哪些权限"。
- 跨环境对比：sit 和 prod 的角色权限是否一致，发版前有没有权限漂移。
- 加人之前先看清现状，避免在已有角色上再叠一堆零散权限。
- 列级安全：某个加密/敏感字段谁能读。

## 前置检查

1. `dv_whoami`：确认身份。读角色与权限需要 `role.admin` 能力（默认关闭）；被拒绝就是该环境的配置页没勾，请用户自己去开，不要绕。
2. 明确对象：用户用 `domainname`（或 GUID）、角色用唯一名、重名角色用 roleid GUID（同名角色会按业务部门重复）。
3. 业务部门层级决定可见范围：权限深度 basic=用户自己、local=业务部门、deep=下级部门、global=全组织。
4. 团队会带来继承权限：只看用户角色会漏掉团队授予。

## 步骤

1. 用户侧：`dv_security` `action=user-roles` `user=<domainname>`，列出直接角色；再 `action=who-has-role` `role=<名|GUID>` 反查某角色下有哪些用户和团队。
2. 角色侧：`dv_security` `action=roles`（可按 `filter` 过滤）→ `action=role-privileges` `role=<名|GUID>`。重点看权限名 + 深度，两者一起才决定能不能改。
3. 跨环境对比：两端各跑一次 `role-privileges`，按权限名对齐，输出三类差异：仅源有、仅目标有、同名但深度不同。结论要落到"这条差异会让谁多做什么"，不要只贴清单。
4. 记录级：`dv_access` `action=check` `entity=<表>` `id=<GUID>` `principalId=<用户或团队 GUID>`，看这个主体对该记录的有效访问及来源（负责人、分享、团队）。
5. 列级：`dv_fieldsecurity` `action=list` → `action=check` `user=<GUID>`，确认某用户对受保护列的实际 read/create/update。列必须先启用字段安全，否则 `grant` 会报 0x8004f508。
6. 真要改：优先 `dv_security` `action=assign-role` 把人加进现成角色，而不是 `add-privileges` 逐条加权限（后者只增不减，容易越权累积）。写操作一律先给计划：谁、哪个角色、加了什么深度，影响面是什么。

## 成功校验

- 复读 `user-roles` / `role-privileges` 确认变更生效；必要时用 `dv_fieldsecurity` `action=check` 复验列级。
- 跨环境对比表里每条差异都有归因（该带过去的没带、历史遗留、故意的环境差异）。
- 明确声明结论的边界：本插件不能以他人身份登录，所以结论是"配置层面可访问"，不等于"实际能打开那条记录"。

## 失败与回滚

- 同名角色或团队 → 返回 ambiguous，改用 GUID 重来。
- 移除角色会让用户立刻失去访问：先确认该角色独有权限没有别的角色兜底，否则先加新角色、再移除旧角色。
- `add-privileges` 只能加不能减到位；要收回请用 `remove-privileges` 精确列出权限名，不要整角色替换。
- 权限变更不进回收站：记下变更前的角色清单与权限快照（贴进回复里），这是唯一的回滚依据。

## 参数

`environment`、用户（domainname 或 GUID）、角色（名或 GUID）、要对比的另一环境、记录 GUID（记录级检查时）、受保护列（列级检查时）、是否允许写（默认只读）。
