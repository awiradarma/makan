/**
 * Tiny in-memory fake of the firebase-admin Firestore surface used by the Cloud Functions.
 */
type Data = Record<string, any>

export class FakeTimestamp {
  constructor(public ms: number) {}
  static fromDate(d: Date) {
    return new FakeTimestamp(d.getTime())
  }
  static now() {
    return new FakeTimestamp(Date.now())
  }
  toDate() {
    return new Date(this.ms)
  }
}
export const SERVER_TS = { __serverTimestamp: true }

export function createAdminFake() {
  const store = new Map<string, Map<string, Data>>()
  const coll = (n: string) => {
    if (!store.has(n)) store.set(n, new Map())
    return store.get(n)!
  }
  let autoId = 0

  const docRef = (c: string, id: string) => ({
    id,
    async get() {
      const d = coll(c).get(id)
      return { exists: d !== undefined, id, data: () => d }
    },
    async set(data: Data) {
      coll(c).set(id, { ...data })
    },
    async update(data: Data) {
      const cur = coll(c).get(id)
      if (!cur) throw new Error(`NOT_FOUND ${c}/${id}`)
      coll(c).set(id, { ...cur, ...data })
    },
  })

  const query = (c: string, filters: Array<[string, any]>, lim?: number) => ({
    where: (f: string, op: string, v: any) => {
      if (op !== '==') throw new Error('only == supported')
      return query(c, [...filters, [f, v]], lim)
    },
    limit: (n: number) => query(c, filters, n),
    async get() {
      let rows = [...coll(c).entries()].filter(([, d]) => filters.every(([f, v]) => d[f] === v))
      if (lim !== undefined) rows = rows.slice(0, lim)
      const docs = rows.map(([id, d]) => ({ id, data: () => d, exists: true }))
      return { empty: docs.length === 0, docs }
    },
  })

  const firestore: any = () => ({
    collection: (name: string) => ({
      doc: (id: string) => docRef(name, id),
      add: async (data: Data) => {
        const id = `auto${++autoId}`
        coll(name).set(id, { ...data })
        return { id }
      },
      where: (f: string, op: string, v: any) => query(name, []).where(f, op, v),
    }),
  })
  firestore.Timestamp = FakeTimestamp
  firestore.FieldValue = { serverTimestamp: () => SERVER_TS }

  return {
    firestore,
    seed: (c: string, id: string, data: Data) => coll(c).set(id, { ...data }),
    get: (c: string, id: string) => coll(c).get(id),
    all: (c: string) => [...coll(c).entries()].map(([id, d]) => ({ id, ...d })),
  }
}
