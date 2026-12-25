<template>
  <UApp :locale="uiLocale">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
  import { en, ko, nl, zh_cn } from '@nuxt/ui/locale'
  import { resolveUmamiScriptTag } from '~~/shared/utils/public-telemetry'

  const { locale } = useI18n()
  const runtimeConfig = useRuntimeConfig()
  const uiLocales = { en, ko, nl, zh: zh_cn } as const
  const uiLocale = computed(() => uiLocales[locale.value as keyof typeof uiLocales] ?? en)
  const umamiScriptTag = resolveUmamiScriptTag({
    umamiScriptUrl: runtimeConfig.public.umamiScriptUrl,
    umamiWebsiteId: runtimeConfig.public.umamiWebsiteId,
    version: runtimeConfig.public.version,
  })

  useHead({
    htmlAttrs: {
      lang: () => uiLocale.value.code,
    },
    title: 'DeepFolio',
    meta: [{ name: 'description', content: 'DeepFolio — Open-source Deep Research Workbench' }],
    link: [
      { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg', sizes: 'any' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
    ],
    script: umamiScriptTag ? [umamiScriptTag] : [],
  })
</script>
