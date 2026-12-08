/**
 * Minimal in-memory stand-in for the parts of `firebase/firestore` used by the app.
 *
 * Usage in a test file:
 *   vi.mock('firebase/firestore', async () => await import('../helpers/fakeFirestore'))
 *   vi.mock('@/lib/firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {} }))
 *
 * It supports: where (==, !=, <, <=, >, >=, in, array-contains), orderBy, limit,
 * set (with merge), update (with dotted paths), delete, increment / serverTimestamp /
 * deleteField sentinels, batched writes (with Firestore's 500-op limit) and live onSnapshot.
 */

type Data = Record<string, any>

const store = new Map<string, Map<string, Data>>()
const listeners = new Set<() => void>()

export const BATCH_LIMIT = 500

// ---- Timestamp -------------------------------------------------------------
export class Timestamp {
  constructor(public seconds: number, public nanoseconds: number) {}
  static fromDate(d: Date) {
    const ms = d.getTime()
    return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6)
  }
  static fromMillis(ms: number) {
    return Timestamp.fromDate(new Date(ms))
  }
  static now() {
    return Timestamp.fromDate(new Date())
  }
  toDate() {
    return new Date(this.toMillis())
  }
  toMillis() {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6)
  }
}

// ---- Sentinels -------------------------------------------------------------
class Sentinel {
  constructor(public kind: 'increment' | 'serverTimestamp' | 'delete', public value?: number) {}
}
export const increment = (n: number) => new Sentinel('increment', n)
export const serverTimestamp = () => new Sentinel('serverTimestamp')
export const deleteField = () => new Sentinel('delete')

// ---- helpers ---------------------------------------------------------------
const isPlainObject = (v: any) =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype

function clone(v: any): any {
  if (v instanceof Timestamp || v instanceof Sentinel) return v
  if (v instanceof Date) return new Date(v.getTime())
  if (Array.isArray(v)) return v.map(clone)
  if (isPlainObject(v)) {
    const out: Data = {}
    for (const k of Object.keys(v)) out[k] = clone(v[k])
    return out
  }
  return v
}

function resolveValue(existing: any, incoming: any): any {
  if (incoming instanceof Sentinel) {
    if (incoming.kind === 'increment') return (typeof existing === 'number' ? existing : 0) + (incoming.value ?? 0)
    if (incoming.kind === 'serverTimestamp') return Timestamp.now()
    return undefined
  }
  return clone(incoming)
}

function assertNoUndefined(data: Data, path = '') {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) throw new Error(`Unsupported field value: undefined (found in field ${path}${k})`)
    if (isPlainObject(v)) assertNoUndefined(v, `${path}${k}.`)
  }
}

function deepMerge(target: Data, incoming: Data): Data {
  const out = clone(target)
  for (const [k, v] of Object.entries(incoming)) {
    if (v instanceof Sentinel && v.kind === 'delete') {
      delete out[k]
    } else if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else {
      out[k] = resolveValue(out[k], v)
    }
  }
  return out
}

function applyUpdate(target: Data, incoming: Data): Data {
  const out = clone(target)
  for (const [key, v] of Object.entries(incoming)) {
    const parts = key.split('.')
    let cursor = out
    for (let i = 0; i < parts.length - 1; i++) {
      if (!isPlainObject(cursor[parts[i]])) cursor[parts[i]] = {}
      cursor = cursor[parts[i]]
    }
    const last = parts[parts.length - 1]
    if (v instanceof Sentinel && v.kind === 'delete') delete cursor[last]
    else cursor[last] = resolveValue(cursor[last], v)
  }
  return out
}

function coll(name: string) {
  if (!store.has(name)) store.set(name, new Map())
  return store.get(name)!
}

function notify() {
  listeners.forEach((l) => l())
}

// ---- test-facing helpers ---------------------------------------------------
const failNext = new Map<string, Error>()
/** Make the next call of the given operation (e.g. 'addDoc', 'updateDoc', 'getDoc') reject once. */
export function __failNext(op: string, error: Error = new Error(`fakeFirestore: ${op} failed`)) {
  failNext.set(op, error)
}
function maybeFail(op: string) {
  const e = failNext.get(op)
  if (e) {
    failNext.delete(op)
    throw e
  }
}

export function __reset() {
  store.clear()
  listeners.clear()
  failNext.clear()
}
export function __seed(collection: string, id: string, data: Data) {
  coll(collection).set(id, deepMerge({}, data))
  notify()
}
export function __get(collection: string, id: string): Data | undefined {
  const d = store.get(collection)?.get(id)
  return d ? clone(d) : undefined
}
export function __all(collection: string): Array<Data & { id: string }> {
  return [...(store.get(collection)?.entries() ?? [])].map(([id, d]) => ({ id, ...clone(d) }))
}

// ---- references ------------------------------------------------------------
export const doc = (_db: any, collectionName: string, id: string) => ({
  __type: 'doc' as const,
  collection: collectionName,
  id,
})
export const collection = (_db: any, name: string) => ({ __type: 'collection' as const, name })
export const where = (field: string, op: string, value: any) => ({ __type: 'where' as const, field, op, value })
export const orderBy = (field: string, dir: 'asc' | 'desc' = 'asc') => ({ __type: 'orderBy' as const, field, dir })
export const limit = (n: number) => ({ __type: 'limit' as const, n })
export const query = (c: { name: string }, ...constraints: any[]) => ({
  __type: 'query' as const,
  name: c.name,
  constraints,
})
export type QueryConstraint = any

// ---- snapshots -------------------------------------------------------------
function docSnap(collectionName: string, id: string) {
  const data = store.get(collectionName)?.get(id)
  return {
    id,
    ref: doc(null, collectionName, id),
    exists: () => data !== undefined,
    data: () => (data ? clone(data) : undefined),
  }
}

