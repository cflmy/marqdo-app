import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PluginInventorySnapshot } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, IconPluginPinwheelOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import css from './Panels.module.css'

/** Same-origin artwork used on the workbench and the shell. */
export const BRAND_ICON = {
  light: '/mqdh/brand-light.png',
  dark: '/mqdh/brand-dark.png',
}

/**
 * Brand artwork in the dimensions supplied by each slot.
 * @param props - Mark dimensions and optional host CSS.
 * @returns Decorative Marqdo mark.
 */
export function MarqdoMark({ size, className }: HeroBrandMarkOwnerProps) {
  return <img className={className ? `${className} ${css.brandMark}` : css.brandMark} src={BRAND_ICON.light} width={size} height={size} alt="" />
}

/** Wordmark in the expanded sidebar. */
export function MarqdoName({ t }: PropsLocale<'mqdh'>) {
  return <span>{t('product')}</span>
}

/** Native sidebar glyph for the read-only Plugins panel. */
export function PluginsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconPluginPinwheelOutlineRegular size={size} />
}

/** Theme projection supplied by the shell to the same-origin workbench. */
export interface WorkbenchTheme {
  readonly hooks: {
    readonly workbenchScheme: HostObservable<ThemeSnapshot['active']['colorScheme']>
  }
}

/**
 * Open the workbench in the current application theme.
 * @param props - Localized title and the shell's resolved color scheme.
 * @returns The embedded workbench.
 */
export function Workbench({ t, useWorkbenchScheme }: PropsLocale<'mqdh'> & InjectFace<WorkbenchTheme>) {
  const scheme = useWorkbenchScheme(value => value)
  const frame = useRef<HTMLIFrameElement>(null)
  const syncScheme = useCallback(() => {
    const embedded = frame.current?.contentDocument
    if (embedded?.body?.hasAttribute('data-embedded')) {
      embedded.documentElement.setAttribute('data-mqdh-scheme', scheme)
    }
  }, [scheme])
  useLayoutEffect(syncScheme, [syncScheme])
  return <iframe
    ref={frame}
    className={css.workbench}
    title={t('marqdo')}
    src="/mqdh?embedded=1#ecosystem"
    onLoad={syncScheme}
  />
}

type Inventory = PluginInventorySnapshot['entries']

/** Read-only inventory callback injected by the browser plugin. */
export interface InventoryProps extends PropsLocale<'mqdh'> {
  readonly loadInventory: () => Promise<Inventory>
}

type InventoryState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly entries: Inventory }

/** The Host's configured plugin list without profile or package mutations. */
export function PluginInventory({ loadInventory, t }: InventoryProps) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<InventoryState>({ kind: 'loading' })
  useEffect(() => {
    let current = true
    setState({ kind: 'loading' })
    void loadInventory().then((entries) => {
      if (current) setState({ kind: 'ready', entries })
    }, () => {
      if (current) setState({ kind: 'failed' })
    })
    return () => { current = false }
  }, [attempt, loadInventory])
  return (
    <section className={css.inventory}>
      <h1>{t('plugins')}</h1>
      {state.kind === 'loading' && <p role="status">{t('loading')}</p>}
      {state.kind === 'failed' && <>
        <p role="alert">{t('failed')}</p>
        <Button onClick={() => { setAttempt(attempt + 1) }}>{t('retry')}</Button>
      </>}
      {state.kind === 'ready' && (state.entries.length > 0
        ? <ul>{state.entries.map(entry => (
          <li key={entry.entryId}>
            {entry.moduleName}
            <span>{t(!entry.enabled ? 'disabled' : entry.fiberPhase === 'failed' ? 'failedPlugin' : 'enabled')}</span>
          </li>
        ))}</ul>
        : <p>{t('empty')}</p>)}
    </section>
  )
}
