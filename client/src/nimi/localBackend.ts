import axios, { AxiosError, type AxiosAdapter, type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import Dexie, { type Table } from 'dexie'
import type {
  Accommodation,
  Assignment,
  BudgetItem,
  Category,
  Day,
  DayNote,
  PackingBag,
  PackingItem,
  Place,
  Reservation,
  Settings,
  Tag,
  TodoItem,
  Trip,
  TripFile,
  TripMember,
  User,
} from '../types'

const STORAGE_DB_NAME = 'trek_nimi_local_v1'
const SNAPSHOT_KEY = 'workspace_v1'
const LOCAL_STORAGE_FALLBACK_KEY = 'trek_nimi_local_workspace_v1'

interface KvRow {
  key: string
  value: WorkspaceState
}

class TrekLocalBackendDb extends Dexie {
  kv!: Table<KvRow, string>

  constructor() {
    super(STORAGE_DB_NAME)
    this.version(1).stores({
      kv: 'key',
    })
  }
}

export interface LocalTripRecord extends Trip {
  days_order?: number[]
}

export interface WorkspaceState {
  version: number
  nextId: number
  user: User
  settings: Partial<Settings>
  categories: Category[]
  tags: Tag[]
  trips: LocalTripRecord[]
  days: Record<number, Day[]>
  places: Record<number, Place[]>
  packingItems: Record<number, PackingItem[]>
  packingBags: Record<number, PackingBag[]>
  todoItems: Record<number, TodoItem[]>
  budgetItems: Record<number, BudgetItem[]>
  reservations: Record<number, Reservation[]>
  accommodations: Record<number, Accommodation[]>
  files: Record<number, TripFile[]>
  tripTags: Record<number, Tag[]>
  tripAddons: Record<number, Record<string, boolean | null>>
}

const DEFAULT_USER: User = {
  id: 1,
  username: 'Traveler',
  email: 'traveler@local.trek',
  role: 'admin',
  avatar_url: null,
  maps_api_key: null,
  created_at: '2026-01-01T00:00:00.000Z',
  mfa_enabled: false,
  must_change_password: false,
}

const DEFAULT_CATEGORIES: Category[] = [
  { id: 1, name: 'Sightseeing', color: '#2563eb', icon: 'landmark' },
  { id: 2, name: 'Food & Drink', color: '#ea580c', icon: 'utensils' },
  { id: 3, name: 'Nature & Parks', color: '#16a34a', icon: 'trees' },
  { id: 4, name: 'Accommodation', color: '#7c3aed', icon: 'bed' },
  { id: 5, name: 'Transport', color: '#0891b2', icon: 'train' },
  { id: 6, name: 'Shopping', color: '#db2777', icon: 'shopping-bag' },
]

const GLOBAL_ADDONS = [
  { id: 'packing', name: 'Lists', type: 'trip', icon: 'Briefcase', enabled: true },
  { id: 'budget', name: 'Costs', type: 'trip', icon: 'Wallet', enabled: true },
  { id: 'files', name: 'Files', type: 'trip', icon: 'Folder', enabled: true },
  { id: 'atlas', name: 'Atlas', type: 'global', icon: 'Globe', enabled: true },
  { id: 'collections', name: 'Places', type: 'global', icon: 'Bookmark', enabled: true },
]

const TRIP_ADDON_CATALOG = [
  { id: 'packing', name: 'Lists', icon: 'Briefcase', instanceEnabled: true },
  { id: 'budget', name: 'Costs', icon: 'Wallet', instanceEnabled: true },
  { id: 'files', name: 'Files', icon: 'Folder', instanceEnabled: true },
  { id: 'collab', name: 'Collaboration', icon: 'Users', instanceEnabled: false },
  { id: 'roadtrip', name: 'Road Trip', icon: 'Car', instanceEnabled: false },
  { id: 'tours', name: 'Tours', icon: 'Compass', instanceEnabled: false },
]

function addDaysIso(baseIso: string, offset: number): string {
  const [y, m, d] = baseIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y || 2026, (m || 11) - 1, (d || 12) + offset))
  return dt.toISOString().slice(0, 10)
}

// Local visits copy the place's defaults on creation. An explicit null then
// means this visit is untimed, even if another visit still uses the defaults.
type VisitTimes = Pick<Assignment, 'assignment_time' | 'assignment_end_time'>

export function localVisitTimes(place: Pick<Place, 'place_time' | 'end_time'>, visit: VisitTimes = {}) {
  const { assignment_time = place.place_time ?? null, assignment_end_time = place.end_time ?? null } = visit
  return { place_time: assignment_time, end_time: assignment_end_time }
}

function makePlaceProjection(place: Place, visit?: VisitTimes) {
  return {
    id: place.id,
    name: place.name,
    description: place.description ?? null,
    lat: place.lat ?? null,
    lng: place.lng ?? null,
    address: place.address ?? null,
    category_id: place.category_id ?? null,
    price: place.price ?? null,
    currency: place.currency ?? null,
    ...localVisitTimes(place, visit),
    duration_minutes: place.duration_minutes ?? null,
    notes: place.notes ?? null,
    image_url: place.image_url ?? null,
    category: place.category ?? null,
    tags: place.tags ?? [],
  }
}

function resolveCategory(categories: Category[], categoryId: number | null | undefined) {
  if (!categoryId) return null
  const found = categories.find((c) => c.id === categoryId)
  return found ? { id: found.id, name: found.name, color: found.color ?? null, icon: found.icon ?? null } : null
}

