import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trimEnd()
const dir = git('rev-parse','--git-path','luso-frontend')
mkdirSync(dir,{recursive:true})
const baseline = join(dir,'baseline.json')
const before = existsSync(baseline) ? JSON.parse(readFileSync(baseline,'utf8')) : null
const files = [...new Set(git('ls-files','--cached','--others','--exclude-standard','-z','--',
  'app/frontend','site','design-system','scripts/sync-design-system.mjs','scripts/check-design-system.mjs')
  .split('\0').filter(f => f && existsSync(f)))].sort()
assert(files.includes('app/frontend/src/App.tsx'))
const hashes = {}, sources = new Map(), findings = [], components = {}
for (const f of files) {
  const data = readFileSync(f)
  hashes[f] = createHash('sha256').update(data).digest('hex')
  if (/\.(css|[jt]sx?|html)$/.test(f)) sources.set(f,data.toString())
}
const changes = [...new Set([...files,...Object.keys(before?.hashes ?? {})])]
  .filter(f=>hashes[f] !== before?.hashes[f]).map(file=>({file,change:!hashes[file]?'removed':!before?.hashes[file]?'added':'modified'}))
const definitions = new Set()
for (const [file,src] of sources) if (file.endsWith('.css'))
  for (const [_,name] of src.matchAll(/(--luso-[\w-]+)\s*:/g)) definitions.add(name)
for (const [file,src] of sources) {
  if (!/^(app\/frontend\/src|site)\//.test(file) || file.includes('/design-system/')) continue
  const start = findings.length
  src.split('\n').forEach((line,i)=>{
    const add = (rule,value) => findings.push({file,line:i+1,rule,value})
    for (const [_,name] of line.matchAll(/var\(\s*(--luso-[\w-]+)/g))
      if (!definitions.has(name)) add('token sem definição CSS',name)
    for (const [value] of line.matchAll(/#[\da-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/gi)) add('cor literal',value)
    for (const [value] of line.matchAll(/(?:font-family|(?:row-|column-)?gap|padding(?:-\w+)?|border-radius)\s*:\s*(?!\s*var\()[^;{}]+/gi))
      if (/px|rem|font-family/i.test(value)) add('conferir escala',value.trim())
  })
  if (/\.(tsx|css|html)$/.test(file)) components[file] = findings.length-start
}
const drift = ['tokens','components','annotations'].filter(name =>
  sources.get('site/design-system/'+name+'.css') == null ||
  sources.get('site/design-system/'+name+'.css') !== sources.get('app/frontend/src/styles/design-system/'+name+'.css'))
const now = new Date().toISOString()
const report = {now,previous:before?.now,changes,drift,components,findings}
writeFileSync(join(dir,'review.json'),JSON.stringify(report,null,2))
console.log({dir,previous:before?.now,files:files.length,changes:changes.length,components:Object.keys(components).length,signals:findings.length,drift})
if (drift.length) process.exitCode = 1
else if (process.argv.includes('--save')) {
  writeFileSync(baseline+'.new',JSON.stringify({now,head:git('rev-parse','HEAD'),hashes}))
  renameSync(baseline+'.new',baseline)
}
