<script setup lang="ts">
  import { useIntervalFn } from '@vueuse/core'
  // @ts-expect-error
  import semverGt from 'semver/functions/gt'
  import {
    parseRemoteVersionPayload,
    resolveUpdateCheckUrl,
  } from '~~/shared/utils/public-telemetry'

  const { t } = useI18n()
  const toast = useToast()
  const runtimeConfig = useRuntimeConfig()
  const { dismissUpdateVersion } = storeToRefs(useConfigStore())

  const updateCheckUrl = resolveUpdateCheckUrl(runtimeConfig.public.updateCheckUrl)
  const interval = 5 * 60 * 1000
  let lastCheck: Date | undefined

  const isNewerVersion = (remoteVersion: string, currentVersion: string) => {
    try {
      return Boolean(semverGt(remoteVersion, currentVersion))
    } catch {
      return false
    }
  }

  const checkUpdate = async () => {
    if (import.meta.dev || !updateCheckUrl) return
    if (lastCheck && new Date().getTime() - lastCheck.getTime() < interval) {
      return
    }
    lastCheck = new Date()
    try {
      const response: unknown = await $fetch(updateCheckUrl)
      const remoteVersion = parseRemoteVersionPayload(response)
      if (!remoteVersion) return

      const hasNewVersion = isNewerVersion(remoteVersion, runtimeConfig.public.version)
      if (hasNewVersion && dismissUpdateVersion.value !== remoteVersion) {
        toast.add({
          title: t('autoUpdate.newVersionTitle', [remoteVersion]),
          description: t('autoUpdate.newVersionDescription'),
          color: 'info',
          duration: 10_000,
          actions: [
            {
              label: t('autoUpdate.refresh'),
              color: 'info',
              onClick: () => {
                window.location.reload()
              },
            },
            {
              label: t('autoUpdate.dismiss'),
              color: 'info',
              variant: 'subtle',
              onClick: () => {
                dismissUpdateVersion.value = remoteVersion
              },
            },
          ],
        })
      }
    } catch {
      // Fail quietly so self-hosted or offline instances do not log noisy errors.
    }
  }

  if (!import.meta.dev && updateCheckUrl) {
    // Check for updates every 5 minutes
    const { pause, resume } = useIntervalFn(checkUpdate, interval, {
      immediate: true,
      immediateCallback: true,
    })

    // Pause checks while the page is hidden or unfocused
    const visibility = useDocumentVisibility()
    const focus = useWindowFocus()

    watch(
      [visibility, focus],
      ([visible, focused]) => {
        if (visible === 'visible' && focused) {
          resume()
        } else {
          pause()
        }
      },
      { immediate: true },
    )
  }
</script>

<template></template>
