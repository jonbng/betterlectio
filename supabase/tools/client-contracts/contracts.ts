// The committed contract format (supabase/tests/client-contracts.json), its
// validation, and the pgTAP renderer. Pure: shared by extract.ts (Bun) and the
// Deno test, which checks that client_contracts.test.sql is exactly what this
// renderer makes from the JSON.

import type { TableOp } from "./parse.ts"

export type Client = "extension" | "ios" | "android"
export const CLIENTS: Client[] = ["android", "extension", "ios"]

export interface Contract {
  client: Client
  ref: string
  kind: "rpc" | "function" | "table"
  name: string
  /** rpc: union of argument names over all calls */
  args?: string[]
  /** rpc: every distinct argument-name set one call sends */
  calls?: string[][]
  /** function: request fields (JSON body keys, form fields or query parameters) */
  fields?: string[]
  /** table: columns read, filtered on or written (`rel.col` = column of an embedded table) */
  columns?: string[]
  /** table: what the client does with it */
  ops?: TableOp[]
  /** names come (partly) from curated.json, not from the source */
  curated?: true
  /** at least one call could not be resolved and nothing is curated for it */
  unresolved?: true
  /** files that make these calls, at that ref */
  sources: string[]
}

/** Where every ref lives and why it is scanned. Order = order in the JSON. */
export interface RefSpec {
  client: Client
  ref: string
  note: string
}

export const REFS: RefSpec[] = [
  { client: "android", ref: "f7b3a2c", note: "1.0.7 candidate" },
  { client: "android", ref: "5b151ef", note: "1.0.7 candidate" },
  { client: "android", ref: "9e4a9a2", note: "1.0.8" },
  { client: "android", ref: "origin/main", note: "next Android release" },
  { client: "extension", ref: "v0.0.41", note: "Safari web extension bundled in iOS e9d692f (manifest 0.0.41)" },
  { client: "extension", ref: "v0.0.49", note: "store release; also bundled in iOS 356cbbf" },
  { client: "extension", ref: "v0.0.50", note: "store release; also bundled in iOS release/ios-next" },
  { client: "extension", ref: "origin/release/0.0.51", note: "next store release" },
  { client: "extension", ref: "origin/main", note: "development" },
  { client: "ios", ref: "e9d692f", note: "1.10 candidate" },
  { client: "ios", ref: "356cbbf", note: "1.10 candidate" },
  { client: "ios", ref: "origin/release/ios-next", note: "next iOS release" },
]

const KIND_ORDER = { rpc: 0, function: 1, table: 2 }

export function refIndex(client: Client, ref: string): number {
  const i = REFS.findIndex((r) => r.client === client && r.ref === ref)
  return i === -1 ? REFS.length : i
}

export function compareContracts(a: Contract, b: Contract): number {
  return (
    CLIENTS.indexOf(a.client) - CLIENTS.indexOf(b.client) ||
    refIndex(a.client, a.ref) - refIndex(b.client, b.ref) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

const KEY_ORDER: Array<keyof Contract> = [
  "client", "ref", "kind", "name", "args", "calls", "fields", "columns", "ops", "curated", "unresolved", "sources",
]

/** Stable, diff-friendly JSON: one key per line, string arrays inline. */
export function formatContracts(contracts: Contract[]): string {
  const sorted = [...contracts].sort(compareContracts)
  const blocks = sorted.map((c) => {
    const lines = KEY_ORDER.filter((k) => c[k] !== undefined).map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(c[k])}`)
    return `  {\n${lines.join(",\n")}\n  }`
  })
  return `[\n${blocks.join(",\n")}\n]\n`
}

const NAME = /^[a-z_][a-z0-9_]*$/
const FUNCTION_NAME = /^[a-z0-9-]+$/
const COLUMN = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Problems with the committed JSON (shape, sorting, names). Empty = valid. */
export function validateContracts(value: unknown): string[] {
  const problems: string[] = []
  if (!Array.isArray(value)) return ["client-contracts.json must be an array"]
  const contracts = value as Contract[]
  const seen = new Set<string>()
  contracts.forEach((c, i) => {
    const where = `#${i} ${c?.client}@${c?.ref} ${c?.kind} ${c?.name}`
    if (!CLIENTS.includes(c.client)) problems.push(`${where}: unknown client`)
    if (refIndex(c.client, c.ref) === REFS.length) problems.push(`${where}: ref not in REFS`)
    if (!["rpc", "function", "table"].includes(c.kind)) problems.push(`${where}: unknown kind`)
    const nameOk = c.kind === "function" ? FUNCTION_NAME.test(c.name) : NAME.test(c.name)
    if (!nameOk) problems.push(`${where}: bad name`)
    const key = `${c.client}|${c.ref}|${c.kind}|${c.name}`
    if (seen.has(key)) problems.push(`${where}: duplicate entry`)
    seen.add(key)
    if (!Array.isArray(c.sources) || c.sources.length === 0) problems.push(`${where}: sources missing`)
    const sortedList = (list: string[] | undefined, re: RegExp, label: string) => {
      if (list === undefined) return
      if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !re.test(x))) {
        problems.push(`${where}: bad ${label}`)
        return
      }
      if (list.join("\u0000") !== [...new Set(list)].sort().join("\u0000")) problems.push(`${where}: ${label} not sorted/unique`)
    }
    if (c.kind === "rpc") {
      if (!c.calls && !c.unresolved) problems.push(`${where}: rpc without calls`)
      sortedList(c.args, NAME, "args")
      for (const call of c.calls ?? []) sortedList(call, NAME, "call args")
    }
    if (c.kind === "function") sortedList(c.fields, FIELD, "fields")
    if (c.kind === "table") {
      sortedList(c.columns, COLUMN, "columns")
      sortedList(c.ops, /^(select|insert|upsert|update|delete|subscribe)$/, "ops")
    }
  })
  for (let i = 1; i < contracts.length; i++) {
    if (compareContracts(contracts[i - 1], contracts[i]) > 0) {
      problems.push(`entries are not sorted at #${i}`)
      break
    }
  }
  return problems
}

