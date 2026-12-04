/**
 * The Marqdo Harness bundle package.
 *
 * The package exists to declare `dsh.bundle.patch`; all runtime behavior comes
 * from the rows that patch inserts. It has no default export so the Loader does
 * not mistake it for a service plugin.
 *
 * @module @marqdo/mqdh-bundle
 */

/** Bundle packages mount only patch rows; the entry itself is inert. */
export function apply(): void {
  // Intentionally empty: this package ships composition, not runtime behavior.
}
