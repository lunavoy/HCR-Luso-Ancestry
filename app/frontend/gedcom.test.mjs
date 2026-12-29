import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseGedcom,
  gedcomLinks,
  identifyGedcom,
  fullName,
  readBatch,
  storeBatch,
  orderGedcomAncestors,
} from './src/utils/gedcom.ts'
test('prioriza mãe e pai antes das gerações anteriores independentemente da ordem do GEDCOM', () => {
  const drafts = [
    { key: 'bisavó' },
    { key: 'outra' },
    { key: 'avó', mother: 'bisavó' },
    { key: 'pai' },
    { key: 'raiz', mother: 'avó', father: 'pai' },
  ]
  assert.deepEqual(orderGedcomAncestors(drafts, { raiz: 'ROOT0001' }).map((d) => d.key),
    ['avó', 'pai', 'bisavó', 'outra'])
})
test('família, nomes, privacidade e datas', () => {
  const [child, mother, grandfather] = parseGedcom(`0 @I1@ INDI
1 NAME Luisa
0 @I2@ INDI
1 NAME Luciana /Carreiro/
1 DEAT N
1 BIRT
2 DATE 3 JAN 1970
2 PLAC Porto, Portugal
0 @I3@ INDI
1 NAME José /Carreiro/ Filho
2 NPFX Dr.
1 DEAT
2 DATE 2008
0 @F1@ FAM
1 WIFE @I2@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I3@
1 CHIL @I2@`)
  assert.equal(child.mother, mother.key)
  assert.equal(mother.father, grandfather.key)
  assert.equal(mother.deceased, false)
  assert.equal(mother.born, '1970-01-03')
  assert.equal(mother.birth, 'Porto, Portugal')
  assert.equal(grandfather.deceased, true)
  assert.equal(grandfather.died, '2008')
  assert.equal(fullName({ ...grandfather, family: 'Outro' }), 'Dr. José Carreiro Filho')
})
test('expiração e isolamento das contas', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem(k) {
        return this[k]
      },
      setItem(k, v) {
        this[k] = v
      },
      removeItem(k) {
        delete this[k]
      },
    },
  })
  const now = Date.now()
  storeBatch('a', { raw: 'privado', expires: now + 10000, saved: {} })
  assert.equal(readBatch('b'), null)
  assert.equal(readBatch('a').raw, 'privado')
  Date.now = () => now + 10001
  assert.equal(readBatch('a'), null)
  assert.equal(localStorage['family-gedcom:a'], undefined)
})
test('famílias fora de ordem, referências inversas, casamentos e vínculos automáticos', () => {
  const d = parseGedcom(`0 @F2@ FAM
1 MARR Y
0 @F1@ FAM
1 WIFE @M@
1 CHIL @C@
0 @C@ INDI
1 NAME Ana
1 REFN SELF0001
0 @M@ INDI
1 NAME Maria
1 FAMC @F2@
0 @A@ INDI
1 NAME Alice
1 SEX F
1 FAMS @F2@
1 BIRT
2 DATE 4 MAY 1930
0 @B@ INDI
1 NAME José
1 SEX M
1 FAMS @F2@`)
  const ids = identifyGedcom(d, [
    { id: 'SELF0001', name: 'Ana' },
    { id: 'A', name: 'Alice', birth_date: '1930-05-04' },
    { id: 'M', name: 'Maria' },
  ])
  assert.deepEqual(ids, { '@C@': 'SELF0001', '@A@': 'A' })
  assert.deepEqual(gedcomLinks(d, { ...ids, '@B@': 'B', '@M@': 'M' }), [
    { subject: 'SELF0001', relative: 'M', role: 'mother' },
    { subject: 'M', relative: 'A', role: 'mother' },
    { subject: 'M', relative: 'B', role: 'father' },
    { subject: 'A', relative: 'B', role: 'marriage' },
  ])
  assert.deepEqual(
    identifyGedcom(
      d,
      ['1', '2'].map((id) => ({ id, name: 'Alice', birth_date: '1930-05-04' })),
    ),
    {},
  )
})