// ── pgTAP ───────────────────────────────────────────────────────────

function sqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

function sqlArray(items: string[]): string {
  return items.length ? `array[${items.map(sqlString).join(", ")}]::text[]` : "array[]::text[]"
}

function who(list: string[]): string {
  // "android f7b3a2c, android 9e4a9a2, ios e9d692f, …": released builds first (REFS order), compact, deterministic
  const sorted = uniq(list).sort((a, b) => {
    const [ca, ...ra] = a.split(" ")
    const [cb, ...rb] = b.split(" ")
    return CLIENTS.indexOf(ca as Client) - CLIENTS.indexOf(cb as Client) ||
      refIndex(ca as Client, ra.join(" ")) - refIndex(cb as Client, rb.join(" "))
  })
  return sorted.length > 4 ? `${sorted.slice(0, 4).join(", ")} +${sorted.length - 4}` : sorted.join(", ")
}

function uniq(list: string[]): string[] {
  return [...new Set(list)].sort()
}

const OP_PRIVILEGES: Record<string, string[]> = {
  select: ["SELECT"],
  insert: ["INSERT"],
  upsert: ["INSERT", "UPDATE"],
  update: ["UPDATE"],
  delete: ["DELETE"],
}

const HELPERS = `-- How PostgREST picks a function: by name, then by the set of argument names
-- in the request. A call works only if exactly one overload has every name the
-- client sends and has a default for every name it does not send. Two
-- matching overloads (an "extra optional argument" overload left next to the
-- old one) fail with PGRST203, so the count must be exactly 1.
create function pg_temp.bl_rpc_matches(p_name text, p_args text[], p_executable_only boolean default false)
returns integer language plpgsql stable as $$
declare
  f record;
  inputs text[];
  matches integer := 0;
  i integer;
begin
  for f in
    select p.oid, p.pronargs, p.pronargdefaults, p.proargnames, p.proargmodes::text[] as modes
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = p_name
  loop
    inputs := array[]::text[];
    if f.proargnames is not null then
      for i in 1 .. cardinality(f.proargnames) loop
        if f.modes is null or f.modes[i] in ('i', 'b', 'v') then
          inputs := inputs || coalesce(f.proargnames[i], '');
        end if;
      end loop;
    end if;
    continue when cardinality(inputs) < f.pronargs; -- unnamed arguments cannot be sent by name
    continue when not (p_args <@ inputs);
    continue when not (coalesce(inputs[1 : f.pronargs - f.pronargdefaults], array[]::text[]) <@ p_args);
    continue when p_executable_only
      and not (pg_catalog.has_function_privilege('authenticated', f.oid, 'EXECUTE')
            or pg_catalog.has_function_privilege('anon', f.oid, 'EXECUTE'));
    matches := matches + 1;
  end loop;
  return matches;
end $$;

-- Tables, views and materialized views all serve PostgREST reads.
create function pg_temp.bl_relation(p_name text) returns regclass language sql stable as $$
  select c.oid::regclass
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = p_name and c.relkind in ('r', 'v', 'm', 'p', 'f')
$$;

create function pg_temp.bl_has_column(p_table text, p_column text) returns boolean language sql stable as $$
  select exists (
    select 1 from pg_catalog.pg_attribute a
    where a.attrelid = pg_temp.bl_relation(p_table) and a.attname = p_column and a.attnum > 0 and not a.attisdropped
  )
$$;

-- Some privilege for a client role, on the table or on at least one column.
create function pg_temp.bl_client_can(p_table text, p_privilege text) returns boolean language sql stable as $$
  select pg_temp.bl_relation(p_table) is not null and (
    pg_catalog.has_table_privilege('authenticated', pg_temp.bl_relation(p_table), p_privilege)
    or pg_catalog.has_table_privilege('anon', pg_temp.bl_relation(p_table), p_privilege)
    or pg_catalog.has_any_column_privilege('authenticated', pg_temp.bl_relation(p_table), p_privilege)
    or pg_catalog.has_any_column_privilege('anon', pg_temp.bl_relation(p_table), p_privilege)
  )
$$;`