export function createSeedWorkspace(): WorkspaceState {
  const now = new Date().toISOString()
  const startDate = '2026-11-12'
  const endDate = '2026-11-15'
  const categories = DEFAULT_CATEGORIES.map((c) => ({ ...c }))

  const mkPlace = (
    id: number,
    name: string,
    lat: number,
    lng: number,
    categoryId: number,
    address: string,
    description: string,
    placeTime: string,
    endTime: string,
    price?: number | null,
  ): Place => ({
    id,
    trip_id: 1,
    name,
    description,
    lat,
    lng,
    address,
    category_id: categoryId,
    category: resolveCategory(categories, categoryId),
    price: price ?? null,
    currency: price != null ? 'JPY' : null,
    place_time: placeTime,
    end_time: endTime,
    duration_minutes: 90,
    notes: null,
    image_url: null,
    tags: [],
    created_at: now,
    updated_at: now,
  })

  const places: Place[] = [
    mkPlace(101, 'Kiyomizu-dera Temple', 34.9949, 135.7850, 1, '1-294 Kiyomizu, Higashiyama Ward, Kyoto', 'Iconic wooden stage overlooking brilliant red autumn maples and Kyoto skyline.', '08:30', '10:30', 500),
    mkPlace(102, 'Nishiki Market', 35.0050, 135.7649, 2, '609 Nishidaimonjicho, Nakagyo Ward, Kyoto', 'Five-block covered street food arcade known as Kyoto’s Kitchen — try yuba, matcha sweets, and skewered octopus.', '12:00', '14:00', 2500),
    mkPlace(103, 'Gion & Hanamikoji Street', 35.0037, 135.7751, 1, 'Gionmachi Minamigawa, Higashiyama Ward, Kyoto', 'Lantern-lit wooden machiya teahouses and historic stone alleys at dusk.', '17:00', '19:30', null),
    mkPlace(104, 'Arashiyama Bamboo Grove', 35.0170, 135.6713, 3, 'Sagaogurayama Tabuchiyamacho, Ukyo Ward, Kyoto', 'Towering green bamboo path — arrive early morning for tranquil light and photographs.', '08:00', '09:30', null),
    mkPlace(105, 'Tenryu-ji Temple & Sogenchi Garden', 35.0157, 135.6738, 1, '68 Sagatenryuji Susukinobabacho, Ukyo Ward, Kyoto', 'UNESCO World Heritage Zen temple framed by autumn colors on Arashiyama mountain.', '09:45', '11:15', 800),
    mkPlace(106, 'Kinkaku-ji (Golden Pavilion)', 35.0394, 135.7292, 1, '1 Kinkakujicho, Kita Ward, Kyoto', 'Gold-leaf Zen pavilion mirrored across Kyoko-chi pond.', '14:00', '15:30', 500),
    mkPlace(107, 'Fushimi Inari Taisha', 34.9671, 135.7727, 1, '68 Fukakusa Yabunouchicho, Fushimi Ward, Kyoto', 'Thousands of vermilion torii gates winding through cedar forest up Mount Inari.', '07:30', '10:00', null),
    mkPlace(108, 'Byodoin Temple & Uji Matcha Street', 34.8893, 135.8077, 2, '116 Uji Renge, Uji, Kyoto', 'Phoenix Hall surrounded by lotus pond, followed by ceremonial Uji matcha tastings along Omotesando.', '12:30', '15:30', 1800),
    mkPlace(109, 'Osaka Castle Park', 34.6873, 135.5262, 3, '1-1 Osakajo, Chuo Ward, Osaka', 'Stone moats, golden ginkgo avenues, and panoramic city views from the main tower.', '09:30', '11:30', 600),
    mkPlace(110, 'Kuromon Ichiba Market', 34.6654, 135.5065, 2, '2-4-1 Nipponbashi, Chuo Ward, Osaka', 'Lively covered market serving fresh sashimi, grilled scallops, and wagyu skewers.', '12:30', '14:00', 3000),
    mkPlace(111, 'Dotonbori Canal & Hozenji Yokocho', 34.6687, 135.5013, 2, 'Dotonbori, Chuo Ward, Osaka', 'Neon canal promenade for takoyaki, okonomiyaki, and quiet moss-covered Hozenji alley.', '17:30', '20:30', 3500),
  ]

  const placeById = new Map(places.map((p) => [p.id, p]))
  const mkAssign = (id: number, dayId: number, placeId: number, orderIndex: number, notes?: string): Assignment => {
    const p = placeById.get(placeId)!
    return {
      id,
      day_id: dayId,
      place_id: placeId,
      order_index: orderIndex,
      notes: notes ?? null,
      assignment_time: p.place_time ?? null,
      assignment_end_time: p.end_time ?? null,
      end_day: false,
      route_excluded: false,
      participants: [],
      created_at: now,
      place: makePlaceProjection(p),
    }
  }

  const days: Day[] = [
    {
      id: 11,
      trip_id: 1,
      day_number: 1,
      date: addDaysIso(startDate, 0),
      title: 'Higashiyama & Gion',
      notes: 'Start early at Kiyomizu-dera before tour buses arrive; stroll down Ninenzaka and Sannenzaka toward Nishiki Market.',
      default_transport_mode: 'walking',
      assignments: [
        mkAssign(201, 11, 101, 0, 'Enter via Niomon Gate at 8:30 AM'),
        mkAssign(202, 11, 102, 1, 'Sample tamagoyaki, roasted chestnuts, and matcha soft serve'),
        mkAssign(203, 11, 103, 2, 'Golden-hour walk through Shirakawa and Hanamikoji'),
      ],
      notes_items: [
        { id: 301, day_id: 11, trip_id: 1, text: 'Pick up ICOCA transit card at Kyoto Station Central Gate', time: '08:00', icon: 'train', color: null, sort_order: 0, created_at: now },
      ],
    },
    {
      id: 12,
      trip_id: 1,
      day_number: 2,
      date: addDaysIso(startDate, 1),
      title: 'Arashiyama & Golden Pavilion',
      notes: 'Take JR Sagano Line from Kyoto Station to Saga-Arashiyama (17 min).',
      default_transport_mode: 'transit',
      assignments: [
        mkAssign(204, 12, 104, 0, 'Best light before 8:30 AM'),
        mkAssign(205, 12, 105, 1, 'Exit via North Gate directly into bamboo path'),
        mkAssign(206, 12, 106, 2, 'Afternoon sunlight makes the gold leaf glow'),
      ],
      notes_items: [],
    },
    {
      id: 13,
      trip_id: 1,
      day_number: 3,
      date: addDaysIso(startDate, 2),
      title: 'Fushimi Inari & Uji Tea',
      notes: 'JR Nara Line connects Kyoto -> Inari -> Uji seamlessly.',
      default_transport_mode: 'transit',
      assignments: [
        mkAssign(207, 13, 107, 0, 'Hike to Yotsutsuji intersection for city views'),
        mkAssign(208, 13, 108, 1, 'Try Nakamura Tokichi matcha soba and parfait'),
      ],
      notes_items: [],
    },
    {
      id: 14,
      trip_id: 1,
      day_number: 4,
      date: addDaysIso(startDate, 3),
      title: 'Osaka Street Food & Castle',
      notes: '30-minute JR Special Rapid train from Kyoto to Osaka Station.',
      default_transport_mode: 'transit',
      assignments: [
        mkAssign(209, 14, 109, 0, 'Walk the Nishinomaru Garden autumn loop'),
        mkAssign(210, 14, 110, 1, 'Lunch crawl through Kuromon Market'),
        mkAssign(211, 14, 111, 2, 'Evening neon reflections and street food finale'),
      ],
      notes_items: [],
    },
  ]

  const packingItems: PackingItem[] = [
    { id: 401, trip_id: 1, name: 'Passport & ICOCA transit card', category: 'Documents', checked: 1, sort_order: 0, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 402, trip_id: 1, name: 'Comfortable walking shoes', category: 'Clothing', checked: 1, sort_order: 1, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 403, trip_id: 1, name: 'Layered autumn jacket & scarf', category: 'Clothing', checked: 0, sort_order: 2, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 404, trip_id: 1, name: 'Compact folding umbrella', category: 'Essentials', checked: 0, sort_order: 3, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 405, trip_id: 1, name: 'Power bank & USB-C cable', category: 'Tech', checked: 0, sort_order: 4, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 406, trip_id: 1, name: 'Japan Type-A travel adapter', category: 'Tech', checked: 0, sort_order: 5, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 407, trip_id: 1, name: 'Coin pouch for shrines & street stalls', category: 'Essentials', checked: 0, sort_order: 6, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
    { id: 408, trip_id: 1, name: 'Lightweight daypack', category: 'Essentials', checked: 0, sort_order: 7, quantity: 1, is_private: 0, owner_id: 1, owner_username: DEFAULT_USER.username, created_at: now, updated_at: now },
  ]

  const todoItems: TodoItem[] = [
    { id: 501, trip_id: 1, name: 'Reserve Shinkansen window seats (Mount Fuji side)', category: 'Transport', checked: 1, sort_order: 0, due_date: '2026-11-05', description: 'Seat E on Tokyo-bound / Kyoto-bound Nozomi', assigned_user_id: 1, priority: 2 },
    { id: 502, trip_id: 1, name: 'Download offline Kansai transit map', category: 'Prep', checked: 0, sort_order: 1, due_date: '2026-11-10', description: null, assigned_user_id: 1, priority: 1 },
    { id: 503, trip_id: 1, name: 'Confirm Gion kaiseki dinner reservation', category: 'Dining', checked: 0, sort_order: 2, due_date: '2026-11-11', description: null, assigned_user_id: 1, priority: 2 },
  ]

  const budgetItems: BudgetItem[] = [
    { id: 601, trip_id: 1, category: 'accommodation', name: 'Gion Machiya Boutique Stay (3 nights)', total_price: 78000, currency: 'JPY', exchange_rate: 1, persons: 1, days: 3, note: 'Includes breakfast', expense_date: startDate, sort_order: 0, created_at: now, members: [{ user_id: 1, paid: 1, username: DEFAULT_USER.username, amount: 78000 }], payers: [{ user_id: 1, amount: 78000, username: DEFAULT_USER.username }], receipts: [] },
    { id: 602, trip_id: 1, category: 'transport', name: 'ICOCA & Kansai Regional Rail', total_price: 6500, currency: 'JPY', exchange_rate: 1, persons: 1, days: 4, note: 'Kyoto buses, JR Nara & Osaka lines', expense_date: startDate, sort_order: 1, created_at: now, members: [{ user_id: 1, paid: 1, username: DEFAULT_USER.username, amount: 6500 }], payers: [{ user_id: 1, amount: 6500, username: DEFAULT_USER.username }], receipts: [] },
    { id: 603, trip_id: 1, category: 'food', name: 'Nishiki Market & Dotonbori Street Food', total_price: 14000, currency: 'JPY', exchange_rate: 1, persons: 1, days: 4, note: 'Markets, ramen, takoyaki, matcha desserts', expense_date: addDaysIso(startDate, 1), sort_order: 2, created_at: now, members: [{ user_id: 1, paid: 0, username: DEFAULT_USER.username, amount: 14000 }], payers: [{ user_id: 1, amount: 14000, username: DEFAULT_USER.username }], receipts: [] },
    { id: 604, trip_id: 1, category: 'sightseeing', name: 'Temple & Garden Admissions', total_price: 4200, currency: 'JPY', exchange_rate: 1, persons: 1, days: 4, note: 'Kiyomizu-dera, Tenryu-ji, Kinkaku-ji, Byodoin, Osaka Castle', expense_date: addDaysIso(startDate, 1), sort_order: 3, created_at: now, members: [{ user_id: 1, paid: 0, username: DEFAULT_USER.username, amount: 4200 }], payers: [{ user_id: 1, amount: 4200, username: DEFAULT_USER.username }], receipts: [] },
    { id: 605, trip_id: 1, category: 'shopping', name: 'Uji Matcha & Ceramic Souvenirs', total_price: 8500, currency: 'JPY', exchange_rate: 1, persons: 1, days: 1, note: null, expense_date: addDaysIso(startDate, 2), sort_order: 4, created_at: now, members: [{ user_id: 1, paid: 0, username: DEFAULT_USER.username, amount: 8500 }], payers: [{ user_id: 1, amount: 8500, username: DEFAULT_USER.username }], receipts: [] },
  ]

  const reservations: Reservation[] = [
    {
      id: 701,
      trip_id: 1,
      type: 'train',
      title: 'Shinkansen Nozomi to Kyoto Station',
      confirmation_number: 'EX-8492-KYT',
      provider: 'JR Central SmartEX',
      start_datetime: `${startDate}T07:30:00`,
      end_datetime: `${startDate}T09:42:00`,
      day_id: 11,
      notes: 'Car 7, Seat 12E (window)',
      status: 'confirmed',
      created_at: now,
    } as Reservation,
    {
      id: 702,
      trip_id: 1,
      type: 'hotel',
      title: 'Gion Machiya Boutique Stay',
      confirmation_number: 'KYT-2026-1112',
      provider: 'Direct Booking',
      start_datetime: `${startDate}T15:00:00`,
      end_datetime: `${endDate}T11:00:00`,
      day_id: 11,
      notes: 'Luggage drop available from 10:00 AM',
      status: 'confirmed',
      created_at: now,
    } as Reservation,
  ]

  const accommodations: Accommodation[] = [
    {
      id: 801,
      trip_id: 1,
      start_day_id: 11,
      end_day_id: 14,
      place_name: 'Gion Machiya Boutique Stay',
      place_address: 'Higashiyama Ward, Kyoto',
      place_lat: 35.0029,
      place_lng: 135.7745,
      reservation_title: 'Gion Machiya Boutique Stay',
      check_in: '15:00',
      check_out: '11:00',
      confirmation: 'KYT-2026-1112',
      notes: 'Traditional wooden townhouse steps from Hanamikoji',
      created_at: now,
    },
  ]

  const starterTrip: LocalTripRecord = {
    id: 1,
    user_id: 1,
    title: 'Kyoto & Osaka Autumn Trip',
    description: 'Temples, autumn foliage, Nishiki Market street food, Arashiyama bamboo grove, and Dotonbori evening eats.',
    tags: ['Japan', 'Autumn', 'Foodie'],
    start_date: startDate,
    end_date: endDate,
    currency: 'JPY',
    cover_image: null,
    is_archived: 0,
    reminder_days: 7,
    costs_mode: 'totals',
    created_at: now,
    updated_at: now,
    day_count: days.length,
    place_count: places.length,
    is_owner: 1,
    owner_username: DEFAULT_USER.username,
    shared_count: 0,
  }

  return {
    version: 1,
    nextId: 2000,
    user: { ...DEFAULT_USER },
    settings: {
      dark_mode: 'auto',
      language: 'en',
      temperature_unit: 'celsius',
      distance_unit: 'metric',
      time_format: '24h',
      map_provider: 'leaflet',
      map_base_layer: 'default',
      start_page: 'active_trip',
      start_trip_tab: 'plan',
      show_place_description: true,
    },
    categories,
    tags: [
      { id: 1, name: 'Must See', color: '#2563eb' } as Tag,
      { id: 2, name: 'Foodie', color: '#ea580c' } as Tag,
      { id: 3, name: 'Hidden Gem', color: '#16a34a' } as Tag,
    ],
    trips: [starterTrip],
    days: { 1: days },
    places: { 1: places },
    packingItems: { 1: packingItems },
    packingBags: { 1: [] },
    todoItems: { 1: todoItems },
    budgetItems: { 1: budgetItems },
    reservations: { 1: reservations },
    accommodations: { 1: accommodations },
    files: { 1: [] },
    tripTags: { 1: [] },
    tripAddons: { 1: {} },
  }
}

let dbInstance: TrekLocalBackendDb | null = null
let stateCache: WorkspaceState | null = null
let loadPromise: Promise<WorkspaceState> | null = null
let writeChain: Promise<void> = Promise.resolve()

function getDb(): TrekLocalBackendDb | null {
  if (typeof indexedDB === 'undefined') return null
  if (!dbInstance) {
    dbInstance = new TrekLocalBackendDb()
  }
  return dbInstance
}

async function readPersistedWorkspace(): Promise<WorkspaceState | null> {
  const db = getDb()
  if (db) {
    try {
      const row = await db.kv.get(SNAPSHOT_KEY)
      if (row?.value) return row.value
    } catch {
      // Fallback to localStorage below
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_FALLBACK_KEY)
      if (raw) return JSON.parse(raw) as WorkspaceState
    } catch {
      // Ignore corrupt fallback
    }
  }
  return null
}

function persistWorkspace(state: WorkspaceState): Promise<void> {
  const snapshot = JSON.parse(JSON.stringify(state)) as WorkspaceState
  writeChain = writeChain
    .then(async () => {
      const db = getDb()
      if (db) {
        try {
          await db.kv.put({ key: SNAPSHOT_KEY, value: snapshot })
        } catch {
          // Fallback to localStorage
        }
      }
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(LOCAL_STORAGE_FALLBACK_KEY, JSON.stringify(snapshot))
        } catch {
          // Ignore quota issues
        }
      }
    })
    .catch(() => undefined)
  return writeChain
}

