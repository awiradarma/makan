import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { deleteObject, ref } from 'firebase/storage'
import { db, storage } from './firebase'
import { normalizeItemName } from './foodItems'
import { buildRestaurantId } from './restaurants'
import type { Order } from '@/types'

const CHUNK_SIZE = 400

async function deleteStorageUrlBestEffort(imageUrl?: string | null) {
  if (!imageUrl) return
  try {
    await deleteObject(ref(storage, imageUrl))
  } catch (err) {
    console.warn('Could not delete receipt image from storage:', err)
  }
}

/**
 * Deletes an order and reconciles its restaurant stats, food item counts,
 * and receipt image in Firebase Storage.
 */
export async function deleteOrderWithCleanup(order: Order) {
  await deleteDoc(doc(db, 'orders', order.id))
  await deleteStorageUrlBestEffort(order.image_url)

  const trimmedRest = order.restaurant_name?.trim()
  if (!trimmedRest) return

  const restId = buildRestaurantId(order.profile_id, trimmedRest)
  const restRef = doc(db, 'restaurants', restId)
  const restSnap = await getDoc(restRef)

  if (restSnap.exists()) {
    const remainingSnap = await getDocs(
      query(
        collection(db, 'orders'),
        where('profile_id', '==', order.profile_id),
        where('restaurant_name', '==', order.restaurant_name)
      )
    )

    const remainingOrders = remainingSnap.docs
    let latestMillis = 0
    remainingOrders.forEach((d) => {
      const data = d.data()
      const dt =
        data.ordered_at instanceof Timestamp
          ? data.ordered_at.toDate()
          : data.ordered_at
            ? new Date(data.ordered_at)
            : null
      if (dt && !isNaN(dt.getTime()) && dt.getTime() > latestMillis) {
        latestMillis = dt.getTime()
      }
    })

    const restUpdates: Record<string, unknown> = {
      order_count: remainingOrders.length,
      updated_at: serverTimestamp(),
    }
    if (latestMillis > 0) {
      restUpdates.last_ordered_at = Timestamp.fromDate(new Date(latestMillis))
    }
    await updateDoc(restRef, restUpdates)
  }

  if (order.status === 'confirmed' && Array.isArray(order.items) && order.items.length > 0) {
    const itemCounts = new Map<string, number>()
    for (const item of order.items) {
      if (!item.name?.trim()) continue
      const slug = normalizeItemName(item.name)
      const foodItemId = `${order.profile_id}_${restId}_${slug}`
      itemCounts.set(foodItemId, (itemCounts.get(foodItemId) || 0) + 1)
    }

    const ops: Array<(b: ReturnType<typeof writeBatch>) => void> = []
    for (const [foodItemId, decrementBy] of itemCounts.entries()) {
      const foodRef = doc(db, 'food_items', foodItemId)
      const foodSnap = await getDoc(foodRef)
      if (!foodSnap.exists()) continue
      const currentCount = Number(foodSnap.data().order_count || 0)
      if (currentCount <= decrementBy) {
        ops.push((b) => b.delete(foodRef))
      } else {
        ops.push((b) =>
          b.update(foodRef, {
            order_count: increment(-decrementBy),
            updated_at: serverTimestamp(),
          })
        )
      }
    }

    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
      const batch = writeBatch(db)
      ops.slice(i, i + CHUNK_SIZE).forEach((op) => op(batch))
      await batch.commit()
    }
  }
}

/**
 * Deletes all child data (orders, restaurants, food_items, and receipt images)
 * belonging to a profile before the profile document itself is removed.
 */
export async function deleteProfileChildData(profileId: string) {
  const [ordersSnap, restaurantsSnap, foodItemsSnap] = await Promise.all([
    getDocs(query(collection(db, 'orders'), where('profile_id', '==', profileId))),
    getDocs(query(collection(db, 'restaurants'), where('profile_id', '==', profileId))),
    getDocs(query(collection(db, 'food_items'), where('profile_id', '==', profileId))),
  ])

  await Promise.all(
    ordersSnap.docs.map((d) => deleteStorageUrlBestEffort(d.data().image_url))
  )

  const refs = [
    ...ordersSnap.docs.map((d) => d.ref),
    ...restaurantsSnap.docs.map((d) => d.ref),
    ...foodItemsSnap.docs.map((d) => d.ref),
  ]

  for (let i = 0; i < refs.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db)
    refs.slice(i, i + CHUNK_SIZE).forEach((r) => batch.delete(r))
    await batch.commit()
  }
}
