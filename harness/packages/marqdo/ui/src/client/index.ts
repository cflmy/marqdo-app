/** Product-owned contributions to the inherited DSH shell. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { PluginInventorySnapshot } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { en, zh } from './locales.ts'
import { BRAND_ICON, MarqdoMark, MarqdoName, PluginInventory, PluginsIcon, Workbench, type WorkbenchTheme } from './Panels.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** MQDH brand and navigation copy. */
    mqdh: keyof typeof en
  }
}

const NS = 'mqdh'
const PLUGINS = 'plugins' as MainPanelId
const MARQDO = 'marqdo' as MainPanelId

/** Services used to register navigation, artwork and the read-only inventory. */
export const inject = ['slots', 'locale', 'remote', 'remote.pluginInventory', 'remoteAccess', 'theme']

/**
 * Add MQDH branding and the Marqdo entry to the existing shell.
 * @param ctx - Browser context for the product profile.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'mqdh: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.effect(() => {
    const icons = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'))
    const attributes = ['href', 'type'] as const
    const previous = icons.map(icon => attributes.map(attribute => icon.getAttribute(attribute)))
    const refresh = (): void => {
      const href = BRAND_ICON[ctx.theme.getTheme().active.colorScheme]
      for (const icon of icons) {
        icon.setAttribute('href', href)
        icon.setAttribute('type', 'image/png')
      }
    }
    refresh()
    const unsubscribe = ctx.on('theme/change', refresh)
    return () => {
      unsubscribe()
      icons.forEach((icon, index) => {
        attributes.forEach((attribute, i) => {
          const value = previous[index]?.[i]
          if (value === null || value === undefined) icon.removeAttribute(attribute)
          else icon.setAttribute(attribute, value)
        })
      })
    }
  }, 'mqdh: favicon')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, MarqdoMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', locale: NS }, MarqdoName))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, MarqdoMark))

  const workbenchScheme: WorkbenchTheme['hooks']['workbenchScheme'] = {
    getSnapshot: () => ctx.theme.getTheme().active.colorScheme,
    subscribe: listener => ctx.on('theme/change', listener),
  }
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main', key: MARQDO, locale: NS, inject: () => ({ hooks: { workbenchScheme } }),
    }, Workbench)
    yield ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({
        name: 'sidebar.panellist', id: MARQDO, order: 1, label: () => t('marqdo'),
      }, MarqdoMark))
  })

  const loadInventory = async (): Promise<PluginInventorySnapshot['entries']> => {
    const result = await ctx.remote.pluginInventory.list()
    if (!result.ok) throw new Error('Plugin inventory is unavailable')
    return result.value.entries
  }

  ctx.remoteAccess.whenAccess('pluginInventory/list', function* () {
    yield ctx.slots.inject('main', function* () {
      yield ctx.slots.register({
        name: 'main', key: PLUGINS, locale: NS, inject: () => ({ loadInventory }),
      }, PluginInventory)
      yield ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({
          name: 'sidebar.panellist', id: PLUGINS, order: 0, label: () => t('plugins'),
        }, PluginsIcon))
    })
  })
}