export async function ensureLocalWorkspace(): Promise<WorkspaceState> {
  if (stateCache) return stateCache
  if (!loadPromise) {
    loadPromise = (async () => {
      const existing = await readPersistedWorkspace()
      if (existing && Array.isArray(existing.trips)) {
        stateCache = existing
        return stateCache
      }
      const seeded = createSeedWorkspace()
      stateCache = seeded
      await persistWorkspace(seeded)
      return seeded
    })()
  }
  return loadPromise
}

export async function flushLocalWorkspaceWrites(): Promise<void> {
  await writeChain
}

export async function resetLocalBackendForTests(): Promise<WorkspaceState> {
  await writeChain
  const seeded = createSeedWorkspace()
  stateCache = seeded
  loadPromise = Promise.resolve(seeded)
  await persistWorkspace(seeded)
  return seeded
}

/**
 * Simulates reopening the browser tab: flushes pending IndexedDB/localStorage writes,
 * clears the in-memory workspace cache, and rehydrates strictly from persisted storage.
 */
export async function reloadLocalWorkspaceFromPersistenceForTests(): Promise<WorkspaceState> {
  await writeChain
  stateCache = null
  loadPromise = null
  return ensureLocalWorkspace()
}

export function getLocalBackendSnapshot(): WorkspaceState | null {
  return stateCache ? (JSON.parse(JSON.stringify(stateCache)) as WorkspaceState) : null
}

function allocId(state: WorkspaceState): number {
  state.nextId += 1
  return state.nextId
}

function recomputeTripCounts(state: WorkspaceState, trip: LocalTripRecord): LocalTripRecord {
  trip.day_count = (state.days[trip.id] || []).length
  trip.place_count = (state.places[trip.id] || []).length
  trip.is_owner = 1
  trip.owner_username = state.user.username
  trip.shared_count = 0
  return trip
}

function makeDefaultTripMember(user: User): TripMember {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    avatar: null,
    avatar_url: user.avatar_url,
    role: 'owner',
    is_guest: false,
  }
}

function rebuildTripDaysForDates(state: WorkspaceState, trip: LocalTripRecord, dayCountOverride?: number): void {
  const existing = state.days[trip.id] || []
  let targetCount = existing.length || 3
  if (typeof dayCountOverride === 'number' && dayCountOverride > 0) {
    targetCount = Math.min(999, Math.max(1, Math.floor(dayCountOverride)))
  } else if (trip.start_date && trip.end_date) {
    const startMs = Date.parse(`${trip.start_date}T00:00:00Z`)
    const endMs = Date.parse(`${trip.end_date}T00:00:00Z`)
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
      targetCount = Math.min(999, Math.floor((endMs - startMs) / 86400000) + 1)
    }
  }
  const nextDays: Day[] = []
  for (let i = 0; i < targetCount; i++) {
    const prev = existing[i]
    const date = trip.start_date ? addDaysIso(trip.start_date, i) : null
    if (prev) {
      nextDays.push({ ...prev, day_number: i + 1, date })
    } else {
      nextDays.push({
        id: allocId(state),
        trip_id: trip.id,
        day_number: i + 1,
        date,
        title: `Day ${i + 1}`,
        notes: null,
        default_transport_mode: 'walking',
        assignments: [],
        notes_items: [],
      })
    }
  }
  state.days[trip.id] = nextDays
  recomputeTripCounts(state, trip)
}

function parseJsonBody(raw: unknown): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  if (typeof raw === 'object' && !(raw instanceof FormData)) {
    return raw as Record<string, unknown>
  }
  return {}
}

export interface LocalApiResult {
  status: number
  data: unknown
  rawBody?: string
  headers?: Record<string, string>
}

function ok(data: unknown, status = 200): LocalApiResult {
  return { status, data, headers: { 'content-type': 'application/json' } }
}

function rawText(body: string, contentType: string, filename?: string, status = 200): LocalApiResult {
  const headers: Record<string, string> = { 'content-type': contentType }
  if (filename) {
    headers['content-disposition'] = `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`
  }
  return { status, data: body, rawBody: body, headers }
}

