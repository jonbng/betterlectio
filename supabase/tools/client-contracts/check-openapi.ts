#!/usr/bin/env bun
// Checks client-contracts.json against a saved PostgREST OpenAPI document
// (the JSON a GET of `<project>/rest/v1/` returns). Use it to see which old
// client contracts the live database already breaks, without a local Postgres:
//
//   bun run supabase/tools/client-contracts/check-openapi.ts openapi.json
//
// It never fetches anything itself. The OpenAPI view is coarser than the pgTAP
// test: it shows one entry per function name (so it cannot see overload
// ambiguity) and nothing about anon/authenticated privileges. Exit code 1 when
// something is broken.

import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { checkAgainstOpenApi, type Contract } from "./contracts.ts"

const file = Bun.argv[2]
if (!file) {
  console.error("usage: check-openapi.ts <openapi.json>")
  process.exit(2)
}
const HERE = dirname(new URL(import.meta.url).pathname)
const contracts: Contract[] = JSON.parse(readFileSync(join(resolve(HERE, "../.."), "tests/client-contracts.json"), "utf8"))
const openapi = JSON.parse(readFileSync(file, "utf8"))
const problems = checkAgainstOpenApi(contracts, openapi)
const broken = problems.filter((p) => p.certain)
for (const p of broken) console.log(`BROKEN ${p.what}  [${p.clients.join(", ")}]`)
for (const p of problems.filter((p) => !p.certain)) console.log(`CHECK  ${p.what}  [${p.clients.join(", ")}]`)
console.log(broken.length ? `${broken.length} broken contract(s)` : "every rpc/table/column contract is served")
process.exit(broken.length ? 1 : 0)
