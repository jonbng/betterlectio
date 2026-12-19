#!/usr/bin/env bun
// Client-contract extractor. Read-only: it only runs `git grep` / `git show`
// against fixed refs of the extension, iOS and Android repos; it never checks
// anything out and never touches the network (run `git fetch` yourself).
//
//   bun run supabase/tools/client-contracts/extract.ts          # write the JSON
//   bun run supabase/tools/client-contracts/extract.ts --sql    # write the JSON and the pgTAP file
//   bun run supabase/tools/client-contracts/extract.ts --check  # exit 1 if either file would change
//
// Options: --ios-repo <path>, --android-repo <path> (default: siblings of the
// extension repo, i.e. ../ios and ../android next to the main checkout;
// env BL_IOS_REPO / BL_ANDROID_REPO work too).
//
// A ref that does not exist locally is reported and its entries are carried
// over unchanged from the committed JSON, so a missing fetch never silently
// drops a contract.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { type Client, type Contract, formatContracts, type KnownBroken, REFS, renderSql, unusedKnownBroken } from "./contracts.ts"
import { CANDIDATE_PATTERN, extractCalls, type RawCall, type TypeSource } from "./parse.ts"

const HERE = dirname(new URL(import.meta.url).pathname)
const SUPABASE = resolve(HERE, "../..")
const JSON_PATH = join(SUPABASE, "tests/client-contracts.json")
const SQL_PATH = join(SUPABASE, "tests/client_contracts.test.sql")
const CURATED_PATH = join(HERE, "curated.json")

const PATHSPECS: Record<Client, string[]> = {
  extension: [
    "entrypoints", "lib", "components", "hooks", "utils",
    ":(exclude)**/*.test.ts", ":(exclude)**/*.test.tsx", ":(exclude)lib/i18n/**",
    ":(exclude)lib/__compat__/**", // vendored copies of old modules for tests
  ],
  ios: [
    "*.swift",
    ":(exclude)BetterLectioTests/**", ":(exclude)BetterLectioUITests/**", ":(exclude)supabase/**",
    ":(exclude)lectio_plus_plus/**", ":(exclude)lectioDartWrapper/**", ":(exclude)ping-api/**",
  ],
  android: ["*.kt", ":(exclude)**/src/test/**", ":(exclude)**/src/androidTest/**"],
}

interface CuratedEntry {
  client: Client
  kind: "rpc" | "function" | "table"
  name: string
  /** refs it applies to; omitted = every ref where the call is found */
  refs?: string[]
  args?: string[]
  fields?: string[]
  columns?: string[]
  why: string
}

// ── git ─────────────────────────────────────────────────────────────

function git(repo: string, args: string[], allowFail = false): string {
  const p = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" })
  if (p.exitCode !== 0) {
    if (allowFail) return ""
    throw new Error(`git ${args.join(" ")} failed in ${repo}: ${p.stderr.toString().trim()}`)
  }
  return p.stdout.toString()
}

function refExists(repo: string, ref: string): boolean {
  const p = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdout: "pipe", stderr: "pipe" })
  return p.exitCode === 0
}

function grepFiles(repo: string, ref: string, pattern: string, pathspec: string[]): string[] {
  // exit code 1 = no match
  const out = git(repo, ["grep", "-l", "-E", pattern, ref, "--", ...pathspec], true)
  return out.split("\n").filter(Boolean).map((l) => l.slice(ref.length + 1)).sort()
}

function show(repo: string, ref: string, path: string): string {
  return git(repo, ["show", `${ref}:${path}`])
}

// ── repos ───────────────────────────────────────────────────────────

function argValue(flag: string): string | undefined {
  const i = Bun.argv.indexOf(flag)
  return i === -1 ? undefined : Bun.argv[i + 1]
}

function repos(): Record<Client, string> {
  const extension = git(HERE, ["rev-parse", "--show-toplevel"]).trim()
  const common = resolve(extension, git(extension, ["rev-parse", "--git-common-dir"]).trim())
  const parent = dirname(dirname(common)) // <root>/extension/.git → <root>
  return {
    extension,
    ios: resolve(argValue("--ios-repo") ?? process.env.BL_IOS_REPO ?? join(parent, "ios")),
    android: resolve(argValue("--android-repo") ?? process.env.BL_ANDROID_REPO ?? join(parent, "android")),
  }
}

// ── scan ────────────────────────────────────────────────────────────

function scanRef(repo: string, client: Client, ref: string): RawCall[] {
  const pathspec = PATHSPECS[client]
  const files = grepFiles(repo, ref, CANDIDATE_PATTERN, pathspec)
  const typeFileCache = new Map<string, TypeSource | null>()
  const lookup = (typeName: string): TypeSource | null => {
    if (typeFileCache.has(typeName)) return typeFileCache.get(typeName)!
    const decl = String.raw`(struct|class)\s+${typeName}\b`
    const hits = grepFiles(repo, ref, decl, pathspec)
    const found = hits.length ? { file: hits[0], source: show(repo, ref, hits[0]) } : null
    typeFileCache.set(typeName, found)
    return found
  }
  const calls: RawCall[] = []
  for (const file of files) calls.push(...extractCalls(show(repo, ref, file), file, lookup))
  return calls
}