function notFound(message = 'Not found'): LocalApiResult {
  return { status: 404, data: { error: message }, headers: { 'content-type': 'application/json' } }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

function sanitizeExportFilename(title: string, ext: string): string {
  const base = title.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'trip'
  return `${base}.${ext}`
}

function formatIcsDateTime(isoDate: string, hhmm?: string | null): { value: string; isDateOnly: boolean } {
  const cleanDate = isoDate.replace(/-/g, '')
  if (hhmm && /^\d{1,2}:\d{2}/.test(hhmm.trim())) {
    const [h, m] = hhmm.trim().split(':')
    return { value: `${cleanDate}T${h.padStart(2, '0')}${m.padStart(2, '0')}00`, isDateOnly: false }
  }
  return { value: cleanDate, isDateOnly: true }
}

function buildTripIcsExport(state: WorkspaceState, trip: LocalTripRecord): string {
  const days = state.days[trip.id] || []
  const reservations = state.reservations[trip.id] || []
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TREK//Local Travel Planner//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(trip.title)}`,
  ]

  for (const day of days) {
    const dayDate = day.date || trip.start_date
    if (!dayDate) continue
    const assignments = [...(day.assignments || [])].sort((a, b) => a.order_index - b.order_index)
    for (const assignment of assignments) {
      const place = assignment.place
      if (!place) continue
      const times = localVisitTimes(place, assignment)
      const start = formatIcsDateTime(dayDate, times.place_time)
      const end = times.end_time
        ? formatIcsDateTime(dayDate, times.end_time)
        : start.isDateOnly
          ? formatIcsDateTime(addDaysIso(dayDate, 1), null)
          : start
      lines.push('BEGIN:VEVENT')
      lines.push(`UID:trek-trip-${trip.id}-assign-${assignment.id}@local.trek`)
      lines.push(`DTSTAMP:${stamp}`)
      lines.push(start.isDateOnly ? `DTSTART;VALUE=DATE:${start.value}` : `DTSTART:${start.value}`)
      lines.push(end.isDateOnly ? `DTEND;VALUE=DATE:${end.value}` : `DTEND:${end.value}`)
      lines.push(`SUMMARY:${escapeIcsText(place.name)}`)
      if (place.address) lines.push(`LOCATION:${escapeIcsText(place.address)}`)
      const desc = assignment.notes || place.description || day.title || ''
      if (desc) lines.push(`DESCRIPTION:${escapeIcsText(desc)}`)
      lines.push('END:VEVENT')
    }
  }

  for (const res of reservations) {
    const ext = res as Reservation & {
      start_datetime?: string | null
      end_datetime?: string | null
      provider?: string | null
    }
    const startRaw = ext.start_datetime
    const linkedDay = res.day_id ? days.find((d) => d.id === res.day_id) : undefined
    let start: { value: string; isDateOnly: boolean } | null = null
    let end: { value: string; isDateOnly: boolean } | null = null

    if (typeof startRaw === 'string' && startRaw.trim()) {
      const [datePart, timePart] = startRaw.split('T')
      start = formatIcsDateTime(datePart, timePart?.slice(0, 5))
      const endRaw = ext.end_datetime
      end =
        typeof endRaw === 'string' && endRaw.trim()
          ? formatIcsDateTime(endRaw.split('T')[0], endRaw.split('T')[1]?.slice(0, 5))
          : start
    } else if (linkedDay?.date) {
      start = formatIcsDateTime(linkedDay.date, res.reservation_time)
      end = res.reservation_end_time
        ? formatIcsDateTime(linkedDay.date, res.reservation_end_time)
        : start.isDateOnly
          ? formatIcsDateTime(addDaysIso(linkedDay.date, 1), null)
          : start
    }

    if (!start || !end) continue
    lines.push('BEGIN:VEVENT')
    lines.push(`UID:trek-trip-${trip.id}-res-${res.id}@local.trek`)
    lines.push(`DTSTAMP:${stamp}`)
    lines.push(start.isDateOnly ? `DTSTART;VALUE=DATE:${start.value}` : `DTSTART:${start.value}`)
    lines.push(end.isDateOnly ? `DTEND;VALUE=DATE:${end.value}` : `DTEND:${end.value}`)
    lines.push(`SUMMARY:${escapeIcsText(res.title || 'Reservation')}`)
    const details = [ext.provider, res.confirmation_number, res.notes].filter(Boolean).join(' · ')
    if (details) lines.push(`DESCRIPTION:${escapeIcsText(details)}`)
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}

function buildTripGpxExport(
  state: WorkspaceState,
  trip: LocalTripRecord,
  opts: { waypoints: boolean; dayRoutes: boolean },
): string | null {
  const places = state.places[trip.id] || []
  const days = state.days[trip.id] || []
  const wptParts: string[] = []
  const rteParts: string[] = []

  if (opts.waypoints) {
    for (const p of places) {
      if (typeof p.lat !== 'number' || typeof p.lng !== 'number') continue
      const desc = p.description || p.address || ''
      wptParts.push(
        `  <wpt lat="${p.lat}" lon="${p.lng}"><name>${escapeXml(p.name)}</name>${desc ? `<desc>${escapeXml(desc)}</desc>` : ''}</wpt>`,
      )
    }
  }

  if (opts.dayRoutes) {
    for (const day of days) {
      const stops = [...(day.assignments || [])]
        .sort((a, b) => a.order_index - b.order_index)
        .filter((a) => !a.route_excluded && typeof a.place?.lat === 'number' && typeof a.place?.lng === 'number')
      if (stops.length === 0) continue
      const rteName = day.title ? `Day ${day.day_number}: ${day.title}` : `Day ${day.day_number}`
      const pts = stops
        .map((a) => `    <rtept lat="${a.place!.lat}" lon="${a.place!.lng}"><name>${escapeXml(a.place!.name)}</name></rtept>`)
        .join('\n')
      rteParts.push(`  <rte>\n    <name>${escapeXml(rteName)}</name>\n${pts}\n  </rte>`)
    }
  }

  if (wptParts.length === 0 && rteParts.length === 0) return null

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="TREK" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(trip.title)}</name></metadata>`,
    ...wptParts,
    ...rteParts,
    '</gpx>',
  ].join('\n') + '\n'
}

function buildTripKmlExport(state: WorkspaceState, trip: LocalTripRecord): string | null {
  // One pin per place, ordered by first visit. Unscheduled pins follow in pool order.
  const rank = new Map<number, number>()
  for (const day of state.days[trip.id]) {
    for (const visit of [...(day.assignments || [])].sort((a, b) => a.order_index - b.order_index)) {
      if (!rank.has(visit.place_id)) rank.set(visit.place_id, rank.size)
    }
  }
  const places = (state.places[trip.id] || []).filter(
    (p) => typeof p.lat === 'number' && typeof p.lng === 'number',
  ).sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size))
  if (places.length === 0) return null
  const placemarks = places.map((p) => {
    const desc = [p.address, p.description].filter(Boolean).join(' — ')
    return [
      '    <Placemark>',
      `      <name>${escapeXml(p.name)}</name>`,
      ...(desc ? [`      <description>${escapeXml(desc)}</description>`] : []),
      `      <Point><coordinates>${p.lng},${p.lat},0</coordinates></Point>`,
      '    </Placemark>',
    ].join('\n')
  })

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '  <Document>',
    `    <name>${escapeXml(trip.title)}</name>`,
    ...placemarks,
    '  </Document>',
    '</kml>',
  ].join('\n') + '\n'
}

function normalizeApiPath(rawUrl: string): { path: string; searchParams: URLSearchParams } {
  let pathPart = rawUrl
  let queryPart = ''
  if (/^https?:\/\//i.test(rawUrl)) {
    const u = new URL(rawUrl)
    pathPart = u.pathname
    queryPart = u.search.slice(1)
  } else {
    const qIdx = rawUrl.indexOf('?')
    if (qIdx >= 0) {
      pathPart = rawUrl.slice(0, qIdx)
      queryPart = rawUrl.slice(qIdx + 1)
    }
  }
  if (pathPart.startsWith('/api/')) {
    pathPart = pathPart.slice(4)
  } else if (pathPart === '/api') {
    pathPart = '/'
  }
  if (!pathPart.startsWith('/')) {
    pathPart = '/' + pathPart
  }
  if (pathPart.length > 1 && pathPart.endsWith('/')) {
    pathPart = pathPart.slice(0, -1)
  }
  return { path: pathPart, searchParams: new URLSearchParams(queryPart) }
}

function mergeParams(searchParams: URLSearchParams, params?: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  searchParams.forEach((v, k) => {
    out[k] = v
  })
  if (params && typeof params === 'object') {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) out[k] = String(v)
    }
  }
  return out
}

function ensureTripBuckets(state: WorkspaceState, tripId: number): void {
  state.days[tripId] ??= []
  state.places[tripId] ??= []
  state.packingItems[tripId] ??= []
  state.packingBags[tripId] ??= []
  state.todoItems[tripId] ??= []
  state.budgetItems[tripId] ??= []
  state.reservations[tripId] ??= []
  state.accommodations[tripId] ??= []
  state.files[tripId] ??= []
  state.tripTags[tripId] ??= []
  state.tripAddons[tripId] ??= {}
}

function computeBudgetSettlement(state: WorkspaceState, tripId: number, baseCurrency?: string) {
  const trip = state.trips.find((t) => t.id === tripId)
  const currency = baseCurrency || trip?.currency || 'USD'
  const items = state.budgetItems[tripId] || []
  const total = items.reduce((sum, item) => sum + (Number(item.total_price) || 0) * (Number(item.exchange_rate) || 1), 0)
  return {
    base_currency: currency,
    currency,
    total,
    balances: [
      {
        user_id: state.user.id,
        username: state.user.username,
        paid: total,
        share: total,
        net: 0,
      },
    ],
    transfers: [],
    settlements: [],
    unconverted: [],
    rates: { [currency]: 1 },
  }
}

export async function handleLocalApiRequest(
  rawMethod: string,
  rawUrl: string,
  rawBody?: unknown,
  rawParams?: Record<string, unknown>,
): Promise<LocalApiResult> {
  const state = await ensureLocalWorkspace()
  const method = rawMethod.toUpperCase()
  const { path, searchParams } = normalizeApiPath(rawUrl)
  const query = mergeParams(searchParams, rawParams)
  const body = parseJsonBody(rawBody)
  const now = new Date().toISOString()
  let mutated = false

  const finish = (res: LocalApiResult): LocalApiResult => {
    if (mutated) {
      void persistWorkspace(state)
    }
    return res
  }

  // Health & Config
  if (path === '/health') {
    return ok({ ok: true, status: 'ok', version: '5.3.0', mode: 'local-first' })
  }
  if (path === '/health/features') {
    return ok({ bookingImport: false, aiParsing: false })
  }
  if (path === '/config') {
    return ok({ defaultLanguage: state.settings.language || 'en' })
  }

  // Auth & Profile
  if (path === '/auth/me') {
    if (method === 'GET') return ok({ user: state.user })
    if (method === 'PUT' || method === 'PATCH') {
      state.user = { ...state.user, ...(body as Partial<User>) }
      mutated = true
      return finish(ok({ user: state.user }))
    }
  }
  if (path === '/auth/app-config') {
    return ok({
      managed: true,
      demo_mode: false,
      dev_mode: false,
      is_prerelease: false,
      version: '5.3.0',
      has_maps_key: false,
      has_amap_key: false,
      map_extra_connect_hosts: [],
      places_provider: 'openstreetmap',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      require_mfa: false,
      trip_reminders_enabled: false,
      atlas_compare_enabled: false,
      places_photos_enabled: false,
      places_autocomplete_enabled: true,
      places_details_enabled: true,
      places_enrich_enabled: false,
      place_shadow_enabled: false,
      max_upload_mb: 25,
      permissions: {},
    })
  }
  if (path === '/auth/me/settings') {
    if (method === 'GET') return ok({ settings: state.settings })
    if (method === 'PUT') {
      state.settings = { ...state.settings, ...(body as Partial<Settings>) }
      mutated = true
      return finish(ok({ settings: state.settings }))
    }
  }
  if (path === '/auth/users') {
    return ok({ users: [state.user] })
  }
  if (path === '/auth/logout' || path === '/auth/login' || path === '/auth/demo-login' || path === '/auth/register') {
    return ok({ user: state.user, success: true })
  }
  if (path === '/auth/ws-token') {
    return ok({ token: null })
  }
  if (path === '/auth/travel-stats') {
    const activeTrips = state.trips.filter((t) => !t.is_archived)
    const totalDays = activeTrips.reduce((s, t) => s + (state.days[t.id]?.length || 0), 0)
    const totalPlaces = activeTrips.reduce((s, t) => s + (state.places[t.id]?.length || 0), 0)
    return ok({
      trip_count: activeTrips.length,
      trips_count: activeTrips.length,
      total_trips: activeTrips.length,
      day_count: totalDays,
      days_count: totalDays,
      total_days: totalDays,
      place_count: totalPlaces,
      places_count: totalPlaces,
      total_places: totalPlaces,
      country_count: activeTrips.length > 0 ? 1 : 0,
      countries_count: activeTrips.length > 0 ? 1 : 0,
      countries: activeTrips.length > 0 ? ['JP'] : [],
      total_distance_km: 0,
    })
  }

  // Settings
  if (path === '/settings') {
    if (method === 'GET') return ok({ settings: state.settings })
    if (method === 'PUT') {
      const key = String(body.key || '')
      if (key) {
        ;(state.settings as Record<string, unknown>)[key] = body.value
        mutated = true
      }
      return finish(ok({ key, value: body.value, settings: state.settings }))
    }
  }
  if (path === '/settings/bulk' && method === 'POST') {
    const patch = (body.settings && typeof body.settings === 'object' ? body.settings : {}) as Partial<Settings>
    state.settings = { ...state.settings, ...patch }
    mutated = true
    return finish(ok({ settings: state.settings }))
  }

  // Addons & Plugins
  if (path === '/addons') {
    return ok({
      addons: GLOBAL_ADDONS,
      bagTracking: false,
      toursWanderer: false,
      toursHikingMap: false,
      toursCycleMap: false,
      toursOptions: { wanderer: false, hikingMap: false, cycleMap: false },
      collabFeatures: { chat: false, notes: false, links: false, polls: false, whatsnext: false },
    })
  }
  if (path === '/plugins') {
    return ok({ plugins: [] })
  }

  // Upstream server assistant stays disabled — Nimi AI Travel Concierge owns AI UX
  if (path.startsWith('/assistant')) {
    return ok({ available: false, enabled: false, threads: [], messages: [], connections: [] })
  }

  // Notifications & system notices
  if (path === '/notifications/in-app') {
    return ok({ notifications: [], items: [], total: 0, unread_count: 0 })
  }
  if (path === '/notifications/in-app/unread-count') {
    return ok({ count: 0, unread: 0, unread_count: 0 })
  }
  if (path.startsWith('/notifications/in-app')) {
    return ok({ success: true })
  }
  if (path === '/system-notices/active') {
    return ok([])
  }
  if (path === '/system-notices' || path.startsWith('/system-notices/')) {
    return ok({ notices: [], success: true })
  }
  if (path === '/reservations/upcoming') {
    const upcoming = state.trips
      .filter((t) => !t.is_archived)
      .flatMap((t) => (state.reservations[t.id] || []).map((r) => ({ ...r, trip_title: t.title })))
    return ok({ reservations: upcoming })
  }

  // Tags & Categories
  if (path === '/tags') {
    if (method === 'GET') return ok({ tags: state.tags })
    if (method === 'POST') {
      const tag = { id: allocId(state), name: String(body.name || 'Tag'), color: String(body.color || '#2563eb') } as Tag
      state.tags.push(tag)
      mutated = true
      return finish(ok({ tag }, 201))
    }
  }
  const tagMatch = /^\/tags\/(\d+)$/.exec(path)
  if (tagMatch) {
    const id = Number(tagMatch[1])
    if (method === 'PUT') {
      const tag = state.tags.find((t) => t.id === id)
      if (!tag) return notFound()
      Object.assign(tag, body)
      mutated = true
      return finish(ok({ tag }))
    }
    if (method === 'DELETE') {
      state.tags = state.tags.filter((t) => t.id !== id)
      mutated = true
      return finish(ok({ success: true }))
    }
  }

  if (path === '/categories') {
    if (method === 'GET') return ok({ categories: state.categories })
    if (method === 'POST') {
      const cat: Category = {
        id: allocId(state),
        name: String(body.name || 'Category'),
        color: String(body.color || '#2563eb'),
        icon: String(body.icon || 'map-pin'),
      }
      state.categories.push(cat)
      mutated = true
      return finish(ok({ category: cat }, 201))
    }
  }
  const catMatch = /^\/categories\/(\d+)$/.exec(path)
  if (catMatch) {
    const id = Number(catMatch[1])
    if (method === 'PUT') {
      const cat = state.categories.find((c) => c.id === id)
      if (!cat) return notFound()
      Object.assign(cat, body)
      mutated = true
      return finish(ok({ category: cat }))
    }
    if (method === 'DELETE') {
      state.categories = state.categories.filter((c) => c.id !== id)
      mutated = true
      return finish(ok({ success: true }))
    }
  }

  // Trips Collection
  if (path === '/trips/active' && method === 'GET') {
    const active = state.trips.find((t) => !t.is_archived) ?? null
    return ok({
      trip: active
        ? { id: active.id, title: active.title, start_date: active.start_date ?? null, end_date: active.end_date ?? null }
        : null,
    })
  }

  if (path === '/trips/search' && method === 'GET') {
    const q = (query.q || '').trim().toLowerCase()
    const matches = state.trips.filter(
      (t) =>
        !q ||
        t.title.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.tags || []).some((tag) => tag.toLowerCase().includes(q)),
    )
    return ok({ trips: matches.map((t) => recomputeTripCounts(state, t)), places: [], reservations: [] })
  }

  if (path === '/trips') {
    if (method === 'GET') {
      const wantArchived = query.archived === '1' || query.archived === 'true'
      const trips = state.trips
        .filter((t) => (wantArchived ? Boolean(t.is_archived) : !t.is_archived))
        .map((t) => recomputeTripCounts(state, t))
      return ok({ trips })
    }
    if (method === 'POST') {
      const id = allocId(state)
      const startDate = typeof body.start_date === 'string' && body.start_date ? body.start_date : null
      const endDate = typeof body.end_date === 'string' && body.end_date ? body.end_date : null
      const trip: LocalTripRecord = {
        id,
        user_id: state.user.id,
        title: String(body.title || 'Untitled Trip').trim() || 'Untitled Trip',
        description: typeof body.description === 'string' ? body.description : null,
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
        start_date: startDate,
        end_date: endDate,
        currency: typeof body.currency === 'string' && body.currency ? body.currency : 'USD',
        cover_image: typeof body.cover_image === 'string' ? body.cover_image : null,
        is_archived: 0,
        reminder_days: typeof body.reminder_days === 'number' ? body.reminder_days : 7,
        costs_mode: (body.costs_mode === 'split' || body.costs_mode === 'totals' ? body.costs_mode : 'totals'),
        created_at: now,
        updated_at: now,
        is_owner: 1,
        owner_username: state.user.username,
        shared_count: 0,
      }
      ensureTripBuckets(state, id)
      state.trips.unshift(trip)
      rebuildTripDaysForDates(state, trip, typeof body.day_count === 'number' ? body.day_count : undefined)
      mutated = true
      return finish(ok({ trip: recomputeTripCounts(state, trip) }, 201))
    }
  }

  // Single Trip & Sub-resources
  const tripRootMatch = /^\/trips\/(\d+)(?:\/(.*))?$/.exec(path)
  if (tripRootMatch) {
    const tripId = Number(tripRootMatch[1])
    const sub = tripRootMatch[2] || ''
    const trip = state.trips.find((t) => t.id === tripId)
    if (!trip) return notFound('Trip not found')
    ensureTripBuckets(state, tripId)

    if (!sub) {
      if (method === 'GET') return ok({ trip: recomputeTripCounts(state, trip) })
      if (method === 'PUT' || method === 'PATCH') {
        const datesChanged =
          (body.start_date !== undefined && body.start_date !== trip.start_date) ||
          (body.end_date !== undefined && body.end_date !== trip.end_date) ||
          typeof body.day_count === 'number'
        if (body.title !== undefined) trip.title = String(body.title)
        if (body.description !== undefined) trip.description = body.description === null ? null : String(body.description)
        if (Array.isArray(body.tags)) trip.tags = body.tags as string[]
        if (body.start_date !== undefined) trip.start_date = body.start_date ? String(body.start_date) : null
        if (body.end_date !== undefined) trip.end_date = body.end_date ? String(body.end_date) : null
        if (body.currency !== undefined) trip.currency = String(body.currency)
        if (body.cover_image !== undefined) trip.cover_image = body.cover_image ? String(body.cover_image) : null
        if (body.is_archived !== undefined) trip.is_archived = body.is_archived ? 1 : 0
        if (body.reminder_days !== undefined) trip.reminder_days = Number(body.reminder_days) || 0
        if (body.costs_mode === 'split' || body.costs_mode === 'totals') trip.costs_mode = body.costs_mode
        trip.updated_at = now
        if (datesChanged) {
          rebuildTripDaysForDates(state, trip, typeof body.day_count === 'number' ? body.day_count : undefined)
        }
        mutated = true
        return finish(ok({ trip: recomputeTripCounts(state, trip) }))
      }
      if (method === 'DELETE') {
        state.trips = state.trips.filter((t) => t.id !== tripId)
        delete state.days[tripId]
        delete state.places[tripId]
        delete state.packingItems[tripId]
        delete state.packingBags[tripId]
        delete state.todoItems[tripId]
        delete state.budgetItems[tripId]
        delete state.reservations[tripId]
        delete state.accommodations[tripId]
        delete state.files[tripId]
        delete state.tripTags[tripId]
        delete state.tripAddons[tripId]
        mutated = true
        return finish(ok({ success: true }))
      }
    }

    if (sub === 'export.ics' && method === 'GET') {
      const ics = buildTripIcsExport(state, trip)
      return rawText(ics, 'text/calendar; charset=utf-8', sanitizeExportFilename(trip.title, 'ics'))
    }

    if (sub === 'places/export.gpx' && method === 'GET') {
      const waypoints = query.waypoints !== 'false' && query.waypoints !== '0'
      const dayRoutes = query.dayRoutes !== 'false' && query.dayRoutes !== '0'
      const gpx = buildTripGpxExport(state, trip, { waypoints, dayRoutes })
      if (!gpx) return notFound('Nothing to export')
      return rawText(gpx, 'application/gpx+xml; charset=utf-8', sanitizeExportFilename(trip.title, 'gpx'))
    }

    if (sub === 'places/export.kml' && method === 'GET') {
      const kml = buildTripKmlExport(state, trip)
      if (!kml) return notFound('Nothing to export')
      return rawText(
        kml,
        'application/vnd.google-earth.kml+xml; charset=utf-8',
        sanitizeExportFilename(trip.title, 'kml'),
      )
    }

    if (sub === 'bundle') {
      return ok({
        trip: recomputeTripCounts(state, trip),
        days: state.days[tripId],
        places: state.places[tripId],
        packingItems: state.packingItems[tripId],
        todoItems: state.todoItems[tripId],
        budgetItems: state.budgetItems[tripId],
        reservations: state.reservations[tripId],
        accommodations: state.accommodations[tripId],
        files: state.files[tripId],
        members: [makeDefaultTripMember(state.user)],
      })
    }

    if (sub === 'members') {
      return ok({ members: [makeDefaultTripMember(state.user)] })
    }

    if (sub === 'copy' && method === 'POST') {
      const newId = allocId(state)
      const cloneTrip: LocalTripRecord = {
        ...JSON.parse(JSON.stringify(trip)),
        id: newId,
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `${trip.title} (Copy)`,
        created_at: now,
        updated_at: now,
      }
      state.trips.unshift(cloneTrip)
      ensureTripBuckets(state, newId)
      const placeIdMap = new Map<number, number>()
      state.places[newId] = state.places[tripId].map((p) => {
        const nextPlaceId = allocId(state)
        placeIdMap.set(p.id, nextPlaceId)
        return { ...JSON.parse(JSON.stringify(p)), id: nextPlaceId, trip_id: newId }
      })
      state.days[newId] = state.days[tripId].map((d) => {
        const nextDayId = allocId(state)
        return {
          ...JSON.parse(JSON.stringify(d)),
          id: nextDayId,
          trip_id: newId,
          assignments: (d.assignments || []).map((a) => {
            const mappedPlaceId = placeIdMap.get(a.place_id) ?? a.place_id
            const mappedPlace = state.places[newId].find((p) => p.id === mappedPlaceId)
            return {
              ...JSON.parse(JSON.stringify(a)),
              id: allocId(state),
              day_id: nextDayId,
              place_id: mappedPlaceId,
              place: mappedPlace ? makePlaceProjection(mappedPlace, a) : a.place,
            }
          }),
          notes_items: (d.notes_items || []).map((n) => ({ ...JSON.parse(JSON.stringify(n)), id: allocId(state), day_id: nextDayId, trip_id: newId })),
        }
      })
      state.packingItems[newId] = state.packingItems[tripId].map((i) => ({ ...JSON.parse(JSON.stringify(i)), id: allocId(state), trip_id: newId }))
      state.todoItems[newId] = state.todoItems[tripId].map((i) => ({ ...JSON.parse(JSON.stringify(i)), id: allocId(state), trip_id: newId }))
      state.budgetItems[newId] = state.budgetItems[tripId].map((i) => ({ ...JSON.parse(JSON.stringify(i)), id: allocId(state), trip_id: newId }))
      mutated = true
      return finish(ok({ trip: recomputeTripCounts(state, cloneTrip) }, 201))
    }

    // Per-trip addons
    if (sub === 'addons') {
      const overrides = state.tripAddons[tripId] || {}
      return ok({
        tripId,
        addons: TRIP_ADDON_CATALOG.map((a) => ({
          id: a.id,
          name: a.name,
          icon: a.icon,
          instanceEnabled: a.instanceEnabled,
          overridden: overrides[a.id] !== undefined && overrides[a.id] !== null,
          enabled: overrides[a.id] !== undefined && overrides[a.id] !== null ? Boolean(overrides[a.id]) : a.instanceEnabled,
        })),
      })
    }
    const tripAddonMatch = /^addons\/([a-z0-9_]+)$/.exec(sub)
    if (tripAddonMatch && method === 'PUT') {
      const addonId = tripAddonMatch[1]
      state.tripAddons[tripId] ??= {}
      if (body.enabled === null) {
        delete state.tripAddons[tripId][addonId]
      } else {
        state.tripAddons[tripId][addonId] = Boolean(body.enabled)
      }
      mutated = true
      const overrides = state.tripAddons[tripId]
      return finish(
        ok({
          tripId,
          addons: TRIP_ADDON_CATALOG.map((a) => ({
            id: a.id,
            name: a.name,
            icon: a.icon,
            instanceEnabled: a.instanceEnabled,
            overridden: overrides[a.id] !== undefined && overrides[a.id] !== null,
            enabled: overrides[a.id] !== undefined && overrides[a.id] !== null ? Boolean(overrides[a.id]) : a.instanceEnabled,
          })),
        }),
      )
    }

    // Days
    if (sub === 'days') {
      if (method === 'GET') return ok({ days: state.days[tripId] })
      if (method === 'POST') {
        const list = state.days[tripId]
        let date: string | null = typeof body.date === 'string' ? body.date : null
        if (body.dated && trip.start_date) {
          const lastDated = [...list].reverse().find((d) => d.date)?.date ?? trip.end_date ?? trip.start_date
          date = addDaysIso(lastDated, 1)
          trip.end_date = date
        }
        const day: Day = {
          id: allocId(state),
          trip_id: tripId,
          day_number: list.length + 1,
          date,
          title: typeof body.title === 'string' ? body.title : `Day ${list.length + 1}`,
          notes: typeof body.notes === 'string' ? body.notes : null,
          default_transport_mode: 'walking',
          assignments: [],
          notes_items: [],
        }
        if (typeof body.position === 'number' && body.position >= 1 && body.position <= list.length) {
          list.splice(body.position - 1, 0, day)
        } else {
          list.push(day)
        }
        list.forEach((d, idx) => {
          d.day_number = idx + 1
        })
        recomputeTripCounts(state, trip)
        mutated = true
        return finish(ok({ day, trip }, 201))
      }
    }
    if (sub === 'days/reorder' && method === 'PUT') {
      const orderedIds = Array.isArray(body.orderedIds) ? (body.orderedIds as number[]) : []
      const map = new Map(state.days[tripId].map((d) => [d.id, d]))
      const reordered: Day[] = []
      for (const id of orderedIds) {
        const found = map.get(id)
        if (found) {
          reordered.push(found)
          map.delete(id)
        }
      }
      for (const rest of map.values()) reordered.push(rest)
      reordered.forEach((d, idx) => {
        d.day_number = idx + 1
        if (trip.start_date) d.date = addDaysIso(trip.start_date, idx)
      })
      state.days[tripId] = reordered
      mutated = true
      return finish(ok({ days: reordered }))
    }

    const daySubMatch = /^days\/(\d+)(?:\/(.*))?$/.exec(sub)
    if (daySubMatch) {
      const dayId = Number(daySubMatch[1])
      const dayTail = daySubMatch[2] || ''
      const day = state.days[tripId].find((d) => d.id === dayId)
      if (!day) return notFound('Day not found')

      if (!dayTail) {
        if (method === 'PUT') {
          if (body.title !== undefined) day.title = body.title === null ? null : String(body.title)
          if (body.notes !== undefined) day.notes = body.notes === null ? null : String(body.notes)
          mutated = true
          return finish(ok({ day }))
        }
        if (method === 'DELETE') {
          state.days[tripId] = state.days[tripId].filter((d) => d.id !== dayId)
          state.days[tripId].forEach((d, idx) => {
            d.day_number = idx + 1
          })
          recomputeTripCounts(state, trip)
          mutated = true
          return finish(ok({ success: true, trip }))
        }
      }

      if (dayTail === 'transport' && method === 'PUT') {
        day.default_transport_mode = body.transport_mode ? String(body.transport_mode) : null
        mutated = true
        return finish(ok({ day }))
      }

      // Day Notes
      if (dayTail === 'notes') {
        day.notes_items ??= []
        if (method === 'GET') return ok({ notes: day.notes_items })
        if (method === 'POST') {
          const note: DayNote = {
            id: allocId(state),
            day_id: dayId,
            trip_id: tripId,
            text: String(body.text || ''),
            time: body.time ? String(body.time) : null,
            icon: body.icon ? String(body.icon) : null,
            color: body.color ? String(body.color) : null,
            sort_order: typeof body.sort_order === 'number' ? body.sort_order : day.notes_items.length,
            created_at: now,
          }
          day.notes_items.push(note)
          mutated = true
          return finish(ok({ note }, 201))
        }
      }
      const dayNoteMatch = /^notes\/(\d+)$/.exec(dayTail)
      if (dayNoteMatch) {
        const noteId = Number(dayNoteMatch[1])
        day.notes_items ??= []
        if (method === 'PUT') {
          const note = day.notes_items.find((n) => n.id === noteId)
          if (!note) return notFound('Day note not found')
          if (body.text !== undefined) note.text = String(body.text)
          if (body.time !== undefined) note.time = body.time ? String(body.time) : null
          if (body.icon !== undefined) note.icon = body.icon ? String(body.icon) : null
          if (body.color !== undefined) note.color = body.color ? String(body.color) : null
          if (body.sort_order !== undefined) note.sort_order = Number(body.sort_order)
          mutated = true
          return finish(ok({ note }))
        }
        if (method === 'DELETE') {
          day.notes_items = day.notes_items.filter((n) => n.id !== noteId)
          mutated = true
          return finish(ok({ success: true }))
        }
      }

      // Day Assignments
      if (dayTail === 'assignments') {
        day.assignments ??= []
        if (method === 'GET') return ok({ assignments: day.assignments })
        if (method === 'POST') {
          const placeId = Number(body.place_id)
          const place = state.places[tripId].find((p) => p.id === placeId)
          if (!place) return notFound('Place not found')
          const times = {
            assignment_time: typeof body.place_time === 'string' ? body.place_time : (place.place_time ?? null),
            assignment_end_time: typeof body.end_time === 'string' ? body.end_time : (place.end_time ?? null),
          }
          const assignment: Assignment = {
            id: allocId(state),
            day_id: dayId,
            place_id: placeId,
            order_index: day.assignments.length,
            notes: typeof body.notes === 'string' ? body.notes : null,
            ...times,
            end_day: false,
            route_excluded: false,
            participants: [],
            created_at: now,
            place: makePlaceProjection(place, times),
          }
          day.assignments.push(assignment)
          mutated = true
          return finish(ok({ assignment }, 201))
        }
        if (method === 'DELETE') {
          const removedIds = day.assignments.map((a) => a.id)
          day.assignments = []
          mutated = true
          return finish(ok({ success: true, removedIds }))
        }
      }
      if (dayTail === 'assignments/reorder' && method === 'PUT') {
        day.assignments ??= []
        const orderedIds = Array.isArray(body.orderedIds) ? (body.orderedIds as number[]) : []
        const map = new Map(day.assignments.map((a) => [a.id, a]))
        const next: Assignment[] = []
        for (const id of orderedIds) {
          const found = map.get(id)
          if (found) {
            next.push(found)
            map.delete(id)
          }
        }
        for (const rest of map.values()) next.push(rest)
        next.forEach((a, idx) => {
          a.order_index = idx
        })
        day.assignments = next
        mutated = true
        return finish(ok({ assignments: next }))
      }
      const assignMatch = /^assignments\/(\d+)$/.exec(dayTail)
      if (assignMatch) {
        const assignmentId = Number(assignMatch[1])
        day.assignments ??= []
        if (method === 'PUT') {
          const found = day.assignments.find((a) => a.id === assignmentId)
          if (!found) return notFound('Assignment not found')
          Object.assign(found, body)
          mutated = true
          return finish(ok({ assignment: found }))
        }
        if (method === 'DELETE') {
          day.assignments = day.assignments.filter((a) => a.id !== assignmentId)
          day.assignments.forEach((a, idx) => {
            a.order_index = idx
          })
          mutated = true
          return finish(ok({ success: true }))
        }
      }
    }

    // Cross-day assignment endpoints: /trips/:id/assignments/:assignmentId/...
    const crossAssignMatch = /^assignments\/(\d+)\/(move|time|notes|transport|route|participants|end-day|stay)$/.exec(sub)
    if (crossAssignMatch) {
      const assignmentId = Number(crossAssignMatch[1])
      const action = crossAssignMatch[2]
      let sourceDay: Day | undefined
      let found: Assignment | undefined
      for (const d of state.days[tripId]) {
        const a = (d.assignments || []).find((x) => x.id === assignmentId)
        if (a) {
          sourceDay = d
          found = a
          break
        }
      }
      if (!sourceDay || !found) return notFound('Assignment not found')

      if (action === 'participants' && method === 'GET') {
        return ok({ participants: found.participants || [] })
      }
      if (action === 'move' && method === 'PUT') {
        const newDayId = Number(body.new_day_id)
        const targetDay = state.days[tripId].find((d) => d.id === newDayId)
        if (!targetDay) return notFound('Target day not found')
        sourceDay.assignments = (sourceDay.assignments || []).filter((a) => a.id !== assignmentId)
        sourceDay.assignments.forEach((a, idx) => {
          a.order_index = idx
        })
        found.day_id = newDayId
        targetDay.assignments ??= []
        const insertAt = typeof body.order_index === 'number' ? Math.max(0, Math.min(body.order_index, targetDay.assignments.length)) : targetDay.assignments.length
        targetDay.assignments.splice(insertAt, 0, found)
        targetDay.assignments.forEach((a, idx) => {
          a.order_index = idx
        })
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'time' && method === 'PUT') {
        if (body.place_time !== undefined) found.assignment_time = body.place_time ? String(body.place_time) : null
        if (body.end_time !== undefined) found.assignment_end_time = body.end_time ? String(body.end_time) : null
        found.place = { ...found.place, ...localVisitTimes(found.place, found) }
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'notes' && method === 'PUT') {
        found.notes = body.notes ? String(body.notes) : null
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'transport' && method === 'PUT') {
        if (body.direction === 'incoming') {
          found.incoming_leg_transport_mode = body.transport_mode ? String(body.transport_mode) : null
        } else {
          found.leg_transport_mode = body.transport_mode ? String(body.transport_mode) : null
        }
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'route' && method === 'PUT') {
        found.route_excluded = Boolean(body.excluded)
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'end-day' && method === 'PUT') {
        found.end_day = Boolean(body.end_day)
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'stay' && method === 'PUT') {
        found.stay_minutes = typeof body.stay_minutes === 'number' ? body.stay_minutes : null
        mutated = true
        return finish(ok({ assignment: found }))
      }
      if (action === 'participants' && method === 'PUT') {
        mutated = true
        return finish(ok({ participants: found.participants || [] }))
      }
    }

    // Places
    if (sub === 'places') {
      if (method === 'GET') return ok({ places: state.places[tripId] })
      if (method === 'POST') {
        const categoryId = typeof body.category_id === 'number' ? body.category_id : null
        const place: Place = {
          id: allocId(state),
          trip_id: tripId,
          name: String(body.name || 'Unnamed Place').trim() || 'Unnamed Place',
          description: typeof body.description === 'string' ? body.description : null,
          lat: typeof body.lat === 'number' ? body.lat : null,
          lng: typeof body.lng === 'number' ? body.lng : null,
          address: typeof body.address === 'string' ? body.address : null,
          category_id: categoryId,
          category: resolveCategory(state.categories, categoryId),
          price: typeof body.price === 'number' ? body.price : null,
          currency: typeof body.currency === 'string' ? body.currency : trip.currency,
          place_time: typeof body.place_time === 'string' ? body.place_time : null,
          end_time: typeof body.end_time === 'string' ? body.end_time : null,
          duration_minutes: typeof body.duration_minutes === 'number' ? body.duration_minutes : null,
          notes: typeof body.notes === 'string' ? body.notes : null,
          image_url: typeof body.image_url === 'string' ? body.image_url : null,
          website: typeof body.website === 'string' ? body.website : null,
          phone: typeof body.phone === 'string' ? body.phone : null,
          tags: Array.isArray(body.tags) ? (body.tags as Tag[]) : [],
          created_at: now,
          updated_at: now,
        }
        state.places[tripId].push(place)
        recomputeTripCounts(state, trip)
        mutated = true
        return finish(ok({ place }, 201))
      }
    }
    if (sub === 'places/bulk-delete' && method === 'POST') {
      const ids = new Set(Array.isArray(body.ids) ? (body.ids as number[]) : [])
      state.places[tripId] = state.places[tripId].filter((p) => !ids.has(p.id))
      for (const d of state.days[tripId]) {
        d.assignments = (d.assignments || []).filter((a) => !ids.has(a.place_id))
      }
      recomputeTripCounts(state, trip)
      mutated = true
      return finish(ok({ success: true }))
    }
    if (sub === 'places/bulk-update' && method === 'POST') {
      const ids = new Set(Array.isArray(body.ids) ? (body.ids as number[]) : [])
      const { ids: _omit, ...patch } = body
      for (const p of state.places[tripId]) {
        if (!ids.has(p.id)) continue
        Object.assign(p, patch, { updated_at: now })
        if (patch.category_id !== undefined) {
          p.category = resolveCategory(state.categories, typeof patch.category_id === 'number' ? patch.category_id : null)
        }
      }
      mutated = true
      return finish(ok({ places: state.places[tripId] }))
    }
    const placeMatch = /^places\/(\d+)(?:\/(.*))?$/.exec(sub)
    if (placeMatch) {
      const placeId = Number(placeMatch[1])
      const placeTail = placeMatch[2] || ''
      const place = state.places[tripId].find((p) => p.id === placeId)
      if (!place) return notFound('Place not found')

      if (!placeTail) {
        if (method === 'GET') return ok({ place })
        if (method === 'PUT') {
          Object.assign(place, body, { updated_at: now })
          if (body.category_id !== undefined) {
            place.category = resolveCategory(state.categories, typeof body.category_id === 'number' ? body.category_id : null)
          }
          for (const d of state.days[tripId]) {
            for (const a of d.assignments || []) {
              if (a.place_id === placeId) a.place = makePlaceProjection(place, a)
            }
          }
          mutated = true
          return finish(ok({ place }))
        }
        if (method === 'DELETE') {
          state.places[tripId] = state.places[tripId].filter((p) => p.id !== placeId)
          for (const d of state.days[tripId]) {
            d.assignments = (d.assignments || []).filter((a) => a.place_id !== placeId)
          }
          recomputeTripCounts(state, trip)
          mutated = true
          return finish(ok({ success: true }))
        }
      }
      if (placeTail === 'rating') {
        if (method === 'PUT') {
          const rating = Number(body.rating) || 5
          place.ratings = [{ user_id: state.user.id, username: state.user.username, rating }]
          place.rating_avg = rating
          place.rating_count = 1
          mutated = true
          return finish(ok({ place }))
        }
        if (method === 'DELETE') {
          place.ratings = []
          place.rating_avg = null
          place.rating_count = 0
          mutated = true
          return finish(ok({ place }))
        }
      }
      if (placeTail === 'image') {
        return ok({ place, image_url: place.image_url ?? null })
      }
    }

    // Packing
    if (sub === 'packing') {
      if (method === 'GET') return ok({ items: state.packingItems[tripId] })
      if (method === 'POST') {
        const item: PackingItem = {
          id: allocId(state),
          trip_id: tripId,
          name: String(body.name || 'Item').trim() || 'Item',
          category: typeof body.category === 'string' && body.category.trim() ? body.category.trim() : 'General',
          checked: body.checked ? 1 : 0,
          sort_order: state.packingItems[tripId].length,
          weight_grams: typeof body.weight_grams === 'number' ? body.weight_grams : null,
          bag_id: typeof body.bag_id === 'number' ? body.bag_id : null,
          quantity: typeof body.quantity === 'number' && body.quantity > 0 ? body.quantity : 1,
          is_private: body.is_private ? 1 : 0,
          owner_id: state.user.id,
          owner_username: state.user.username,
          created_at: now,
          updated_at: now,
        }
        state.packingItems[tripId].push(item)
        mutated = true
        return finish(ok({ item }, 201))
      }
    }
    if (sub === 'packing/import' && method === 'POST') {
      const incoming = Array.isArray(body.items) ? (body.items as Array<{ name?: string; category?: string; quantity?: number }>) : []
      const created: PackingItem[] = []
      for (const rawItem of incoming) {
        const name = String(rawItem?.name || '').trim()
        if (!name) continue
        const item: PackingItem = {
          id: allocId(state),
          trip_id: tripId,
          name,
          category: rawItem.category?.trim() || 'General',
          checked: 0,
          sort_order: state.packingItems[tripId].length,
          quantity: typeof rawItem.quantity === 'number' && rawItem.quantity > 0 ? rawItem.quantity : 1,
          is_private: 0,
          owner_id: state.user.id,
          owner_username: state.user.username,
          created_at: now,
          updated_at: now,
        }
        state.packingItems[tripId].push(item)
        created.push(item)
      }
      mutated = true
      return finish(ok({ items: created }, 201))
    }
    if (sub === 'packing/reorder' && method === 'PUT') {
      const orderedIds = Array.isArray(body.orderedIds) ? (body.orderedIds as number[]) : []
      const map = new Map(state.packingItems[tripId].map((i) => [i.id, i]))
      const next: PackingItem[] = []
      for (const id of orderedIds) {
        const found = map.get(id)
        if (found) {
          next.push(found)
          map.delete(id)
        }
      }
      for (const rest of map.values()) next.push(rest)
      next.forEach((i, idx) => {
        i.sort_order = idx
      })
      state.packingItems[tripId] = next
      mutated = true
      return finish(ok({ items: next }))
    }
    if (sub === 'packing/bags') {
      if (method === 'GET') return ok({ bags: state.packingBags[tripId] })
      if (method === 'POST') {
        const bag: PackingBag = {
          id: allocId(state),
          trip_id: tripId,
          name: String(body.name || 'Bag'),
          color: String(body.color || '#2563eb'),
          weight_limit_grams: typeof body.weight_limit_grams === 'number' ? body.weight_limit_grams : null,
          sort_order: state.packingBags[tripId].length,
          user_id: state.user.id,
          created_at: now,
          members: [],
        }
        state.packingBags[tripId].push(bag)
        mutated = true
        return finish(ok({ bag }, 201))
      }
    }
    if (sub === 'packing/templates') {
      return ok({ templates: [] })
    }
    if (sub === 'packing/category-assignees') {
      return ok({ assignees: {} })
    }
    const packMatch = /^packing\/(\d+)(?:\/(.*))?$/.exec(sub)
    if (packMatch) {
      const itemId = Number(packMatch[1])
      const item = state.packingItems[tripId].find((i) => i.id === itemId)
      if (!item) return notFound('Packing item not found')
      if (method === 'PUT') {
        if (body.name !== undefined) item.name = String(body.name)
        if (body.category !== undefined) item.category = body.category ? String(body.category) : null
        if (body.checked !== undefined) item.checked = body.checked ? 1 : 0
        if (body.quantity !== undefined) item.quantity = Number(body.quantity) || 1
        if (body.packed_quantity !== undefined) item.packed_quantity = body.packed_quantity === null ? null : Number(body.packed_quantity)
        if (body.weight_grams !== undefined) item.weight_grams = body.weight_grams === null ? null : Number(body.weight_grams)
        if (body.bag_id !== undefined) item.bag_id = body.bag_id === null ? null : Number(body.bag_id)
        item.updated_at = now
        mutated = true
        return finish(ok({ item }))
      }
      if (method === 'DELETE') {
        state.packingItems[tripId] = state.packingItems[tripId].filter((i) => i.id !== itemId)
        mutated = true
        return finish(ok({ success: true }))
      }
    }

    // Todo
    if (sub === 'todo') {
      if (method === 'GET') return ok({ items: state.todoItems[tripId] })
      if (method === 'POST') {
        const item: TodoItem = {
          id: allocId(state),
          trip_id: tripId,
          name: String(body.name || 'Task').trim() || 'Task',
          category: typeof body.category === 'string' ? body.category : null,
          checked: body.checked ? 1 : 0,
          sort_order: state.todoItems[tripId].length,
          due_date: typeof body.due_date === 'string' ? body.due_date : null,
          description: typeof body.description === 'string' ? body.description : null,
          assigned_user_id: typeof body.assigned_user_id === 'number' ? body.assigned_user_id : state.user.id,
          priority: typeof body.priority === 'number' ? body.priority : 1,
        }
        state.todoItems[tripId].push(item)
        mutated = true
        return finish(ok({ item }, 201))
      }
    }
    if (sub === 'todo/reorder' && method === 'PUT') {
      const orderedIds = Array.isArray(body.orderedIds) ? (body.orderedIds as number[]) : []
      const map = new Map(state.todoItems[tripId].map((i) => [i.id, i]))
      const next: TodoItem[] = []
      for (const id of orderedIds) {
        const found = map.get(id)
        if (found) {
          next.push(found)
          map.delete(id)
        }
      }
      for (const rest of map.values()) next.push(rest)
      next.forEach((i, idx) => {
        i.sort_order = idx
      })
      state.todoItems[tripId] = next
      mutated = true
      return finish(ok({ items: next }))
    }
    if (sub === 'todo/category-assignees') {
      return ok({ assignees: {} })
    }
    const todoMatch = /^todo\/(\d+)$/.exec(sub)
    if (todoMatch) {
      const itemId = Number(todoMatch[1])
      const item = state.todoItems[tripId].find((i) => i.id === itemId)
      if (!item) return notFound('Todo item not found')
      if (method === 'PUT') {
        if (body.name !== undefined) item.name = String(body.name)
        if (body.category !== undefined) item.category = body.category ? String(body.category) : null
        if (body.checked !== undefined) item.checked = body.checked ? 1 : 0
        if (body.due_date !== undefined) item.due_date = body.due_date ? String(body.due_date) : null
        if (body.description !== undefined) item.description = body.description ? String(body.description) : null
        if (body.priority !== undefined) item.priority = Number(body.priority) || 1
        mutated = true
        return finish(ok({ item }))
      }
      if (method === 'DELETE') {
        state.todoItems[tripId] = state.todoItems[tripId].filter((i) => i.id !== itemId)
        mutated = true
        return finish(ok({ success: true }))
      }
    }

    // Budget
    if (sub === 'budget') {
      if (method === 'GET') return ok({ items: state.budgetItems[tripId] })
      if (method === 'POST') {
        const totalPrice = Number(body.total_price) || 0
        const item: BudgetItem = {
          id: allocId(state),
          trip_id: tripId,
          category: typeof body.category === 'string' && body.category ? body.category : 'other',
          name: String(body.name || 'Expense').trim() || 'Expense',
          total_price: totalPrice,
          currency: typeof body.currency === 'string' ? body.currency : trip.currency,
          exchange_rate: typeof body.exchange_rate === 'number' ? body.exchange_rate : 1,
          persons: typeof body.persons === 'number' ? body.persons : 1,
          days: typeof body.days === 'number' ? body.days : 1,
          note: typeof body.note === 'string' ? body.note : null,
          expense_date: typeof body.expense_date === 'string' ? body.expense_date : (trip.start_date ?? null),
          sort_order: state.budgetItems[tripId].length,
          created_at: now,
          members: [{ user_id: state.user.id, paid: 1, username: state.user.username, amount: totalPrice }],
          payers: [{ user_id: state.user.id, amount: totalPrice, username: state.user.username }],
          receipts: [],
        }
        state.budgetItems[tripId].push(item)
        mutated = true
        return finish(ok({ item }, 201))
      }
    }
    if (sub === 'budget/settlement' || sub === 'budget/summary/per-person') {
      return ok(computeBudgetSettlement(state, tripId, query.base))
    }
    if (sub === 'budget/reorder/items' && method === 'PUT') {
      const orderedIds = Array.isArray(body.orderedIds) ? (body.orderedIds as number[]) : []
      const map = new Map(state.budgetItems[tripId].map((i) => [i.id, i]))
      const next: BudgetItem[] = []
      for (const id of orderedIds) {
        const found = map.get(id)
        if (found) {
          next.push(found)
          map.delete(id)
        }
      }
      for (const rest of map.values()) next.push(rest)
      next.forEach((item, idx) => {
        item.sort_order = idx
      })
      state.budgetItems[tripId] = next
      mutated = true
      return finish(ok({ items: next }))
    }
    if (sub === 'budget/reorder/categories' && method === 'PUT') {
      const orderedCategories = Array.isArray(body.orderedCategories) ? (body.orderedCategories as string[]) : []
      const rank = new Map(orderedCategories.map((cat, idx) => [cat, idx]))
      const next = [...state.budgetItems[tripId]].sort((a, b) => {
        const ra = rank.get(a.category) ?? Number.MAX_SAFE_INTEGER
        const rb = rank.get(b.category) ?? Number.MAX_SAFE_INTEGER
        if (ra !== rb) return ra - rb
        return (a.sort_order ?? 0) - (b.sort_order ?? 0)
      })
      next.forEach((item, idx) => {
        item.sort_order = idx
      })
      state.budgetItems[tripId] = next
      mutated = true
      return finish(ok({ items: next }))
    }
    const budgetMatch = /^budget\/(\d+)(?:\/(.*))?$/.exec(sub)
    if (budgetMatch) {
      const itemId = Number(budgetMatch[1])
      const budgetTail = budgetMatch[2] || ''
      const item = state.budgetItems[tripId].find((i) => i.id === itemId)
      if (!item) return notFound('Budget item not found')

      if (!budgetTail) {
        if (method === 'PUT') {
          const { member_ids: _memberIds, fallback_fx: _fx, ...fields } = body
          if (fields.total_price !== undefined) {
            fields.total_price = Number(fields.total_price) || 0
          }
          Object.assign(item, fields)
          if (
            fields.total_price !== undefined &&
            Array.isArray(item.members) &&
            item.members.length === 1 &&
            fields.members === undefined
          ) {
            item.members[0] = { ...item.members[0], amount: item.total_price }
          }
          if (
            fields.total_price !== undefined &&
            Array.isArray(item.payers) &&
            item.payers.length === 1 &&
            fields.payers === undefined
          ) {
            item.payers[0] = { ...item.payers[0], amount: item.total_price }
          }
          mutated = true
          return finish(ok({ item }))
        }
        if (method === 'DELETE') {
          state.budgetItems[tripId] = state.budgetItems[tripId].filter((i) => i.id !== itemId)
          mutated = true
          return finish(ok({ success: true }))
        }
      }

      if (budgetTail === 'members' && method === 'PUT') {
        const userIds = Array.isArray(body.user_ids) ? (body.user_ids as number[]) : []
        const prevPaid = new Map((item.members || []).map((m) => [m.user_id, m.paid]))
        const perPerson = userIds.length > 0 ? item.total_price / userIds.length : item.total_price
        item.members = userIds.map((uid) => ({
          user_id: uid,
          paid: prevPaid.get(uid) ?? 0,
          username: uid === state.user.id ? state.user.username : `Traveler ${uid}`,
          amount: perPerson,
        }))
        item.persons = item.members.length || 1
        mutated = true
        return finish(ok({ members: item.members, item }))
      }

      const memberPaidMatch = /^members\/(\d+)\/paid$/.exec(budgetTail)
      if (memberPaidMatch && method === 'PUT') {
        const targetUserId = Number(memberPaidMatch[1])
        const paidVal = body.paid ? 1 : 0
        item.members = (item.members || []).map((m) =>
          m.user_id === targetUserId ? { ...m, paid: paidVal } : m,
        )
        mutated = true
        return finish(ok({ item, members: item.members }))
      }

      if (budgetTail === 'payers' && method === 'PUT') {
        const rawPayers = Array.isArray(body.payers)
          ? (body.payers as Array<{ user_id: number; amount: number }>)
          : []
        item.payers = rawPayers.map((p) => ({
          user_id: Number(p.user_id),
          amount: Number(p.amount) || 0,
          username: Number(p.user_id) === state.user.id ? state.user.username : `Traveler ${p.user_id}`,
        }))
        mutated = true
        return finish(ok({ item, payers: item.payers }))
      }
    }

    // Reservations
    if (sub === 'reservations') {
      if (method === 'GET') return ok({ reservations: state.reservations[tripId] })
      if (method === 'POST') {
        const reservation = {
          id: allocId(state),
          trip_id: tripId,
          ...body,
          created_at: now,
        } as unknown as Reservation
        state.reservations[tripId].push(reservation)
        mutated = true
        return finish(ok({ reservation }, 201))
      }
    }
    const resMatch = /^reservations\/(\d+)(?:\/(.*))?$/.exec(sub)
    if (resMatch) {
      const resId = Number(resMatch[1])
      const reservation = state.reservations[tripId].find((r) => r.id === resId)
      if (!reservation) return notFound('Reservation not found')
      if (method === 'PUT') {
        Object.assign(reservation, body)
        mutated = true
        return finish(ok({ reservation }))
      }
      if (method === 'DELETE') {
        state.reservations[tripId] = state.reservations[tripId].filter((r) => r.id !== resId)
        mutated = true
        return finish(ok({ success: true }))
      }
    }

    // Accommodations
    if (sub === 'accommodations') {
      if (method === 'GET') return ok({ accommodations: state.accommodations[tripId] })
      if (method === 'POST') {
        const accommodation = {
          id: allocId(state),
          trip_id: tripId,
          ...body,
          created_at: now,
        } as unknown as Accommodation
        state.accommodations[tripId].push(accommodation)
        mutated = true
        return finish(ok({ accommodation }, 201))
      }
    }
    const accMatch = /^accommodations\/(\d+)$/.exec(sub)
    if (accMatch) {
      const accId = Number(accMatch[1])
      const accommodation = state.accommodations[tripId].find((a) => a.id === accId)
      if (!accommodation) return notFound('Accommodation not found')
      if (method === 'PUT') {
        Object.assign(accommodation, body)
        mutated = true
        return finish(ok({ accommodation }))
      }
      if (method === 'DELETE') {
        state.accommodations[tripId] = state.accommodations[tripId].filter((a) => a.id !== accId)
        mutated = true
        return finish(ok({ success: true }))
      }
    }

    // Other trip sub-resources (safe local defaults)
    if (sub === 'files') return ok({ files: state.files[tripId] })
    if (sub === 'tags') return ok({ tags: state.tripTags[tripId] })
    if (sub === 'tours') return ok({ tours: [] })
    if (sub.startsWith('roadtrip/')) return ok({ vias: [], tracks: [] })
    if (sub.startsWith('collab/')) return ok({ notes: [], links: [], polls: [], messages: [] })
    if (sub === 'share-link' || sub === 'invite-link') return ok({ link: null, share: null })
    if (sub.startsWith('docsync/')) return ok({ providers: [], connections: [], links: [], items: [] })
    if (sub.startsWith('collections')) return ok({ collections: [] })
    return ok({ success: true })
  }

  // Maps & Place Search (local match across existing places)
  if (path === '/maps/search' || path === '/maps/nearby') {
    const q = String(body.query || query.q || '').trim().toLowerCase()
    const allPlaces = Object.values(state.places).flat()
    const matched = allPlaces
      .filter((p) => !q || p.name.toLowerCase().includes(q) || (p.address || '').toLowerCase().includes(q))
      .slice(0, 10)
      .map((p) => ({
        osm_id: `local:${p.id}`,
        name: p.name,
        address: p.address || '',
        lat: p.lat ?? 35.0116,
        lng: p.lng ?? 135.7681,
        category: p.category?.name || 'Sightseeing',
      }))
    return ok({ places: matched, source: 'local' })
  }
  if (path === '/maps/autocomplete') {
    const input = String(body.input || '').trim().toLowerCase()
    const allPlaces = Object.values(state.places).flat()
    const suggestions = allPlaces
      .filter((p) => !input || p.name.toLowerCase().includes(input))
      .slice(0, 8)
      .map((p) => ({
        placeId: `local:${p.id}`,
        mainText: p.name,
        secondaryText: p.address || '',
      }))
    return ok({ suggestions, source: 'local' })
  }
  if (path.startsWith('/maps/details/')) {
    const rawId = decodeURIComponent(path.slice('/maps/details/'.length))
    const numId = Number(rawId.replace(/^local:/, ''))
    const found = Object.values(state.places).flat().find((p) => p.id === numId)
    return ok({
      place: found
        ? {
            name: found.name,
            address: found.address || '',
            lat: found.lat ?? 35.0116,
            lng: found.lng ?? 135.7681,
          }
        : null,
    })
  }
  if (path === '/maps/reverse') {
    const lat = Number(query.lat) || 0
    const lng = Number(query.lng) || 0
    return ok({ address: `${lat.toFixed(4)}, ${lng.toFixed(4)}`, name: `${lat.toFixed(4)}, ${lng.toFixed(4)}` })
  }
  if (path === '/maps/pois') return ok({ pois: [], source: 'local', truncated: false })
  if (path === '/maps/area') return ok({ results: [], truncated: false })
  if (path === '/plugin-search') return ok({ places: [] })

  // Weather safe fallback
  if (path === '/weather' || path === '/weather/detailed') {
    return ok({ available: false, unavailable: true })
  }

  // Plugin hook & secondary view safe defaults
  if (path.startsWith('/trip-warnings/')) return ok({ warnings: [] })
  if (path.startsWith('/view-contributions/')) return ok({ contributions: [] })
  if (path.startsWith('/map-markers/')) return ok({ markers: [] })
  if (path.startsWith('/map-layers/')) return ok({ layers: [] })
  if (path.startsWith('/day-schedule/')) return ok({ items: [] })
  if (path.startsWith('/day-tints/')) return ok({ tints: [] })
  if (path === '/trip-card-contributions') return ok({ contributions: [] })
  if (path === '/atlas-layers') return ok({ layers: [] })
  if (path.startsWith('/place-details/')) return ok({ providers: [] })
  if (path.startsWith('/collections')) return ok({ collections: [], items: [] })
  if (path.startsWith('/journeys')) return ok({ journeys: [], suggestions: [], trips: [], entries: [] })
  if (path.startsWith('/atlas')) return ok({ countries: [], visited: [], trips: [], stats: {} })
  if (path.startsWith('/vacay')) return ok({ entries: [], holidays: [], settings: {} })
  if (path.startsWith('/mail-ingest') || path.startsWith('/mail/')) return ok({ enabled: false, pending: 0, items: [] })
  if (path.startsWith('/help/')) return ok({ sections: [], slug: '', title: 'Help', markdown: '' })
  if (path.startsWith('/integrations/')) return ok({ connected: false, settings: {} })

  return ok({ ok: true })
}

function buildAxiosResponse(
  config: InternalAxiosRequestConfig,
  result: LocalApiResult,
): AxiosResponse {
  return {
    data: result.data,
    status: result.status,
    statusText: result.status >= 200 && result.status < 300 ? 'OK' : 'Error',
    headers: result.headers ?? { 'content-type': 'application/json' },
    config,
    request: {},
  }
}

// TREK uses fetch directly for probes, exports and a few upstream server
// features. Keep those local without claiming the host's /api namespace.
function isTrekFetchPath(path: string): boolean {
  return /^\/api\/health(?:\/features)?\/?$/.test(path)
    || /^\/api\/auth\/(?:ws-token|logout|resource-token|oidc\/exchange)\/?$/.test(path)
    || /^\/api\/trips\/\d+(?:\/|$)/.test(path)
    || /^\/api\/(?:journeys\/\d+\/)?assistant(?:\/|$)/.test(path)
    || /^\/api\/(?:routing\/valhalla|backup\/download)\//.test(path)
    || path === '/api/notifications/push/subscriptions'
    || path === '/api/admin/llm/local/pull'
    || path === '/api/feed/user/token'
}

let localBackendInstalled = false

export function installLocalBackendAdapter(client: AxiosInstance): void {
  const adapter: AxiosAdapter = async (config) => {
    const baseURL = config.baseURL || ''
    const urlPart = config.url || '/'
    const fullUrl = urlPart.startsWith('http://') || urlPart.startsWith('https://')
      ? urlPart
      : `${baseURL.replace(/\/$/, '')}/${urlPart.replace(/^\//, '')}`

    if (config.signal?.aborted) {
      throw new AxiosError('canceled', 'ERR_CANCELED', config)
    }

    const result = await handleLocalApiRequest(
      config.method || 'GET',
      fullUrl,
      config.data,
      config.params as Record<string, unknown> | undefined,
    )
    const response = buildAxiosResponse(config, result)
    if (result.status >= 400) {
      throw new AxiosError(
        `Request failed with status code ${result.status}`,
        result.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
        config,
        {},
        response,
      )
    }
    return response
  }

  client.defaults.adapter = adapter

  if (typeof window !== 'undefined' && typeof window.fetch === 'function' && !localBackendInstalled) {
    localBackendInstalled = true
    const nativeFetch = window.fetch.bind(window)
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
      const url = new URL(urlStr, window.location.href)
      if (url.protocol === location.protocol && url.host === location.host && isTrekFetchPath(url.pathname)) {
        const method = init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET') || 'GET'
        const result = await handleLocalApiRequest(method, url.pathname + url.search, init?.body)
        if (result.rawBody !== undefined) {
          return new Response(result.rawBody, {
            status: result.status,
            headers: result.headers ?? { 'content-type': 'text/plain; charset=utf-8' },
          })
        }
        return new Response(JSON.stringify(result.data), {
          status: result.status,
          headers: result.headers ?? { 'content-type': 'application/json' },
        })
      }
      return nativeFetch(input, init)
    }
  }
}

export function isLocalFirstMode(): boolean {
  return localBackendInstalled
}

export { axios }
