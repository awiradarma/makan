import { collection, getDocs, getDoc, query, where, writeBatch, doc, Timestamp, serverTimestamp, updateDoc } from 'firebase/firestore'
import { db } from './firebase'
import { normalizeItemName } from './foodItems'
import { buildRestaurantId } from './restaurants'
import type { Order } from '@/types'

export async function migrateExistingOrdersToFoodItems(profileId: string) {
  const ordersRef = collection(db, 'orders')
  const q = query(ordersRef, where('profile_id', '==', profileId), where('status', '==', 'confirmed'))
  const querySnapshot = await getDocs(q)
  
  const orders = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Order))
  
  // Aggregate food items across all orders
  const foodItemsMap: Record<string, {
    name: string,
    restaurant_name: string,
    restaurant_id: string,
    order_count: number,
    last_ordered_at: Date,
    rating?: number
  }> = {}

  for (const order of orders) {
    if (!order.restaurant_name?.trim()) continue
    if (!order.items || !Array.isArray(order.items)) continue
    if (!order.profile_id) continue

    const restaurantId = buildRestaurantId(order.profile_id, order.restaurant_name)
    
    // Ensure ordered_at is a valid Date
    let orderedAt: Date
    if (order.ordered_at instanceof Timestamp) {
      orderedAt = order.ordered_at.toDate()
    } else if (order.ordered_at) {
      orderedAt = new Date(order.ordered_at)
    } else {
      orderedAt = new Date(0)
    }

    if (isNaN(orderedAt.getTime())) {
      orderedAt = new Date(0)
    }

    for (const item of order.items) {
      if (!item.name?.trim()) continue
      
      const itemSlug = normalizeItemName(item.name)
      const foodItemId = `${order.profile_id}_${restaurantId}_${itemSlug}`
      
      const current = foodItemsMap[foodItemId] || {
        name: item.name.trim(),
        restaurant_name: order.restaurant_name.trim(),
        restaurant_id: restaurantId,
        order_count: 0,
        last_ordered_at: new Date(0)
      }
      
      current.order_count += 1
      if (orderedAt > current.last_ordered_at) {
        current.last_ordered_at = orderedAt
        // Take the rating from the most recent order if available
        if (item.rating !== undefined) {
          current.rating = item.rating
        }
      }
      
      foodItemsMap[foodItemId] = current
    }
  }

  // Batch write to food_items in chunks of 400
  const items = Object.entries(foodItemsMap)
  const chunkSize = 400
  for (let i = 0; i < items.length; i += chunkSize) {
    const batch = writeBatch(db)
    const chunk = items.slice(i, i + chunkSize)
    
    for (const [id, data] of chunk) {
      const ref = doc(db, 'food_items', id)
      batch.set(ref, {
        ...data,
        profile_id: profileId,
        last_ordered_at: Timestamp.fromDate(data.last_ordered_at),
        updated_at: serverTimestamp(),
      }, { merge: true })
    }
    
    await batch.commit()
  }

  return items.length
}

export async function geocodeExistingRestaurants(profileId: string) {
  const { geocodeAddress, sleep } = await import('./geocoding')
  const restaurantsRef = collection(db, 'restaurants')
  const q = query(restaurantsRef, where('profile_id', '==', profileId))
  const querySnapshot = await getDocs(q)
  
  let successCount = 0
  let attemptCount = 0
  
  for (const restaurantDoc of querySnapshot.docs) {
    const data = restaurantDoc.data()
    // Even if it has lat/lng, we might want to "refresh" if it looks suspicious 
    // but the user said "missing locations", so let's stick to that for now 
    // or provide an "overwrite" flag. Let's do missing for safety.
    if (data.address && (!data.lat || !data.lng)) {
      attemptCount++
      const coords = await geocodeAddress(data.address)
      if (coords) {
        await updateDoc(doc(db, 'restaurants', restaurantDoc.id), {
          ...coords,
          updated_at: serverTimestamp(),
        })
        successCount++
      }
      // Respect Nominatim usage policy (1 request/second)
      await sleep(1000)
    }
  }
  
  return { successCount, attemptCount }
}

export async function syncRestaurantDates(profileId: string) {
  const ordersRef = collection(db, 'orders')
  const q = query(ordersRef, where('profile_id', '==', profileId), where('status', '==', 'confirmed'))
  const querySnapshot = await getDocs(q)
  
  const restaurantStats: Record<string, { last_ordered_at: Date, order_count: number, name: string, tags: Set<string> }> = {}
  
  querySnapshot.docs.forEach(orderDoc => {
    const data = orderDoc.data()
    if (!data.restaurant_name) return
    
    const restId = buildRestaurantId(profileId, data.restaurant_name)
    
    let orderedAt: Date
    if (data.ordered_at instanceof Timestamp) {
      orderedAt = data.ordered_at.toDate()
    } else if (data.ordered_at) {
      orderedAt = new Date(data.ordered_at)
    } else {
      return
    }

    if (!restaurantStats[restId]) {
      restaurantStats[restId] = {
        name: data.restaurant_name.trim(),
        last_ordered_at: orderedAt,
        order_count: 0,
        tags: new Set<string>()
      }
    }
    
    restaurantStats[restId].order_count++
    if (orderedAt > restaurantStats[restId].last_ordered_at) {
      restaurantStats[restId].last_ordered_at = orderedAt
    }
    
    // Aggregate tags for fallback
    if (data.items) {
      data.items.forEach((it: any) => {
        it.tags?.forEach((t: string) => restaurantStats[restId].tags?.add(t))
      })
    }
  })

  // Update restaurants in chunks of 400 to stay under Firestore's 500-op batch limit
  const entries = Object.entries(restaurantStats)
  const chunkSize = 400

  for (let i = 0; i < entries.length; i += chunkSize) {
    const batch = writeBatch(db)
    const chunk = entries.slice(i, i + chunkSize)

    for (const [id, stats] of chunk) {
      const restRef = doc(db, 'restaurants', id)
      const restSnap = await getDoc(restRef)
      const currentData = restSnap.exists() ? restSnap.data() : null

      const updates: any = {
        profile_id: profileId, // Explicitly set profile_id
        last_ordered_at: Timestamp.fromDate(stats.last_ordered_at),
        order_count: stats.order_count,
        updated_at: serverTimestamp(),
      }

      // If restaurant has no tags, use aggregated ones
      if (stats.tags && stats.tags.size > 0 && (!currentData || !currentData.tags || currentData.tags.length === 0)) {
        updates.tags = Array.from(stats.tags)
      }

      batch.set(restRef, updates, { merge: true })
    }

    await batch.commit()
  }

  return entries.length
}
