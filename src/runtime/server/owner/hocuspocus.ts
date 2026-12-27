// The Hocuspocus settings the owner needs: no store lock between servers, a room's load waiting a while for the state another server holds, and no store of Hocuspocus's own, so only the owner's save writes.
export const HOCUSPOCUS_REDIS = { lockTimeout: 0, awaitInitialSyncTimeout: 5000 }

export const storeNothing = {
  async onStoreDocument() {},
}
