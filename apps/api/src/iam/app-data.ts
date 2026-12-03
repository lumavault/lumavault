import type { DbOrTx } from '#/db/index.js'

import type { IamApp } from './constants.js'

/**
 * What a media app tells IAM about its data, so IAM can act across apps without knowing app
 * details. An app module provides these through its appData field. Hooks are added here only
 * when a platform flow needs one.
 */
export interface AppDataHooks {
  app: IamApp
  /**
   * Bytes the app is bringing into its shared library outside upload reservations, such as
   * downloads with no stored file yet. Counted toward the shared library cap.
   */
  sharedLibraryInFlightBytes?(db: DbOrTx): Promise<bigint>
}
