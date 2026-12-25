import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

describe('error.vue and ArtifactPane.vue regression guards', () => {
  it('error.vue guards useI18n() in try/catch with te() and English fallbacks', () => {
    const source = readFileSync(new URL('../app/error.vue', import.meta.url), 'utf8')
    assert.match(source, /try\s*\{\s*const i18n = useI18n\(\)/)
    assert.match(source, /i18n\.te\(key\)\s*\?\s*i18n\.t\(key\)\s*:\s*FALLBACK_COPY\[key\]/)
    assert.match(source, /catch\s*\{/)
    assert.doesNotMatch(source, /const\s*\{\s*t\s*\}\s*=\s*useI18n\(\)/)
    assert.match(source, /toClientErrorMessage\(raw\)/)
  })

  it('ArtifactPane.vue cancels pendingFocusNodeId on tab switch and defines GraphView at module scope', () => {
    const source = readFileSync(
      new URL('../app/components/workspace/ArtifactPane.vue', import.meta.url),
      'utf8',
    )
    // Module-scope async component wrapper survives thread key switches.
    assert.match(
      source,
      /<script lang="ts">[\s\S]*import\s*\{\s*defineAsyncComponent\s*\}\s*from\s*'vue'[\s\S]*defineAsyncComponent\(\(\) => import\('\.\/GraphView\.vue'\)\)[\s\S]*<\/script>/,
    )
    // watch(graphView) checks activeTab === 'graph'.
    assert.match(
      source,
      /watch\(graphView,\s*\(instance\)\s*=>\s*\{\s*if \(!instance \|\| !pendingFocusNodeId\.value \|\| props\.activeTab !== 'graph'\) return/,
    )
    // activeTab watcher clears pendingFocusNodeId when leaving graph.
    assert.match(
      source,
      /if \(tab === 'graph'\) graphVisited\.value = true\s+else pendingFocusNodeId\.value = null/,
    )
    // focusNode re-checks activeTab === 'graph' after nextTick().
    assert.match(
      source,
      /pendingFocusNodeId\.value = nodeId\s+await nextTick\(\)\s+if \(props\.activeTab !== 'graph'\)/,
    )
  })
})
