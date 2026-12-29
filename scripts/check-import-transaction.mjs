// npm install --prefix <temp-dir> @electric-sql/pglite
// node scripts/check-import-transaction.mjs <temp-dir>/node_modules/@electric-sql/pglite/dist/index.js
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const { PGlite } = await import(pathToFileURL(process.argv[2]).href)
const db = new PGlite()
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
// Minimal pre-existing tables; provenance and physical tables use real migrations.
await db.exec(`
create role anon; create role authenticated; create role service_role;
create table collections(id uuid primary key);
create table places(id uuid primary key,name text,kind text,parent_id uuid);
create table documents(id uuid primary key default gen_random_uuid(),collection_id uuid references collections(id),
 title text not null,source_url text,source_reference text,metadata jsonb, sides_default text default 'unknown');
create table images(id uuid primary key default gen_random_uuid(), document_id uuid references documents(id),
 digital_order int not null check(digital_order>0),original_filename text,storage_path text,status text,
 unique(document_id,digital_order));
create table leaf_kinds(code text primary key); insert into leaf_kinds values ('unclassified'),('loose');
create function touch_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now();return new;end$$;
`)
const ontology = await read('supabase/migrations/002_ontology.sql')
await db.exec(ontology.slice(ontology.indexOf('create table if not exists public.leaves'),ontology.indexOf('-- 3. Layout')))
await db.exec(await read('supabase/migrations/028_archival_sources.sql'))
await db.exec(await read('supabase/migrations/030_atomic_digitarq_import.sql'))
const collection='11111111-1111-1111-1111-111111111111', place='22222222-2222-2222-2222-222222222222'
await db.query('insert into collections values ($1)',[collection])
await db.query("insert into places values ($1,'Sonim','freguesia',null)",[place])
const document={collection_id:collection,title:'Livro',provider:'digitarq',external_id:'a'.repeat(32),
 source_reference:'PT/ADVRL/PRQ/PVLP25/001/045',unit_code:'045',metadata:{place_id:place,start_year:1880,end_year:1880}}
const provenance={archive:{code:'ADVRL',country_code:'PT',name:'Arquivo'},
 fund:{code:'PVLP25',group_code:'PRQ',title:'Paróquia de Sonim',external_id:'f'.repeat(32)},
 series:{code:'001',title:'Batismos',external_id:'e'.repeat(32),record_type:'baptism'}}
const pages=[{digital_order:1,original_filename:'m0001.jpg',external_page_id:'123',
 source_url:'https://digitarq.arquivos.pt/rdigital/dissemination?fileId=123'}]
const call=async(d=document,p=pages)=> (await db.query('select public.confirm_digitarq_import($1,$2,$3) as result',[d,provenance,p])).rows[0].result
const count=async(table)=>(await db.query(`select count(*)::int n from ${table}`)).rows[0].n
const first=await call()
assert.equal(first.pages.length,1)
assert.ok(first.pages[0].capture_id)
assert.equal(await count('leaves'),1)
assert.equal((await call()).document.id,first.document.id)
assert.equal(await count('documents'),1)
assert.equal(await count('images'),1)
console.log('PASS atomic import and idempotent retry')
await assert.rejects(()=>call(document,[{...pages[0],external_page_id:'124',source_url:pages[0].source_url.replace('123','124')}]),/IMPORT_CONFLICT/)
assert.equal(await count('images'),1)
console.log('PASS conflicting retry preserves existing data')
// A second image fails after the first image and all provenance have been inserted.
const before=await count('archival_funds')
const failing=[pages[0],{...pages[0],digital_order:-1,external_page_id:'124',source_url:pages[0].source_url.replace('123','124')}]
await assert.rejects(()=>call({...document,external_id:'b'.repeat(32)},failing))
assert.equal(await count('documents'),1)
assert.equal(await count('images'),1)
assert.equal(await count('leaves'),1)
assert.equal(await count('archival_funds'),before)
console.log('PASS rollback after late image constraint failure')
await assert.rejects(()=>call({...document,external_id:'c'.repeat(32)},[]))
console.log('PASS empty import rejected')
await assert.rejects(()=>db.query('insert into documents(collection_id,title,provider,external_id) values ($1,$2,$3,$4)',[collection,'Duplicate','digitarq',document.external_id]))
console.log('PASS unique identity enforced independently of API')
const privileges=(await db.query("select has_function_privilege('anon','public.confirm_digitarq_import(jsonb,jsonb,jsonb)','execute') anon,has_function_privilege('authenticated','public.confirm_digitarq_import(jsonb,jsonb,jsonb)','execute') authenticated,has_function_privilege('service_role','public.confirm_digitarq_import(jsonb,jsonb,jsonb)','execute') backend")).rows[0]
assert.deepEqual(privileges,{anon:false,authenticated:false,backend:true})
console.log('PASS RPC restricted to backend role')
await db.close()
