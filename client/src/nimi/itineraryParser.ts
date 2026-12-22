import { assignmentsApi, budgetApi, daysApi, packingApi, placesApi, tripsApi } from '../api/client'
import type { Day, Trip } from '../types'

export interface ParsedItineraryStop {
  name: string
  time?: string
  endTime?: string
  address?: string
  description?: string
  notes?: string
  lat?: number
  lng?: number
  category?: string
  estimatedCost?: number
}

export interface ParsedItineraryDay {
  title: string
  notes?: string
  stops: ParsedItineraryStop[]
}

export interface ParsedPackingItem {
  name: string
  category?: string
  quantity?: number
}

export interface ParsedConciergePlan {
  title?: string
  currency?: string
  days: ParsedItineraryDay[]
  packingItems: ParsedPackingItem[]
  tips: string[]
}

export interface ApplyPlanResult {
  tripId: number
  createdTrip: boolean
  daysAdded: number
  placesAdded: number
  assignmentsAdded: number
  packingAdded: number
  budgetAdded: number
}

export interface PlanCompletenessReport {
  isIncomplete: boolean
  hasTruncatedJson: boolean
  incompleteSections: string[]
}

const CITY_COORD_HINTS: Array<{ keywords: string[]; lat: number; lng: number }> = [
  { keywords: ['kyoto', 'gion', 'arashiyama', 'higashiyama', 'fushimi', 'kiyomizu', 'nishiki', 'kinkaku', 'uji'], lat: 35.0116, lng: 135.7681 },
  { keywords: ['osaka', 'dotonbori', 'namba', 'umeda', 'kuromon', 'shinsekai'], lat: 34.6937, lng: 135.5023 },
  { keywords: ['tokyo', 'shibuya', 'shinjuku', 'asakusa', 'ginza', 'akihabara', 'ueno', 'harajuku'], lat: 35.6762, lng: 139.6503 },
  { keywords: ['nara', 'todaiji', 'kasuga'], lat: 34.6851, lng: 135.8048 },
  { keywords: ['paris', 'montmartre', 'louvre', 'eiffel', 'marais'], lat: 48.8566, lng: 2.3522 },
  { keywords: ['london', 'soho', 'westminster', 'camden', 'shoreditch'], lat: 51.5072, lng: -0.1276 },
  { keywords: ['rome', 'trastevere', 'colosseum', 'vatican'], lat: 41.9028, lng: 12.4964 },
  { keywords: ['barcelona', 'gaudi', 'gothic quarter', 'rambla'], lat: 41.3874, lng: 2.1686 },
  { keywords: ['lisbon', 'alfama', 'belem', 'chiado'], lat: 38.7223, lng: -9.1393 },
  { keywords: ['seoul', 'myeongdong', 'hongdae', 'bukchon', 'gangnam'], lat: 37.5665, lng: 126.9780 },
  { keywords: ['taipei', 'jiufen', 'shilin', 'xinyi'], lat: 25.0330, lng: 121.5654 },
  { keywords: ['bangkok', 'yaowarat', 'wat arun', 'sukhumvit'], lat: 13.7563, lng: 100.5018 },
  { keywords: ['new york', 'manhattan', 'brooklyn', 'soho', 'central park'], lat: 40.7128, lng: -74.0060 },
  { keywords: ['reykjavik', 'iceland', 'golden circle'], lat: 64.1466, lng: -21.9426 },
  { keywords: ['zurich', 'interlaken', 'lucerne', 'switzerland'], lat: 47.3769, lng: 8.5417 },
]

function inferCoordinates(text: string, index: number, fallbackLat?: number | null, fallbackLng?: number | null): { lat: number; lng: number } | null {
  const lower = text.toLowerCase()
  for (const hint of CITY_COORD_HINTS) {
    if (hint.keywords.some((kw) => lower.includes(kw))) {
      // Gentle deterministic offset so multiple stops in the same city remain visually distinct on the map
      const angle = (index * 137.5 * Math.PI) / 180
      const radius = 0.004 + (index % 5) * 0.0025
      return {
        lat: Number((hint.lat + Math.sin(angle) * radius).toFixed(5)),
        lng: Number((hint.lng + Math.cos(angle) * radius).toFixed(5)),
      }
    }
  }
  if (typeof fallbackLat === 'number' && typeof fallbackLng === 'number') {
    const angle = (index * 137.5 * Math.PI) / 180
    const radius = 0.004 + (index % 5) * 0.002
    return {
      lat: Number((fallbackLat + Math.sin(angle) * radius).toFixed(5)),
      lng: Number((fallbackLng + Math.cos(angle) * radius).toFixed(5)),
    }
  }
  return null
}