function aggregate(client: Client, ref: string, calls: RawCall[]): Contract[] {
  const byKey = new Map<string, RawCall[]>()
  for (const c of calls) {
    const key = `${c.kind}|${c.name}`
    byKey.set(key, [...(byKey.get(key) ?? []), c])
  }
  const out: Contract[] = []
  for (const group of byKey.values()) {
    const { kind, name } = group[0]
    const sources = [...new Set(group.map((c) => c.file))].sort()
    const contract: Contract = { client, ref, kind, name, sources }
    const unresolved = group.some((c) => c.names === null)
    const resolved = group.filter((c) => c.names !== null).map((c) => c.names!)
    if (kind === "rpc") {
      const shapes = new Map(resolved.map((n) => [n.join(","), n]))
      contract.calls = [...shapes.keys()].sort().map((k) => shapes.get(k)!)
      contract.args = [...new Set(resolved.flat())].sort()
    } else if (kind === "function") {
      contract.fields = [...new Set(resolved.flat())].sort()
    } else {
      contract.columns = [...new Set(resolved.flat())].sort()
      contract.ops = [...new Set(group.flatMap((c) => c.ops ?? []))].sort() as Contract["ops"]
    }
    if (unresolved) contract.unresolved = true
    out.push(contract)
  }
  return out
}

function applyCurated(contracts: Contract[], curated: CuratedEntry[]): { contracts: Contract[]; unused: CuratedEntry[] } {
  const used = new Set<CuratedEntry>()
  for (const c of contracts) {
    const entry = curated.find((e) => e.client === c.client && e.kind === c.kind && e.name === c.name && (!e.refs || e.refs.includes(c.ref)))
    if (!entry) continue
    used.add(entry)
    if (c.kind === "rpc" && entry.args) {
      const args = [...entry.args].sort()
      const shapes = new Map((c.calls ?? []).map((s) => [s.join(","), s]))
      shapes.set(args.join(","), args)
      c.calls = [...shapes.keys()].sort().map((k) => shapes.get(k)!)
      c.args = [...new Set([...(c.args ?? []), ...args])].sort()
    }
    if (c.kind === "function" && entry.fields) c.fields = [...new Set([...(c.fields ?? []), ...entry.fields])].sort()
    if (c.kind === "table" && entry.columns) c.columns = [...new Set([...(c.columns ?? []), ...entry.columns])].sort()
    c.curated = true
    delete c.unresolved
  }
  return { contracts, unused: curated.filter((e) => !used.has(e)) }
}

// ── main ────────────────────────────────────────────────────────────

function main() {
  const check = Bun.argv.includes("--check")
  const writeSql = Bun.argv.includes("--sql") || check
  const paths = repos()
  const previous: Contract[] = existsSync(JSON_PATH) ? JSON.parse(readFileSync(JSON_PATH, "utf8")) : []
  const curatedFile = existsSync(CURATED_PATH) ? JSON.parse(readFileSync(CURATED_PATH, "utf8")) : {}
  const curated: CuratedEntry[] = curatedFile.entries ?? []
  const knownBroken: KnownBroken[] = curatedFile.knownBroken ?? []

  const contracts: Contract[] = []
  const missing: string[] = []
  for (const spec of REFS) {
    const repo = paths[spec.client]
    if (!existsSync(repo) || !refExists(repo, spec.ref)) {
      missing.push(`${spec.client} ${spec.ref} (${spec.note}) in ${repo}`)
      contracts.push(...previous.filter((c) => c.client === spec.client && c.ref === spec.ref))
      continue
    }
    const sha = git(repo, ["rev-parse", "--short", `${spec.ref}^{commit}`]).trim()
    const found = aggregate(spec.client, spec.ref, scanRef(repo, spec.client, spec.ref))
    console.error(`${spec.client.padEnd(9)} ${spec.ref.padEnd(24)} ${sha}  ${String(found.length).padStart(3)} contracts  (${spec.note})`)
    contracts.push(...found)
  }
  const { unused } = applyCurated(contracts, curated)

  const json = formatContracts(contracts)
  const sql = renderSql(JSON.parse(json), knownBroken)

  for (const m of missing) console.error(`MISSING ref, kept previous entries: ${m}`)
  for (const u of unused) console.error(`curated entry matched nothing: ${u.client} ${u.kind} ${u.name}`)
  for (const k of unusedKnownBroken(JSON.parse(json), knownBroken)) console.error(`knownBroken entry matches no assertion (remove it): ${k.assert}`)
  for (const c of JSON.parse(json) as Contract[]) {
    if (c.unresolved) console.error(`UNRESOLVED (add to curated.json): ${c.client} ${c.ref} ${c.kind} ${c.name} in ${c.sources.join(", ")}`)
  }

  if (check) {
    const jsonSame = existsSync(JSON_PATH) && readFileSync(JSON_PATH, "utf8") === json
    const sqlSame = existsSync(SQL_PATH) && readFileSync(SQL_PATH, "utf8") === sql
    if (!jsonSame) console.error("client-contracts.json is out of date: rerun extract.ts --sql and review the diff")
    if (!sqlSame) console.error("client_contracts.test.sql is out of date: rerun extract.ts --sql")
    process.exit(jsonSame && sqlSame ? 0 : 1)
  }
  writeFileSync(JSON_PATH, json)
  console.error(`wrote ${JSON_PATH} (${(JSON.parse(json) as Contract[]).length} entries)`)
  if (writeSql) {
    writeFileSync(SQL_PATH, sql)
    console.error(`wrote ${SQL_PATH}`)
  }
}

main()
