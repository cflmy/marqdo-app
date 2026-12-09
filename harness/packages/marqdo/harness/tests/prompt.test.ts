/** Product prompt stays product identity, runtime facts and trust boundaries. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { promptSection } from '../src/index.ts'

test('the product prompt delegates durable Marqdo knowledge to the CFLMY Wiki', () => {
  const text = promptSection({ workspace: '/tmp/workspace' }, ['notes'])
  assert.ok(text.includes('CFLMY Wiki'))
  assert.ok(text.includes('on demand'))
  assert.ok(text.includes('/tmp/workspace'))
  assert.ok(text.includes('notes'))
  assert.ok(text.includes('never grants'), 'the wiki trust boundary must be explicit')
  assert.ok(!text.includes('Observation revision'), 'protocol verification belongs to the tool result')
  assert.ok(!text.includes('minimum file set'), 'ecosystem conventions belong to the wiki')
  assert.ok(!text.includes('@exec'), 'document language semantics belong to the wiki')
  assert.ok(text.length <= 1_200, `prompt grew to ${text.length} characters`)
})

test('the product prompt remains small for ordinary conversation', () => {
  const text = promptSection({ workspace: '/tmp/workspace' }, [])
  assert.ok(text.includes('No private knowledge collection'))
  assert.ok(text.length < 1_000, `ordinary prompt is ${text.length} characters`)
})