function mapCategoryNameToId(name?: string): number {
  const lower = (name || '').toLowerCase()
  if (/food|drink|eat|market|ramen|sushi|cafe|coffee|dinner|lunch|breakfast|restaurant|bar|tea|matcha|izakaya|street food/.test(lower)) return 2
  if (/nature|park|garden|bamboo|mountain|hike|beach|lake|forest|trail|river/.test(lower)) return 3
  if (/hotel|ryokan|stay|hostel|check-in|resort|inn|accommodation/.test(lower)) return 4
  if (/train|station|flight|airport|shinkansen|bus|ferry|transit|subway|transport/.test(lower)) return 5
  if (/shop|souvenir|mall|boutique|craft|store/.test(lower)) return 6
  return 1
}

function asValidCoord(val: unknown, min: number, max: number): number | undefined {
  const num = typeof val === 'number' ? val : typeof val === 'string' && val.trim() ? Number(val) : Number.NaN
  if (Number.isFinite(num) && num >= min && num <= max) return num
  return undefined
}

function normalizeTime(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined
  const m = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(val.trim())
  if (!m) return undefined
  return `${m[1].padStart(2, '0')}:${m[2]}`
}

function tryParseJsonCandidate(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore parse error
  }
  return null
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fencedRegex.exec(text)) !== null) {
    const parsed = tryParseJsonCandidate(match[1].trim())
    if (parsed) return parsed
  }

  const firstBrace = text.indexOf('{')
  const lastBrace = text.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const parsed = tryParseJsonCandidate(text.slice(firstBrace, lastBrace + 1))
    if (parsed) return parsed
  }
  return null
}

function normalizeFromJson(obj: Record<string, unknown>): ParsedConciergePlan {
  const days: ParsedItineraryDay[] = []
  const rawDays = Array.isArray(obj.days) ? obj.days : Array.isArray(obj.itinerary) ? obj.itinerary : []
  for (let i = 0; i < rawDays.length; i++) {
    const rawDay = rawDays[i]
    if (!rawDay || typeof rawDay !== 'object') continue
    const d = rawDay as Record<string, unknown>
    const title = String(d.title || d.theme || d.name || `Day ${i + 1}`).trim()
    const notes = typeof d.notes === 'string' ? d.notes.trim() : typeof d.summary === 'string' ? d.summary.trim() : undefined
    const rawStops = Array.isArray(d.stops)
      ? d.stops
      : Array.isArray(d.activities)
        ? d.activities
        : Array.isArray(d.places)
          ? d.places
          : []
    const stops: ParsedItineraryStop[] = []
    for (const rawStop of rawStops) {
      if (typeof rawStop === 'string' && rawStop.trim()) {
        stops.push({ name: rawStop.trim() })
        continue
      }
      if (!rawStop || typeof rawStop !== 'object') continue
      const s = rawStop as Record<string, unknown>
      const name = String(s.name || s.title || s.place || '').trim()
      if (!name) continue
      const costRaw = s.estimatedCost ?? s.estimated_cost ?? s.cost ?? s.price
      const estimatedCost = typeof costRaw === 'number' && Number.isFinite(costRaw) && costRaw > 0 ? costRaw : undefined
      stops.push({
        name,
        time: normalizeTime(s.time ?? s.startTime ?? s.start_time),
        endTime: normalizeTime(s.endTime ?? s.end_time),
        address: typeof s.address === 'string' && s.address.trim() ? s.address.trim() : undefined,
        description: typeof s.description === 'string' && s.description.trim() ? s.description.trim() : undefined,
        notes: typeof s.notes === 'string' && s.notes.trim() ? s.notes.trim() : undefined,
        lat: asValidCoord(s.lat ?? s.latitude, -90, 90),
        lng: asValidCoord(s.lng ?? s.lon ?? s.longitude, -180, 180),
        category: typeof s.category === 'string' && s.category.trim() ? s.category.trim() : undefined,
        estimatedCost,
      })
    }
    if (title || stops.length > 0) {
      days.push({ title: title || `Day ${i + 1}`, notes, stops })
    }
  }

  const packingItems: ParsedPackingItem[] = []
  const rawPacking = Array.isArray(obj.packingItems)
    ? obj.packingItems
    : Array.isArray(obj.packing_items)
      ? obj.packing_items
      : Array.isArray(obj.packing)
        ? obj.packing
        : []
  for (const rawItem of rawPacking) {
    if (typeof rawItem === 'string' && rawItem.trim()) {
      packingItems.push({ name: rawItem.trim(), category: 'Essentials', quantity: 1 })
      continue
    }
    if (!rawItem || typeof rawItem !== 'object') continue
    const p = rawItem as Record<string, unknown>
    const name = String(p.name || p.item || '').trim()
    if (!name) continue
    packingItems.push({
      name,
      category: typeof p.category === 'string' && p.category.trim() ? p.category.trim() : 'Essentials',
      quantity: typeof p.quantity === 'number' && p.quantity > 0 ? Math.floor(p.quantity) : 1,
    })
  }

  const rawTips = Array.isArray(obj.tips)
    ? obj.tips
    : Array.isArray(obj.localTips)
      ? obj.localTips
      : Array.isArray(obj.local_tips)
        ? obj.local_tips
        : []
  const tips = rawTips
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean)

  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined,
    currency: typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim().toUpperCase() : undefined,
    days,
    packingItems,
    tips,
  }
}

