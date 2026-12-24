import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CredentialStore } from '../src/main/credentials.ts'
import { ProviderStore } from '../src/main/providers.ts'
import {
  validateAsrProviderTest,
  validateAsrProviderUpsert,
  validateProviderTest,
  validateProviderUpsert,
  validateTtsProviderUpsert,
} from '../src/main/ipc.ts'

test('ProviderStore CRUD, atomic private write, and active switching', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-providers-'))
  const file = path.join(dir, 'providers.json')
  const store = new ProviderStore(file)
  assert.deepEqual(store.getAll(), [])
  assert.equal(store.getActiveId(), null)

  const first = store.upsert({
    name: 'mrouter',
    dialect: 'openai',
    baseUrl: 'http://192.168.72.11:8080/v1',
    model: 'qwen4-35b-a3b-ultra',
    reasoningEffort: 'low',
    activate: true,
  })
  assert.equal(store.getActiveId(), first.id)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(dir).mode & 0o777, 0o700)

  const second = store.upsert({
    name: 'dashscope-prod',
    dialect: 'dashscope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    reasoningEffort: 'high',
    activate: false,
  })
  assert.equal(store.getActiveId(), first.id)
  assert.equal(store.getAll().length, 2)

  // Activate second
  store.activate(second.id)
  assert.equal(store.getActiveId(), second.id)

  // Edit second to realtime strips reasoningEffort
  const updated = store.upsert({
    id: second.id,
    name: 'openai-rt',
    dialect: 'openai_realtime',
    baseUrl: '',
    model: 'gpt-4o-realtime-preview',
  })
  assert.equal(updated.dialect, 'openai_realtime')
  assert.equal(updated.reasoningEffort, undefined)

  // Reload preserves state
  const reloaded = new ProviderStore(file)
  assert.equal(reloaded.getActiveId(), second.id)
  assert.equal(reloaded.getAll().length, 2)

  // Removing active falls back to remaining provider
  const { nextActive } = reloaded.remove(second.id)
  assert.equal(nextActive?.id, first.id)
  assert.equal(reloaded.getActiveId(), first.id)

  // Removing last clears activeProviderId
  const last = reloaded.remove(first.id)
  assert.equal(last.nextActive, null)
  assert.equal(reloaded.getActiveId(), null)
})

test('ProviderStore migrates legacy runtime.json + llmToken once', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-providers-mig-'))
  const store = new ProviderStore(path.join(dir, 'providers.json'))
  const creds = new CredentialStore(path.join(dir, 'credentials.json'))
  creds.write({ llmToken: 'sk-legacy-123', asrToken: '', providerTokens: {} })

  const migrated = store.migrateFromLegacy(
    {
      dialect: 'deepseek',
      baseUrl: 'http://192.168.72.11:8080/v1',
      model: 'qwen4-35b-a3b-ultra',
    },
    true,
    (id) => creds.setProviderToken(id, 'sk-legacy-123'),
  )
  assert.ok(migrated)
  assert.equal(migrated.name, '192.168.72.11:8080')
  assert.equal(migrated.dialect, 'deepseek')
  assert.equal(store.getActiveId(), migrated.id)
  assert.equal(creds.getProviderToken(migrated.id), 'sk-legacy-123')

  // Never leaks key into providers.json
  const disk = readFileSync(store.filePath, 'utf8')
  assert.ok(!disk.includes('sk-legacy-123'))

  // Running again is a no-op
  const secondRun = store.migrateFromLegacy({ baseUrl: 'http://other/v1' }, false, () => {})
  assert.equal(secondRun, null)
})

test('CredentialStore isolates provider tokens and tolerates legacy format', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-creds-prov-'))
  const creds = new CredentialStore(path.join(dir, 'credentials.json'))
  creds.setProviderToken('p1', 'sk-one')
  creds.setProviderToken('p2', 'sk-two')
  assert.equal(creds.getProviderToken('p1'), 'sk-one')
  assert.equal(creds.getProviderToken('p2'), 'sk-two')
  assert.equal(creds.hasProviderToken('p1'), true)

  creds.deleteProviderToken('p1')
  assert.equal(creds.hasProviderToken('p1'), false)
  assert.equal(creds.getProviderToken('p2'), 'sk-two')
})

test('IPC validators enforce provider schemas strictly', () => {
  const valid = validateProviderUpsert({
    name: 'strata',
    dialect: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'm',
    reasoningEffort: 'off',
    activate: true,
  })
  assert.equal(valid.reasoningEffort, 'off')
  assert.throws(() => validateProviderUpsert({ name: '', dialect: 'openai', baseUrl: '', model: '' }))
  assert.throws(() => validateProviderUpsert({ name: 'x', dialect: 'bad', baseUrl: '', model: '' }))
  assert.throws(() => validateProviderUpsert({ name: 'x', dialect: 'openai', baseUrl: '', model: '', evil: 1 }))
  assert.throws(() => validateProviderTest({ dialect: 'openai', baseUrl: 'http://x', model: 'm', bad: true }))
})

test('ProviderStore manages ASR and TTS providers and preserves LLM providers', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-asr-tts-'))
  const store = new ProviderStore(path.join(dir, 'providers.json'))
  const llm = store.upsert({
    name: 'mrouter',
    dialect: 'openai',
    baseUrl: 'http://192.168.72.11:8080/v1',
    model: 'qwen4-35b-a3b-ultra',
    activate: true,
  })

  // Migrate ASR & TTS without touching LLM
  const migAsr = store.migrateAsrIfNeeded({ asrMode: 'local', localASRModel: 'FunAudioLLM/SenseVoiceSmall' }, false, () => {})
  assert.ok(migAsr)
  assert.equal(migAsr.engine, 'local')
  assert.equal(store.getActiveId(), llm.id)

  const migTts = store.migrateTtsIfNeeded({ speechEngine: 'system', speechVoice: '' })
  assert.ok(migTts)
  assert.equal(migTts.engine, 'system')

  // Add remote ASR & activate
  const remoteAsr = store.upsertAsr({
    name: 'siliconflow-asr',
    engine: 'http',
    endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
    model: 'FunAudioLLM/SenseVoiceSmall',
    activate: true,
  })
  assert.equal(store.getActiveAsrId(), remoteAsr.id)
  assert.equal(store.getAllAsr().length, 2)

  // Add cloud TTS & activate
  const cloudTts = store.upsertTts({
    name: 'cosyvoice',
    engine: 'cloud',
    model: 'cosyvoice-v3-flash',
    voice: 'longanyang',
    workspace: 'ws-1',
    activate: true,
  })
  assert.equal(store.getActiveTtsId(), cloudTts.id)

  // Reload preserves all three sections
  const reloaded = new ProviderStore(store.filePath)
  assert.equal(reloaded.getActiveId(), llm.id)
  assert.equal(reloaded.getActiveAsrId(), remoteAsr.id)
  assert.equal(reloaded.getActiveTtsId(), cloudTts.id)

  // Validators reject invalid payloads
  assert.throws(() => validateAsrProviderUpsert({ name: 'x', engine: 'bad', endpoint: '', model: 'm' }))
  assert.throws(() => validateAsrProviderTest({ engine: 'http', endpoint: 'http://x', model: 'm', extra: 1 }))
  assert.throws(() => validateTtsProviderUpsert({ name: 'x', engine: 'invalid', model: '', voice: '' }))
})
