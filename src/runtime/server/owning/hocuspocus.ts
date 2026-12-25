// The Hocuspocus settings the owner needs: no store lock between servers, and no store of Hocuspocus's own, so only the owner's save writes.
export const HOCUSPOCUS_REDIS = { lockTimeout: 0 }

export const storeNothing = {
  async onStoreDocument() {},
}