/**
 * A contract that is already broken on purpose or by an accepted decision.
 * Its assertions are rendered as pgTAP TODO tests: reported, never failing.
 * `assert` is a prefix of the assertion description, e.g.
 * "anon or authenticated may INSERT lessons" or "rpc get_app_remote_config(".
 */
export interface KnownBroken {
  assert: string
  why: string
}

const LABEL = /, '((?:[^']|'')*)'\);$/

function labelOf(line: string): string | null {
  const m = LABEL.exec(line)
  return line.startsWith("select ") && m ? m[1].replace(/''/g, "'") : null
}

/** Known-broken entries that match no assertion (stale acknowledgements). */
export function unusedKnownBroken(contracts: Contract[], knownBroken: KnownBroken[]): KnownBroken[] {
  const labels = renderSql(contracts).split("\n").map(labelOf).filter((l): l is string => l !== null)
  return knownBroken.filter((k) => !labels.some((l) => l.startsWith(k.assert)))
}

/** The pgTAP file for the given contracts. Deterministic. */
export function renderSql(contracts: Contract[], knownBroken: KnownBroken[] = []): string {
  const asserts: string[] = []

  // RPCs: one assertion per distinct argument set, plus one EXECUTE check.
  const rpcs = new Map<string, Map<string, string[]>>()
  for (const c of contracts) {
    if (c.kind !== "rpc") continue
    const byShape = rpcs.get(c.name) ?? new Map<string, string[]>()
    rpcs.set(c.name, byShape)
    for (const call of c.calls ?? []) {
      const key = call.join(",")
      byShape.set(key, [...(byShape.get(key) ?? []), `${c.client} ${c.ref}`])
    }
  }
  for (const name of [...rpcs.keys()].sort()) {
    const shapes = rpcs.get(name)!
    asserts.push(`-- rpc ${name}`)
    for (const key of [...shapes.keys()].sort()) {
      const args = key ? key.split(",") : []
      const label = `rpc ${name}(${args.join(", ")}) has exactly one matching overload [${who(shapes.get(key)!)}]`
      asserts.push(`select is(pg_temp.bl_rpc_matches(${sqlString(name)}, ${sqlArray(args)}), 1, ${sqlString(label)});`)
      const exec = `rpc ${name}(${args.join(", ")}) is executable by anon or authenticated [${who(shapes.get(key)!)}]`
      asserts.push(`select is(pg_temp.bl_rpc_matches(${sqlString(name)}, ${sqlArray(args)}, true), 1, ${sqlString(exec)});`)
    }
  }

  // Tables: relation exists, every column exists, privileges for what clients do.
  const tables = new Map<string, { clients: string[]; columns: Map<string, string[]>; ops: Map<string, string[]> }>()
  const embedded = new Map<string, Map<string, string[]>>()
  for (const c of contracts) {
    if (c.kind !== "table") continue
    const t = tables.get(c.name) ?? { clients: [] as string[], columns: new Map<string, string[]>(), ops: new Map<string, string[]>() }
    tables.set(c.name, t)
    const tag = `${c.client} ${c.ref}`
    t.clients.push(tag)
    for (const col of c.columns ?? []) {
      if (col.includes(".")) {
        const [rel, relCol] = col.split(".")
        const e = embedded.get(rel) ?? new Map<string, string[]>()
        embedded.set(rel, e)
        e.set(relCol, [...(e.get(relCol) ?? []), tag])
      } else {
        t.columns.set(col, [...(t.columns.get(col) ?? []), tag])
      }
    }
    for (const op of c.ops ?? []) t.ops.set(op, [...(t.ops.get(op) ?? []), tag])
  }
  for (const name of [...tables.keys()].sort()) {
    const t = tables.get(name)!
    asserts.push(`-- table ${name}`)
    asserts.push(`select isnt(pg_temp.bl_relation(${sqlString(name)}), null, ${sqlString(`relation public.${name} exists [${who(t.clients)}]`)});`)
    for (const col of [...t.columns.keys()].sort()) {
      asserts.push(`select ok(pg_temp.bl_has_column(${sqlString(name)}, ${sqlString(col)}), ${sqlString(`column ${name}.${col} exists [${who(t.columns.get(col)!)}]`)});`)
    }
    const privileges = new Map<string, string[]>()
    for (const [op, tags] of t.ops) {
      for (const p of OP_PRIVILEGES[op] ?? []) privileges.set(p, [...(privileges.get(p) ?? []), ...tags])
    }
    for (const p of [...privileges.keys()].sort()) {
      asserts.push(`select ok(pg_temp.bl_client_can(${sqlString(name)}, ${sqlString(p)}), ${sqlString(`anon or authenticated may ${p} ${name} [${who(privileges.get(p)!)}]`)});`)
    }
  }
  for (const rel of [...embedded.keys()].sort()) {
    const cols = embedded.get(rel)!
    asserts.push(`-- embedded ${rel}`)
    for (const col of [...cols.keys()].sort()) {
      asserts.push(`select ok(pg_temp.bl_has_column(${sqlString(rel)}, ${sqlString(col)}), ${sqlString(`embedded column ${rel}.${col} exists [${who(cols.get(col)!)}]`)});`)
    }
  }

  const count = asserts.filter((a) => a.startsWith("select ")).length
  const lines = asserts.flatMap((line) => {
    const label = labelOf(line)
    const known = label === null ? undefined : knownBroken.find((k) => label.startsWith(k.assert))
    return known ? [`select todo_start(${sqlString(`known broken: ${known.why}`)});`, line, "select todo_end();"] : [line]
  })
  return [
    "-- GENERATED by supabase/tools/client-contracts/extract.ts --sql. Do not edit by hand.",
    "-- Source: supabase/tests/client-contracts.json (what released and upcoming clients call).",
    "-- A failure here means a migration would break a client that is still installed.",
    "-- See supabase/tests/README.md before changing the JSON.",
    "begin;",
    `select plan(${count});`,
    "",
    HELPERS,
    "",
    ...lines,
    "",
    "select * from finish();",
    "rollback;",
    "",
  ].join("\n")
}

