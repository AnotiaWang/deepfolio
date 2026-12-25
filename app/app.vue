<template>
  <UApp :locale="uiLocale">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
  import { en, ko, nl, zh_cn } from '@nuxt/ui/locale'
  import { buildSeoHeadMeta, resolveUmamiScriptTag } from '~~/shared/utils/public-telemetry'

  const { locale, t } = useI18n()
  const runtimeConfig = useRuntimeConfig()
  const uiLocales = { en, ko, nl, zh: zh_cn } as const
  const uiLocale = computed(() => uiLocales[locale.value as keyof typeof uiLocales] ?? en)
  const umamiScriptTag = resolveUmamiScriptTag({
    umamiScriptUrl: runtimeConfig.public.umamiScriptUrl,
    umamiWebsiteId: runtimeConfig.public.umamiWebsiteId,
    version: runtimeConfig.public.version,
  })

  const seoTitle = 'DeepFolio — Open-source Deep Research Workbench'
  const seoDescription = computed(
    () => t('index.projectDescription').split('\n')[0]?.trim() || seoTitle,
  )
  const seoHead = computed(() =>
    buildSeoHeadMeta({
      title: seoTitle,
      description: seoDescription.value,
      siteUrl: runtimeConfig.public.siteUrl,
    }),
  )

  useHead({
    htmlAttrs: {
      lang: () => uiLocale.value.code,
    },
    title: seoTitle,
    meta: () => seoHead.value.meta,
    link: () => [
      { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg', sizes: 'any' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
      ...seoHead.value.link,
    ],
    script: umamiScriptTag ? [umamiScriptTag] : [],
  })
</script>
