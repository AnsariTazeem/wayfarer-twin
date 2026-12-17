#!/usr/bin/env node
// Generate frontend/src/types/generated.ts from the backend contract schema.
// Run with: npm run gen:types
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { compile } from 'json-schema-to-typescript'
import prettier from 'prettier'

const here = dirname(fileURLToPath(import.meta.url))
const frontendDir = resolve(here, '..')
const schemaPath = resolve(frontendDir, '../backend/app/schema/contracts-v1.0.json')
const outputPath = resolve(frontendDir, 'src/types/generated.ts')

const banner = `/**
 * Generated from backend/app/schema/contracts-v1.0.json.
 * Do not edit by hand: run \`npm run gen:types\` after changing a contract model.
 */
`

const schema = JSON.parse(await readFile(schemaPath, 'utf8'))
const raw = await compile(schema, 'WayfarerContracts', {
  bannerComment: banner,
  additionalProperties: false,
  style: { semi: false, singleQuote: true },
})
const prettierConfig = await prettier.resolveConfig(outputPath)
const formatted = await prettier.format(raw, { ...prettierConfig, parser: 'typescript' })

await mkdir(dirname(outputPath), { recursive: true })
await writeFile(outputPath, formatted, 'utf8')
console.log(`Generated ${outputPath}`)