const sortable = (v: any) => (v instanceof Timestamp ? v.toMillis() : v instanceof Date ? v.getTime() : v)

function matches(data: Data, w: { field: string; op: string; value: any }) {
  const actual = sortable(data[w.field])
  const expected = sortable(w.value)
  switch (w.op) {
    case '==':
      return actual === expected
    case '!=':
      return actual !== expected
    case '<':
      return actual < expected
    case '<=':
      return actual <= expected
    case '>':
      return actual > expected
    case '>=':
      return actual >= expected
    case 'in':
      return Array.isArray(w.value) && w.value.includes(data[w.field])
    case 'array-contains':
      return Array.isArray(data[w.field]) && data[w.field].includes(w.value)
    default:
      throw new Error(`fakeFirestore: unsupported operator ${w.op}`)
  }
}

function runQuery(q: { name: string; constraints: any[] }) {
  let rows = [...coll(q.name).entries()].map(([id, data]) => ({ id, data }))
  for (const c of q.constraints) if (c.__type === 'where') rows = rows.filter((r) => matches(r.data, c))
  const order = q.constraints.filter((c) => c.__type === 'orderBy')
  if (order.length) {
    // Firestore excludes docs missing an orderBy field
    rows = rows.filter((r) => order.every((o) => r.data[o.field] !== undefined))
    rows.sort((a, b) => {
      for (const o of order) {
        const av = sortable(a.data[o.field])
        const bv = sortable(b.data[o.field])
        if (av < bv) return o.dir === 'asc' ? -1 : 1
        if (av > bv) return o.dir === 'asc' ? 1 : -1
      }
      return 0
    })
  }
  const lim = q.constraints.find((c) => c.__type === 'limit')
  if (lim) rows = rows.slice(0, lim.n)
  const docs = rows.map((r) => docSnap(q.name, r.id))
  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    metadata: { fromCache: false },
    forEach: (fn: (d: (typeof docs)[number]) => void) => docs.forEach(fn),
  }
}

const asQuery = (q: any) => (q.__type === 'collection' ? { name: q.name, constraints: [] } : q)

export const getDoc = async (ref: { collection: string; id: string }) => {
  maybeFail('getDoc')
  return docSnap(ref.collection, ref.id)
}
export const getDocs = async (q: any) => {
  maybeFail('getDocs')
  return runQuery(asQuery(q))
}

export function onSnapshot(target: any, cb: (snap: any) => void) {
  const emit = () => {
    if (target.__type === 'doc') cb(docSnap(target.collection, target.id))
    else cb(runQuery(asQuery(target)))
  }
  const listener = () => emit()
  listeners.add(listener)
  Promise.resolve().then(() => listeners.has(listener) && emit())
  return () => {
    listeners.delete(listener)
  }
}

// ---- writes ----------------------------------------------------------------
type Op =
  | { type: 'set'; ref: any; data: Data; merge: boolean }
  | { type: 'update'; ref: any; data: Data }
  | { type: 'delete'; ref: any }

function applyOp(op: Op) {
  const c = coll(op.ref.collection)
  if (op.type === 'delete') {
    c.delete(op.ref.id)
    return
  }
  assertNoUndefined(op.data)
  const existing = c.get(op.ref.id)
  if (op.type === 'set') {
    c.set(op.ref.id, op.merge && existing ? deepMerge(existing, op.data) : deepMerge({}, op.data))
  } else {
    if (!existing) throw new Error(`No document to update: ${op.ref.collection}/${op.ref.id}`)
    c.set(op.ref.id, applyUpdate(existing, op.data))
  }
}

export const setDoc = async (ref: any, data: Data, options?: { merge?: boolean }) => {
  maybeFail('setDoc')
  applyOp({ type: 'set', ref, data, merge: !!options?.merge })
  notify()
}
export const addDoc = async (c: { name: string }, data: Data) => {
  maybeFail('addDoc')
  const id = `auto_${Math.random().toString(36).slice(2, 10)}`
  applyOp({ type: 'set', ref: doc(null, c.name, id), data, merge: false })
  notify()
  return doc(null, c.name, id)
}
export const updateDoc = async (ref: any, data: Data) => {
  maybeFail('updateDoc')
  applyOp({ type: 'update', ref, data })
  notify()
}
export const deleteDoc = async (ref: any) => {
  maybeFail('deleteDoc')
  applyOp({ type: 'delete', ref })
  notify()
}

export function writeBatch(_db?: any) {
  const ops: Op[] = []
  return {
    set: (ref: any, data: Data, options?: { merge?: boolean }) => {
      ops.push({ type: 'set', ref, data, merge: !!options?.merge })
    },
    update: (ref: any, data: Data) => {
      ops.push({ type: 'update', ref, data })
    },
    delete: (ref: any) => {
      ops.push({ type: 'delete', ref })
    },
    commit: async () => {
      maybeFail('commit')
      if (ops.length > BATCH_LIMIT) {
        throw new Error(`maximum ${BATCH_LIMIT} writes allowed per request (got ${ops.length})`)
      }
      // atomic: validate on a snapshot, then apply
      const backup = new Map([...store.entries()].map(([k, v]) => [k, new Map(v)]))
      try {
        ops.forEach(applyOp)
      } catch (e) {
        store.clear()
        backup.forEach((v, k) => store.set(k, v))
        throw e
      }
      notify()
    },
  }
}

// ---- unused-but-imported symbols -------------------------------------------
export const getFirestore = () => ({})
export const enableIndexedDbPersistence = async () => {}
