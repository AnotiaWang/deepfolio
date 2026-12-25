<script setup lang="ts">
  import type { NuxtError } from '#app'
  import { toClientErrorMessage } from '~~/shared/utils/redact'

  const props = defineProps<{
    error: NuxtError
  }>()

  const { t } = useI18n()

  const statusCode = computed(() => props.error?.statusCode || 500)
  const safeMessage = computed(() => {
    const raw = props.error?.statusMessage || props.error?.message || ''
    return raw ? toClientErrorMessage(raw) : t('appError.description')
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
            {{ t('appError.title') }}
          </h1>
        </div>
      </div>
      <p class="mb-6 break-words text-sm leading-relaxed text-[var(--ws-ink-secondary)]">
        {{ safeMessage }}
      </p>
      <div class="flex justify-end">
        <UButton color="primary" icon="i-lucide-arrow-left" @click="handleRecover">
          {{ t('appError.backHome') }}
        </UButton>
      </div>
    </section>
  </main>
</template>
