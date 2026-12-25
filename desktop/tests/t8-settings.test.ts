import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_PREFERENCES,
  PreferencesStore,
  validateFullPreferences,
} from '../src/main/preferences.ts'
import {
  validateRuntimePatch,
  validateSettingsPatch,
  validateCredentialPatch,
  validateDevicePatch,
} from '../src/main/ipc.ts'
import { uiText } from '../src/renderer/i18n/index.ts'

test('preferences store defaults, atomic private writes and reload', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-prefs-'))
  const file = path.join(dir, 'preferences.json')
  const store = new PreferencesStore(file)
  assert.deepEqual(store.get(), DEFAULT_PREFERENCES)

  const next = store.update({ language: 'en', driveMode: true, wakeWord: 'Hey Sky' })
  assert.equal(next.language, 'en')
  assert.equal(next.driveMode, true)
  assert.equal(next.wakeWord, 'Hey Sky')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  // On-disk JSON contains all locked fields and no secrets.
  const disk = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  assert.equal(Object.keys(disk).length, 10)
  assert.equal(disk.readVoiceReplies, DEFAULT_PREFERENCES.readVoiceReplies)
  assert.ok(!JSON.stringify(disk).includes('api_key'))

  const reloaded = new PreferencesStore(file).get()
  assert.deepEqual(reloaded, next)
  assert.throws(() => store.update({ evil: true } as never), /unknown_field/)
})

test('preferences validation rejects partial and wrong-typed payloads', () => {
  assert.deepEqual(validateFullPreferences(DEFAULT_PREFERENCES), DEFAULT_PREFERENCES)
  assert.throws(() => validateFullPreferences({ language: 'zh-Hans' }))
  assert.throws(() => validateFullPreferences({ ...DEFAULT_PREFERENCES, driveMode: 'yes' }))
  assert.throws(() => validateSettingsPatch({ driveMode: 'yes' }))
  assert.throws(() => validateSettingsPatch({ ghost: true }))
  assert.throws(() => validateCredentialPatch({ llmToken: 'x', ghost: 'y' }))
})

test('runtime patch validator accepts only whitelisted typed fields', () => {
  assert.deepEqual(validateRuntimePatch({ model: 'm', virtualCursor: true }), {
    model: 'm',
    virtualCursor: true,
  })
  assert.throws(() => validateRuntimePatch({ model: 1 }), /invalid_field/)
  assert.throws(() => validateRuntimePatch({ unknown: 'x' }), /unknown_field/)
  assert.throws(() => validateRuntimePatch(['not', 'object']), /invalid_params/)
})

test('a corrupted preferences file falls back to defaults', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ms-prefs-bad-'))
  const file = path.join(dir, 'preferences.json')
  writeFileSync(file, '{not json', 'utf8')
  const store = new PreferencesStore(file)
  assert.deepEqual(store.get(), DEFAULT_PREFERENCES)
})


test('device patch validator accepts only whitelisted targets and fields', () => {
  assert.deepEqual(validateDevicePatch({ deviceTarget: 'android', adbSerial: 'emulator-5554' }), {
    deviceTarget: 'android',
    adbSerial: 'emulator-5554',
  })
  assert.throws(() => validateDevicePatch({ deviceTarget: 'toaster' }), /invalid_field/)
  assert.throws(() => validateDevicePatch({ adbSerial: 42 }), /invalid_field/)
  assert.throws(() => validateDevicePatch({ unknown: 'x' }), /unknown_field/)
  assert.equal(uiText('en', 'workbench.submit'), 'Submit text')
  assert.equal(uiText('zh-Hans', 'missing-key'), 'missing-key')
})


import { canonicalShortcutFromEvent } from '../src/renderer/features/settings/shortcutRecord.ts'

test('shortcut recorder maps KeyboardEvent-like objects to canonical strings', () => {
  const base = { code: 'KeyM', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'm' }
  assert.equal(canonicalShortcutFromEvent(base), 'Command+Shift+M')
  assert.equal(
    canonicalShortcutFromEvent({ ...base, code: 'F5', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }),
    'Control+F5',
  )
  assert.equal(canonicalShortcutFromEvent({ ...base, code: 'Escape' }), null)
  assert.equal(canonicalShortcutFromEvent({ ...base, shiftKey: true, metaKey: false }), null)
  assert.equal(canonicalShortcutFromEvent({ ...base, code: 'Space', shiftKey: false }), 'Command+Space')
  assert.equal(canonicalShortcutFromEvent({ ...base, code: 'Compose', shiftKey: false }), null)
})

import { mapLegacyPreferences } from '../src/main/legacyDefaults.ts'

test('legacy UserDefaults map imports only safe known preference fields', () => {
  const patch = mapLegacyPreferences({
    'ms.appLanguage': 'en',
    'ms.driveMode': true,
    'ms.seeOwnWindow': false,
    'ms.routeCaptions': true,
    'ms.virtualCursor': false,
    'ms.wakeWord': '你好贾维斯',
    'ms.wakeModel': 'int8',
    'ms.readVoiceReplies': true,
    'ms.readTextReplies': false,
    'ms.speech.engine': 'system',
    'ms.llm.token': 'SECRET-SHOULD-NOT-IMPORT',
    'ms.saved.llmModel': 'x',
  })
  assert.equal(patch.language, 'en')
  assert.equal(patch.driveMode, true)
  assert.equal(patch.includeOwnWindows, false)
  assert.equal(patch.wakeWord, '你好贾维斯')
  assert.equal(patch.speechEngine, 'system')
  assert.ok(!JSON.stringify(patch).includes('SECRET'))
  assert.equal('ms.saved.llmModel' in patch, false)

  assert.deepEqual(mapLegacyPreferences({ 'ms.driveMode': 'yes', 'ms.appLanguage': 'system' }), {
    language: 'zh-Hans',
  })
  assert.deepEqual(mapLegacyPreferences({}), {})
})

import { parseCanonicalShortcut, resolveShortcutBindings } from '../src/main/shortcuts.ts'

test('canonical shortcut conversion maps modifiers and detects duplicates', () => {
  assert.deepEqual(parseCanonicalShortcut('Command+1'), {
    accelerator: 'Command+1',
    identity: 'command+1',
  })
  assert.deepEqual(parseCanonicalShortcut('Control+Option+Space'), {
    accelerator: 'Control+Alt+Space',
    identity: 'control+alt+space',
  })
  assert.deepEqual(parseCanonicalShortcut('Option+Command+M'), {
    accelerator: 'Alt+Command+M',
    identity: 'alt+command+m',
  })
  assert.equal(parseCanonicalShortcut('Shift+M'), null)
  assert.equal(parseCanonicalShortcut('M'), null)
  assert.equal(parseCanonicalShortcut('Command+NotAKey'), null)

  const dup = resolveShortcutBindings({
    toggleBar: 'Option+Command+1',
    toggleLive: 'Command+Alt+1',
    toggleDraw: 'Control+Option+D',
  })
  assert.equal(dup.invalid, null)
  assert.deepEqual([...dup.duplicates].sort(), ['toggleBar', 'toggleLive'])

  const invalid = resolveShortcutBindings({ toggleBar: 'M' })
  assert.equal(invalid.invalid, 'invalid shortcut for toggleBar')
})
