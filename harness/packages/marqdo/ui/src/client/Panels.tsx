import { useCallback, useLayoutEffect, useRef } from 'react'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AccountLauncherBrandOwnerProps } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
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

/**
 * Product brand trigger inside the bottom-left sidebar account/settings launcher.
 * Keeps the user's real avatar and profile details inside the Account settings screen.
 * @param props - Sidebar expansion flag and localized copy.
 * @returns Branded icon and label for the account/settings entry.
 */
export function AccountBrandLauncher({ wide, t }: AccountLauncherBrandOwnerProps & PropsLocale<'mqdh'>) {
  return <>
    <MarqdoMark size={18} />
    {wide && <span className={css.launcherLabel}>{t('accountSettings')}</span>}
  </>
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
    src="/mqdh?embedded=1#overview"
    onLoad={syncScheme}
  />
}
