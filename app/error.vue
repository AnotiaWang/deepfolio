<script setup lang="ts">
  import type { NuxtError } from '#app'
  import { toClientErrorMessage } from '~~/shared/utils/redact'

  const FALLBACK_COPY = {
    'appError.title': 'Something went wrong',
    'appError.description': 'An unexpected error occurred. You can return to the home screen.',
    'appError.backHome': 'Back to home',
  } as const

  const props = defineProps<{
    error: NuxtError
  }>()

  let translate: (key: keyof typeof FALLBACK_COPY) => string = (key) => FALLBACK_COPY[key]
  try {
    const i18n = useI18n()
    translate = (key) => (i18n.te(key) ? i18n.t(key) : FALLBACK_COPY[key])
  } catch {
    // Error page may render before @nuxtjs/i18n finishes installing.
  }

  const statusCode = computed(() => props.error?.statusCode || 500)
  const safeMessage = computed(() => {
    const raw = props.error?.statusMessage || props.error?.message || ''
    return raw ? toClientErrorMessage(raw) : translate('appError.description')
  })

  function handleRecover() {
    void clearError({ redirect: '/' })
  }
</script>

<template>
  <main
    class="flex min-h-screen items-center justify-center bg-[var(--ws-canvas)] px-4 py-12 text-[var(--ws-ink)]"
  >
    <section
      role="alert"
      class="w-full max-w-md rounded-2xl border border-[var(--ws-border)] bg-[var(--ws-surface)] p-6 shadow-sm sm:p-8"
    >
      <div class="mb-4 flex items-center gap-3">
        <span
          class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--ws-accent-error-soft)] text-[var(--ws-accent-error)]"
          aria-hidden="true"
        >
          <UIcon name="i-lucide-triangle-alert" class="size-5" />
        </span>
        <div class="min-w-0">
          <p class="text-xs font-medium text-[var(--ws-ink-muted)]">
            {{ statusCode }}
          </p>
          <h1 class="text-lg font-semibold leading-tight text-[var(--ws-ink)]">
            {{ translate('appError.title') }}
          </h1>
        </div>
      </div>
      <p class="mb-6 break-words text-sm leading-relaxed text-[var(--ws-ink-secondary)]">
        {{ safeMessage }}
      </p>
      <div class="flex justify-end">
        <UButton color="primary" icon="i-lucide-arrow-left" @click="handleRecover">
          {{ translate('appError.backHome') }}
        </UButton>
      </div>
    </section>
  </main>
</template>