function parseMarkdownFallback(text: string): ParsedConciergePlan {
  const lines = text.split(/\r?\n/)
  const days: ParsedItineraryDay[] = []
  const packingItems: ParsedPackingItem[] = []
  const tips: string[] = []
  let section: 'none' | 'day' | 'packing' | 'tips' = 'none'
  let currentDay: ParsedItineraryDay | null = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    const dayHeading = /^(?:#{1,4}\s*)?(?:\*\*)?Day\s+\d+\s*[:\-–—]?\s*(.*?)(?:\*\*)?$/i.exec(line)
    if (dayHeading) {
      const title = dayHeading[1]?.trim() || line.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim()
      currentDay = { title, stops: [] }
      days.push(currentDay)
      section = 'day'
      continue
    }

    if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:smart\s+)?packing(?:\s+list|\s+checklist|\s+items)?(?:\*\*)?:?$/i.test(line)) {
      section = 'packing'
      continue
    }

    if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:local\s+)?tips?(?:\s*&\s*notes)?(?:\*\*)?:?$/i.test(line)) {
      section = 'tips'
      continue
    }

    const bullet = /^(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.*)$/.exec(line)
    if (!bullet) continue
    const content = bullet[1].replace(/\*\*/g, '').trim()
    if (!content) continue

    if (section === 'packing') {
      const catMatch = /^([^:]{2,24}):\s+(.+)$/.exec(content)
      if (catMatch) {
        packingItems.push({ category: catMatch[1].trim(), name: catMatch[2].trim(), quantity: 1 })
      } else {
        packingItems.push({ category: 'Essentials', name: content, quantity: 1 })
      }
      continue
    }

    if (section === 'tips') {
      tips.push(content)
      continue
    }

    if (section === 'day' && currentDay) {
      const timePrefix = /^(\d{1,2}:\d{2})(?:\s*[-–—]\s*(\d{1,2}:\d{2}))?\s*[:\-–—]?\s*(.+)$/.exec(content)
      const startTime = timePrefix ? normalizeTime(timePrefix[1]) : undefined
      const endTime = timePrefix?.[2] ? normalizeTime(timePrefix[2]) : undefined
      const rest = timePrefix ? timePrefix[3].trim() : content
      const splitDesc = /^([^—–\-:]{2,70}?)\s*(?:—|–|:|\s-\s)\s*(.+)$/.exec(rest)
      currentDay.stops.push({
        name: splitDesc ? splitDesc[1].trim() : rest.slice(0, 80),
        time: startTime,
        endTime,
        description: splitDesc ? splitDesc[2].trim() : undefined,
      })
    }
  }

  return { days, packingItems, tips }
}