// ── OpenAPI cross-check (live schema without a local Postgres) ─────

export interface OpenApiProblem {
  what: string
  clients: string[]
  /**
   * false for argument mismatches: PostgREST's OpenAPI lists one overload per
   * function name, so the call may still match another overload. The pgTAP
   * test decides those.
   */
  certain: boolean
}

interface OpenApiDoc {
  paths?: Record<string, { get?: OpenApiOp; post?: OpenApiOp }>
  definitions?: Record<string, { properties?: Record<string, unknown> }>
}
interface OpenApiOp {
  parameters?: Array<{ in?: string; name?: string; required?: boolean; schema?: { properties?: Record<string, unknown>; required?: string[] } }>
}

/** Contracts the given PostgREST OpenAPI document does not serve. */
export function checkAgainstOpenApi(contracts: Contract[], doc: OpenApiDoc): OpenApiProblem[] {
  const problems = new Map<string, string[]>()
  const uncertain = new Set<string>()
  const add = (what: string, tag: string, certain = true) => {
    problems.set(what, uniq([...(problems.get(what) ?? []), tag]))
    if (!certain) uncertain.add(what)
  }
  for (const c of contracts) {
    const tag = `${c.client} ${c.ref}`
    if (c.kind === "rpc") {
      const path = doc.paths?.[`/rpc/${c.name}`]
      if (!path) {
        add(`rpc ${c.name} does not exist`, tag)
        continue
      }
      const body = path.post?.parameters?.find((p) => p.in === "body")?.schema
      const names = Object.keys(body?.properties ?? {})
      const required = body?.required ?? []
      for (const call of c.calls ?? []) {
        const unknown = call.filter((a) => !names.includes(a))
        const missing = required.filter((r) => !call.includes(r))
        if (unknown.length || missing.length) {
          const why = [unknown.length ? `no argument ${unknown.join(", ")}` : "", missing.length ? `required ${missing.join(", ")} not sent` : ""]
          add(`rpc ${c.name}(${call.join(", ")}): listed overload has ${why.filter(Boolean).join("; ")}`, tag, false)
        }
      }
    } else if (c.kind === "table") {
      const def = doc.definitions?.[c.name]
      if (!def) {
        add(`table ${c.name} does not exist`, tag)
        continue
      }
      for (const col of c.columns ?? []) {
        const [table, column] = col.includes(".") ? col.split(".") : [c.name, col]
        const props = doc.definitions?.[table]?.properties
        if (!props) add(`embedded table ${table} does not exist`, tag)
        else if (!(column in props)) add(`column ${table}.${column} does not exist`, tag)
      }
    }
  }
  return [...problems.keys()].sort().map((what) => ({ what, clients: problems.get(what)!, certain: !uncertain.has(what) }))
}