export function parseConciergeOutput(text: string): ParsedConciergePlan {
  const trimmed = text.trim()
  if (!trimmed) {
    return { days: [], packingItems: [], tips: [] }
  }
  const jsonObj = extractJsonObject(trimmed)
  if (jsonObj) {
    const parsed = normalizeFromJson(jsonObj)
    if (parsed.days.length > 0 || parsed.packingItems.length > 0 || parsed.tips.length > 0) {
      return parsed
    }
  }
  return parseMarkdownFallback(trimmed)
}

export function hasApplicablePlanContent(plan: ParsedConciergePlan): boolean {
  return plan.days.some((d) => d.stops.length > 0 || Boolean(d.title)) || plan.packingItems.length > 0
}

export function hasTruncatedJsonFence(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const fenceMatches = trimmed.match(/```/g)
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return true
  }
  const fencedJson = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fencedJson) {
    return tryParseJsonCandidate(fencedJson[1].trim()) === null
  }
  return false
}

export function analyzePlanCompleteness(
  output: string,
  plan: ParsedConciergePlan,
  mode: 'itinerary' | 'packing',
  streamStatus: 'idle' | 'streaming' | 'completed' | 'interrupted' | 'failed',
): PlanCompletenessReport {
  const truncatedJson = hasTruncatedJsonFence(output)
  const isInterruptedOrFailed = streamStatus === 'interrupted' || streamStatus === 'failed'
  const incompleteSections: string[] = []

  if (truncatedJson) {
    incompleteSections.push('Structured JSON block (truncated or invalid)')
  }

  if (isInterruptedOrFailed || truncatedJson) {
    if (mode === 'itinerary') {
      if (plan.days.length === 0) {
        incompleteSections.push('Day-by-day route & stops')
      } else if (plan.days.some((d) => d.stops.length === 0)) {
        incompleteSections.push('Stops on one or more planned days')
      }
      const hasBudgetEstimates = plan.days.some((d) =>
        d.stops.some((s) => typeof s.estimatedCost === 'number' && s.estimatedCost > 0),
      )
      if (!hasBudgetEstimates) {
        incompleteSections.push('Budget estimates')
      }
      if (plan.packingItems.length === 0) {
        incompleteSections.push('Packing recommendations')
      }
    } else {
      if (plan.packingItems.length === 0) {
        incompleteSections.push('Packing checklist')
      }
      if (plan.tips.length === 0) {
        incompleteSections.push('Local travel tips')
      }
    }
  } else if (streamStatus === 'completed' && !hasApplicablePlanContent(plan)) {
    incompleteSections.push(mode === 'itinerary' ? 'Day-by-day route & stops' : 'Packing checklist')
  }

  return {
    isIncomplete: isInterruptedOrFailed || truncatedJson || (streamStatus === 'completed' && !hasApplicablePlanContent(plan)),
    hasTruncatedJson: truncatedJson,
    incompleteSections,
  }
}

export interface ApplyConciergeOptions {
  activeTrip: Trip | null
  existingDays: Day[]
  existingPackingNames: string[]
  fallbackCoords?: { lat: number; lng: number } | null
  promptHint?: string
}

export async function applyConciergePlanToTrip(
  plan: ParsedConciergePlan,
  options: ApplyConciergeOptions,
): Promise<ApplyPlanResult> {
  let targetTripId: number
  let createdTrip = false
  let currentDays: Day[] = [...options.existingDays]

  if (options.activeTrip) {
    targetTripId = options.activeTrip.id
  } else {
    const today = new Date()
    const startDate = today.toISOString().slice(0, 10)
    const dayCount = Math.max(1, plan.days.length || 3)
    const endDt = new Date(today.getTime() + (dayCount - 1) * 86400000)
    const endDate = endDt.toISOString().slice(0, 10)
    const created = await tripsApi.create({
      title: plan.title || 'AI Planned Trip',
      description: plan.tips.slice(0, 2).join(' ') || 'Generated with TREK AI Travel Concierge.',
      start_date: startDate,
      end_date: endDate,
      currency: plan.currency || 'USD',
      day_count: dayCount,
    } as never)
    targetTripId = created.trip.id
    createdTrip = true
    const fetchedDays = await daysApi.list(targetTripId)
    currentDays = fetchedDays.days || []
  }

  let daysAdded = 0
  let placesAdded = 0
  let assignmentsAdded = 0
  let packingAdded = 0
  let budgetAdded = 0

  const coordSeedText = [plan.title, options.activeTrip?.title, options.promptHint].filter(Boolean).join(' ')
  let stopCounter = 0

  for (let i = 0; i < plan.days.length; i++) {
    const parsedDay = plan.days[i]
    let targetDay: Day

    if (createdTrip && i < currentDays.length) {
      targetDay = currentDays[i]
      await daysApi.update(targetTripId, targetDay.id, {
        title: parsedDay.title,
        notes: parsedDay.notes,
      })
    } else {
      const res = await daysApi.create(targetTripId, {
        dated: Boolean(options.activeTrip?.start_date),
        notes: parsedDay.notes,
      })
      targetDay = res.day
      daysAdded += 1
      if (parsedDay.title) {
        await daysApi.update(targetTripId, targetDay.id, {
          title: parsedDay.title,
          notes: parsedDay.notes,
        })
      }
      currentDays.push(targetDay)
    }

    for (const stop of parsedDay.stops) {
      stopCounter += 1
      const coords =
        typeof stop.lat === 'number' && typeof stop.lng === 'number'
          ? { lat: stop.lat, lng: stop.lng }
          : inferCoordinates(
              `${stop.name} ${stop.address || ''} ${parsedDay.title} ${coordSeedText}`,
              stopCounter,
              options.fallbackCoords?.lat,
              options.fallbackCoords?.lng,
            )

      const categoryId = mapCategoryNameToId(`${stop.category || ''} ${stop.name} ${stop.description || ''}`)
      const placeRes = await placesApi.create(targetTripId, {
        name: stop.name,
        description: stop.description || stop.notes || undefined,
        address: stop.address || undefined,
        lat: coords?.lat,
        lng: coords?.lng,
        category_id: categoryId,
        place_time: stop.time,
        end_time: stop.endTime,
        price: stop.estimatedCost,
        currency: plan.currency || options.activeTrip?.currency || 'USD',
      } as never)
      placesAdded += 1

      const assignRes = await assignmentsApi.create(targetTripId, targetDay.id, {
        place_id: placeRes.place.id,
        notes: stop.notes || stop.description || null,
      })
      assignmentsAdded += 1

      if (stop.time || stop.endTime) {
        await assignmentsApi.updateTime(targetTripId, assignRes.assignment.id, {
          place_time: stop.time ?? null,
          end_time: stop.endTime ?? null,
        })
      }

      if (stop.estimatedCost && stop.estimatedCost > 0) {
        await budgetApi.create(targetTripId, {
          name: stop.name,
          category: categoryId === 2 ? 'food' : categoryId === 4 ? 'accommodation' : categoryId === 5 ? 'transport' : 'activities',
          total_price: stop.estimatedCost,
          currency: plan.currency || options.activeTrip?.currency || 'USD',
        } as never)
        budgetAdded += 1
      }
    }
  }

  const seenPacking = new Set(options.existingPackingNames.map((n) => n.trim().toLowerCase()))
  const newPacking = plan.packingItems.filter((item) => {
    const key = item.name.trim().toLowerCase()
    if (!key || seenPacking.has(key)) return false
    seenPacking.add(key)
    return true
  })

  if (newPacking.length > 0) {
    await packingApi.bulkImport(
      targetTripId,
      newPacking.map((item) => ({
        name: item.name,
        category: item.category || 'Essentials',
        quantity: item.quantity || 1,
      })),
    )
    packingAdded = newPacking.length
  }

  return {
    tripId: targetTripId,
    createdTrip,
    daysAdded,
    placesAdded,
    assignmentsAdded,
    packingAdded,
    budgetAdded,
  }
}
