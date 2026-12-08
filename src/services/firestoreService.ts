import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  Unsubscribe,
  WriteBatch,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  AttendeeRegistration,
  EmployeeRoster,
  FloorPlanData,
  LuckyDrawRecord,
  PartyConfig,
  Prize,
  SimulationSnapshot,
  TableMarker,
} from '../types/party';
import { INITIAL_PRIZES, INITIAL_ROSTER } from '../data/mockEmployees';
import {
  handleFirestoreError,
  isOfflineOrNetworkError,
  isPermissionError,
  OperationType,
} from '../utils/firestoreErrors';

const COLLECTIONS = {
  CONFIG: 'config',
  FLOOR_PLANS: 'floorPlans',
  SIMULATION_SNAPSHOTS: 'simulationSnapshots',
  ROSTER: 'roster',
  PRIZES: 'prizes',
  REGISTRATIONS: 'registrations',
  LUCKY_WINNERS: 'luckyWinners',
} as const;

const CONFIG_DOC_ID = 'main';
const FLOOR_PLAN_DOC_ID = 'main';
const SIMULATION_SNAPSHOT_DOC_ID = 'main';
const ACTIVE_REG_LOCAL_KEY = 'party_my_registration_id_v1';
const ACTIVE_REG_DOC_LOCAL_KEY = 'party_my_registration_doc_v1';

const CACHE_KEYS = {
  CONFIG: 'party_fs_cache_config_v1',
  FLOOR_PLAN: 'party_fs_cache_floorplan_v1',
  ROSTER: 'party_fs_cache_roster_v2',
  PRIZES: 'party_fs_cache_prizes_v1',
  REGISTRATIONS: 'party_fs_cache_regs_v1',
  LUCKY_WINNERS: 'party_fs_cache_winners_v1',
  SIMULATION_SNAPSHOT: 'party_sim_snapshot_v1',
  SIMULATION_PRIZES_BACKUP: 'party_sim_prizes_backup_v1',
} as const;

export const DEFAULT_PARTY_CONFIG: PartyConfig = {
  eventName: 'งานเลี้ยงสังสรรค์ (Party Celebration)',
  eventSubtitle: 'ฉลองค่ำคืนแห่งความสุขและความสำเร็จร่วมกัน',
  eventDate: 'วันงานเลี้ยงสังสรรค์ | 18:00 น. เป็นต้นไป',
  eventVenue: 'ห้องจัดเลี้ยง (Grand Ballroom)',
  eventContact: 'จุดต้อนรับหน้างาน',
  ticketTitle: 'OFFICIAL PARTY PASS & TABLE PASS',
  registrationSubtitle: 'กรอกรหัสพนักงาน เบอร์โทรศัพท์ และอัปโหลดรูปภาพจากเครื่องเพื่อใช้แสดงผลรางวัล',
  themeColor: 'vibrant-party',
  isRegistrationOpen: true,
  blockedGroups: ['ผู้บริหาร/กรรมการ'],
  autoBlockPreviousWinners: true,
  isVipTriggerActive: false,
  vipActivePrizeId: 'PRIZE-01',
  claimCountdownEndAt: '',
  claimCountdownWinnerId: '',
  claimCountdownPrizeId: '',
  hasFloorPlan: false,
  isSimulationMode: false,
  simulationStartedAt: '',
};

function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeCache<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore localStorage quota or private mode errors
  }
}

function clip(val: string | undefined | null, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

export function toSafeDocId(prefix: string, raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9_\-]/g, '_');
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  }
  const base = `${prefix}${cleaned || 'ITEM'}`;
  // Append short hash if characters were replaced so distinct non-ASCII IDs never collide
  const needsHash = !/^[A-Za-z0-9_\-]+$/.test(raw.trim());
  const full = needsHash ? `${base}_${hash.toString(36)}` : base;
  return full.slice(0, 120).replace(/[^A-Za-z0-9_\-]/g, '_');
}

export function toWinnerDocId(employeeId: string): string {
  return toSafeDocId('WIN_', employeeId.trim().toUpperCase());
}

let syncChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  try {
    syncChannel = new BroadcastChannel('party_realtime_sync_channel');
  } catch {
    syncChannel = null;
  }
}

type SyncArea = 'config' | 'roster' | 'prizes' | 'registrations' | 'winners' | 'all';

function emitLocalSync(area: SyncArea) {
  if (syncChannel) {
    try {
      syncChannel.postMessage({ area, timestamp: Date.now() });
    } catch {
      // ignore broadcast failures
    }
  }
}

function sanitizeConfigPayload(config: PartyConfig, seeded = true): Record<string, unknown> {
  const blocked = Array.isArray(config.blockedGroups)
    ? config.blockedGroups.map((g) => clip(g, 100)).filter(Boolean).slice(0, 50)
    : [];

  return {
    eventName: clip(config.eventName, 200) || DEFAULT_PARTY_CONFIG.eventName,
    eventSubtitle: clip(config.eventSubtitle, 250),
    eventDate: clip(config.eventDate, 150),
    eventVenue: clip(config.eventVenue, 250),
    eventContact: clip(config.eventContact, 200),
    ticketTitle: clip(config.ticketTitle, 150) || DEFAULT_PARTY_CONFIG.ticketTitle,
    registrationSubtitle:
      clip(config.registrationSubtitle, 300) || DEFAULT_PARTY_CONFIG.registrationSubtitle,
    themeColor: clip(config.themeColor, 50) || 'vibrant-party',
    isRegistrationOpen: Boolean(config.isRegistrationOpen),
    blockedGroups: blocked,
    autoBlockPreviousWinners: Boolean(config.autoBlockPreviousWinners),
    isVipTriggerActive: Boolean(config.isVipTriggerActive),
    vipActivePrizeId: clip(config.vipActivePrizeId, 128),
    claimCountdownEndAt: clip(config.claimCountdownEndAt, 64),
    claimCountdownWinnerId: clip(config.claimCountdownWinnerId, 128),
    claimCountdownPrizeId: clip(config.claimCountdownPrizeId, 128),
    hasFloorPlan: Boolean(config.hasFloorPlan),
    isSimulationMode: Boolean(config.isSimulationMode),
    simulationStartedAt: clip(config.simulationStartedAt, 64),
    seeded,
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeFloorPlanPayload(plan: FloorPlanData): Record<string, unknown> {
  const markers: TableMarker[] = Array.isArray(plan.markers)
    ? plan.markers
        .filter((m) => m && typeof m.tableNumber === 'string' && m.tableNumber.trim().length > 0)
        .slice(0, 300)
        .map((m) => ({
          tableNumber: clip(m.tableNumber, 150),
          x: Math.min(100, Math.max(0, Number(Number(m.x).toFixed(2)) || 0)),
          y: Math.min(100, Math.max(0, Number(Number(m.y).toFixed(2)) || 0)),
        }))
    : [];

  return {
    imageUrl: clip(plan.imageUrl, 450000),
    markers,
    updatedAt: clip(plan.updatedAt, 64) || new Date().toISOString(),
  };
}

function sanitizeRosterPayload(emp: EmployeeRoster): Record<string, unknown> {
  return {
    id: clip(emp.id, 128) || 'EMP',
    fullName: clip(emp.fullName, 200) || 'พนักงาน',
    nickname: clip(emp.nickname, 100),
    department: clip(emp.department, 150) || 'ทั่วไป',
    tableNumber: clip(emp.tableNumber, 150) || 'โต๊ะกลาง',
    groupRole: clip(emp.groupRole, 100) || 'พนักงานทั่วไป',
    phone: clip(emp.phone, 40),
    isBlockedFromDraw: Boolean(emp.isBlockedFromDraw),
  };
}

function sanitizePrizePayload(prize: Prize, sortOrder = 0): Record<string, unknown> {
  const qty = Math.min(10000, Math.max(1, Math.floor(Number(prize.quantity) || 1)));
  const rem = Math.min(qty, Math.max(0, Math.floor(Number(prize.remaining ?? qty))));
  return {
    id: clip(prize.id, 128),
    name: clip(prize.name, 200) || 'รางวัลพิเศษ',
    tier: clip(prize.tier, 150) || 'รางวัลพิเศษ',
    quantity: qty,
    remaining: rem,
    sponsor: clip(prize.sponsor, 200),
    iconName: clip(prize.iconName, 64),
    description: clip(prize.description, 400),
    color: clip(prize.color, 120),
    imageUrl: clip(prize.imageUrl, 450000),
    sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
  };
}

function sanitizeRegistrationPayload(
  reg: AttendeeRegistration,
  docId: string
): Record<string, unknown> {
  const empId = clip(reg.employeeId.toUpperCase(), 128) || clip(docId, 128) || 'EMP';
  return {
    id: clip(docId, 128) || 'REG_EMP',
    employeeId: empId,
    fullName: clip(reg.fullName, 200) || `พนักงาน ${empId}`,
    nickname: clip(reg.nickname, 100),
    department: clip(reg.department, 150) || 'พนักงานทั่วไป',
    tableNumber: clip(reg.tableNumber, 150) || 'โต๊ะกลาง',
    phone: clip(reg.phone, 40) || '-',
    selfieUrl: clip(reg.selfieUrl, 450000) || 'photo-pending',
    registeredAt: clip(reg.registeredAt, 64) || new Date().toISOString(),
    dietaryOrNote: clip(reg.dietaryOrNote, 300),
    groupRole: clip(reg.groupRole, 100) || 'พนักงานทั่วไป',
    isBlockedFromDraw: Boolean(reg.isBlockedFromDraw),
  };
}

function sanitizeWinnerPayload(record: LuckyDrawRecord): Record<string, unknown> {
  return {
    id: clip(record.id, 128),
    prizeId: clip(record.prizeId, 128),
    prizeName: clip(record.prizeName, 200) || 'รางวัลพิเศษ',
    prizeTier: clip(record.prizeTier, 150) || 'รางวัลพิเศษ',
    employeeId: clip(record.employeeId, 128),
    winnerName: clip(record.winnerName, 200) || 'ผู้โชคดี',
    nickname: clip(record.nickname, 100),
    department: clip(record.department, 150) || 'ทั่วไป',
    tableNumber: clip(record.tableNumber, 150) || 'โต๊ะกลาง',
    selfieUrl: clip(record.selfieUrl, 450000),
    prizeImageUrl: clip(record.prizeImageUrl, 450000),
    wonAt: clip(record.wonAt, 64) || new Date().toISOString(),
    round: Math.min(10000, Math.max(1, Math.floor(Number(record.round) || 1))),
  };
}

async function commitChunked(
  ops: Array<(batch: WriteBatch) => void>,
  chunkSize = 150,
  onProgress?: (completedBatches: number, totalBatches: number) => void
): Promise<void> {
  const totalBatches = Math.max(1, Math.ceil(ops.length / chunkSize));
  if (ops.length === 0) {
    onProgress?.(1, 1);
    return;
  }
  let completed = 0;
  for (let i = 0; i < ops.length; i += chunkSize) {
    const slice = ops.slice(i, i + chunkSize);
    const runBatch = async () => {
      const batch = writeBatch(db);
      slice.forEach((apply) => apply(batch));
      await batch.commit();
    };
    try {
      await runBatch();
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        // Retry once after brief backoff for transient long-polling / mobile blips
        await new Promise((r) => setTimeout(r, 400));
        await runBatch();
      } else {
        throw err;
      }
    }
    completed++;
    onProgress?.(completed, totalBatches);
  }
}

async function commitBatchedDeletes(collectionName: string): Promise<void> {
  let snap;
  try {
    snap = await getDocsFromServer(collection(db, collectionName));
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      snap = await getDocs(collection(db, collectionName));
    } else {
      throw err;
    }
  }
  if (snap.empty) return;
  const ops = snap.docs.map((d) => (batch: WriteBatch) => batch.delete(d.ref));
  await commitChunked(ops, 150);
}

let seedPromise: Promise<void> | null = null;
let rosterMutationDepth = 0;

export const FirestoreService = {
  getCachedConfig(): PartyConfig {
    const cached = readCache<PartyConfig>(CACHE_KEYS.CONFIG);
    if (!cached) return DEFAULT_PARTY_CONFIG;
    return {
      ...DEFAULT_PARTY_CONFIG,
      ...cached,
      blockedGroups: Array.isArray(cached.blockedGroups) ? cached.blockedGroups : [],
    };
  },

  getCachedRoster(): EmployeeRoster[] {
    const cached = readCache<EmployeeRoster[]>(CACHE_KEYS.ROSTER);
    if (Array.isArray(cached)) {
      return cached;
    }
    return [];
  },

  getCachedPrizes(): Prize[] {
    const cached = readCache<Prize[]>(CACHE_KEYS.PRIZES);
    if (Array.isArray(cached)) return cached;
    return INITIAL_PRIZES;
  },

  getCachedRegistrations(): AttendeeRegistration[] {
    const cached = readCache<AttendeeRegistration[]>(CACHE_KEYS.REGISTRATIONS);
    return Array.isArray(cached) ? cached : [];
  },

  getCachedLuckyWinners(): LuckyDrawRecord[] {
    const cached = readCache<LuckyDrawRecord[]>(CACHE_KEYS.LUCKY_WINNERS);
    return Array.isArray(cached) ? cached : [];
  },

  getMyRegistrationId(): string | null {
    try {
      return localStorage.getItem(ACTIVE_REG_LOCAL_KEY);
    } catch {
      return null;
    }
  },

  setMyRegistrationId(id: string) {
    try {
      localStorage.setItem(ACTIVE_REG_LOCAL_KEY, id);
    } catch {
      // ignore storage quota errors
    }
  },

  getMyRegistrationCached(): AttendeeRegistration | null {
    return readCache<AttendeeRegistration>(ACTIVE_REG_DOC_LOCAL_KEY);
  },

  setMyRegistrationCached(reg: AttendeeRegistration) {
    writeCache(ACTIVE_REG_DOC_LOCAL_KEY, reg);
  },

  clearMyRegistrationId() {
    try {
      localStorage.removeItem(ACTIVE_REG_LOCAL_KEY);
      localStorage.removeItem(ACTIVE_REG_DOC_LOCAL_KEY);
    } catch {
      // ignore
    }
  },

  clearLocalRegistrationsCache() {
    writeCache(CACHE_KEYS.REGISTRATIONS, []);
  },

  async lookupRosterByEmployeeId(employeeId: string): Promise<EmployeeRoster | null> {
    const trimmed = employeeId.trim().toUpperCase();
    if (!trimmed) return null;
    const docId = toSafeDocId('', trimmed);
    const ref = doc(db, COLLECTIONS.ROSTER, docId);
    try {
      const snap = await getDocFromServer(ref);
      if (snap.exists()) {
        return snap.data() as EmployeeRoster;
      }
      return null;
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        try {
          const cachedSnap = await getDoc(ref);
          return cachedSnap.exists() ? (cachedSnap.data() as EmployeeRoster) : null;
        } catch {
          return null;
        }
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.GET, `${COLLECTIONS.ROSTER}/${trimmed}`);
      }
      return null;
    }
  },

  async lookupRegistrationByEmployeeId(
    employeeId: string,
    options: { fromServer?: boolean } = { fromServer: true }
  ): Promise<AttendeeRegistration | null> {
    const trimmed = employeeId.trim().toUpperCase();
    if (!trimmed) return null;
    const docId = toSafeDocId('REG_', trimmed);
    const ref = doc(db, COLLECTIONS.REGISTRATIONS, docId);
    try {
      const snap = options.fromServer ? await getDocFromServer(ref) : await getDoc(ref);
      if (snap.exists()) {
        return snap.data() as AttendeeRegistration;
      }
      return null;
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        // Fallback to local Firestore cache only when genuinely offline
        try {
          const cachedSnap = await getDoc(ref);
          return cachedSnap.exists() ? (cachedSnap.data() as AttendeeRegistration) : null;
        } catch {
          return null;
        }
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.GET, `${COLLECTIONS.REGISTRATIONS}/REG_${trimmed}`);
      }
      return null;
    }
  },

  async verifyMyRegistrationExists(
    docId: string
  ): Promise<{ status: 'exists' | 'missing' | 'offline'; registration: AttendeeRegistration | null }> {
    const safeId = docId.trim();
    if (!safeId) return { status: 'missing', registration: null };
    const ref = doc(db, COLLECTIONS.REGISTRATIONS, safeId);
    try {
      const snap = await getDocFromServer(ref);
      if (snap.exists()) {
        const reg = snap.data() as AttendeeRegistration;
        this.setMyRegistrationCached(reg);
        return { status: 'exists', registration: reg };
      }
      // Registration was deleted/reset by admin on server — purge stale local pass & local cache
      this.clearMyRegistrationId();
      const remainingLocal = this.getCachedRegistrations().filter((r) => r.id !== safeId);
      writeCache(CACHE_KEYS.REGISTRATIONS, remainingLocal);
      return { status: 'missing', registration: null };
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        return { status: 'offline', registration: this.getMyRegistrationCached() };
      }
      return { status: 'offline', registration: this.getMyRegistrationCached() };
    }
  },

  async fetchMyRegistrationById(docId: string): Promise<AttendeeRegistration | null> {
    const safeId = docId.trim();
    if (!safeId) return null;
    try {
      const snap = await getDocFromServer(doc(db, COLLECTIONS.REGISTRATIONS, safeId));
      if (snap.exists()) {
        const reg = snap.data() as AttendeeRegistration;
        this.setMyRegistrationCached(reg);
        return reg;
      }
      this.clearMyRegistrationId();
      return null;
    } catch {
      try {
        const fallbackSnap = await getDoc(doc(db, COLLECTIONS.REGISTRATIONS, safeId));
        if (fallbackSnap.exists()) {
          const reg = fallbackSnap.data() as AttendeeRegistration;
          this.setMyRegistrationCached(reg);
          return reg;
        }
      } catch {
        // ignore
      }
      return null;
    }
  },

  async fetchRosterCount(): Promise<number | null> {
    try {
      const snap = await getCountFromServer(collection(db, COLLECTIONS.ROSTER));
      const count = snap.data().count;
      return Number.isFinite(count) && count > 0 ? count : null;
    } catch {
      return null;
    }
  },

  async fetchRegistrationsCount(): Promise<number | null> {
    try {
      const snap = await getCountFromServer(collection(db, COLLECTIONS.REGISTRATIONS));
      const count = snap.data().count;
      return Number.isFinite(count) && count >= 0 ? count : null;
    } catch {
      return null;
    }
  },

  getCachedFloorPlan(): FloorPlanData | null {
    const cached = readCache<FloorPlanData>(CACHE_KEYS.FLOOR_PLAN);
    if (!cached || !cached.imageUrl) return null;
    return {
      imageUrl: cached.imageUrl,
      markers: Array.isArray(cached.markers) ? cached.markers : [],
      updatedAt: cached.updatedAt || '',
    };
  },

  async fetchFloorPlan(): Promise<FloorPlanData | null> {
    try {
      const snap = await getDoc(doc(db, COLLECTIONS.FLOOR_PLANS, FLOOR_PLAN_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as FloorPlanData;
        const plan: FloorPlanData = {
          imageUrl: raw.imageUrl || '',
          markers: Array.isArray(raw.markers) ? raw.markers : [],
          updatedAt: raw.updatedAt || '',
        };
        if (plan.imageUrl) {
          writeCache(CACHE_KEYS.FLOOR_PLAN, plan);
          return plan;
        }
      }
      return null;
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        return this.getCachedFloorPlan();
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.GET, `${COLLECTIONS.FLOOR_PLANS}/${FLOOR_PLAN_DOC_ID}`);
      }
      return this.getCachedFloorPlan();
    }
  },

  async saveFloorPlan(plan: FloorPlanData): Promise<void> {
    const payload = sanitizeFloorPlanPayload(plan);
    const normalized = payload as unknown as FloorPlanData;
    writeCache(CACHE_KEYS.FLOOR_PLAN, normalized);
    const path = `${COLLECTIONS.FLOOR_PLANS}/${FLOOR_PLAN_DOC_ID}`;
    try {
      await setDoc(doc(db, COLLECTIONS.FLOOR_PLANS, FLOOR_PLAN_DOC_ID), payload);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Floor plan saved locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
      throw error;
    }
  },

  async deleteFloorPlan(): Promise<void> {
    try {
      localStorage.removeItem(CACHE_KEYS.FLOOR_PLAN);
    } catch {
      // ignore
    }
    const path = `${COLLECTIONS.FLOOR_PLANS}/${FLOOR_PLAN_DOC_ID}`;
    try {
      await deleteDoc(doc(db, COLLECTIONS.FLOOR_PLANS, FLOOR_PLAN_DOC_ID));
    } catch (error) {
      if (isOfflineOrNetworkError(error)) return;
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
    }
  },

  subscribeRecentRegistrations(
    limitCount: number,
    onData: (
      latest: AttendeeRegistration[],
      addedIds: string[],
      removedIds: string[],
      isInitial: boolean
    ) => void
  ): Unsubscribe {
    let hasInitial = false;
    const q = query(
      collection(db, COLLECTIONS.REGISTRATIONS),
      orderBy('registeredAt', 'desc'),
      limit(limitCount)
    );
    return onSnapshot(
      q,
      (snap) => {
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        const changes = snap.docChanges();
        if (hasInitial && changes.length === 0) {
          return;
        }
        const isInitial = !hasInitial;
        hasInitial = true;
        const addedIds = changes
          .filter((c) => c.type === 'added')
          .map((c) => c.doc.id);
        const removedIds = changes
          .filter((c) => c.type === 'removed')
          .map((c) => c.doc.id);
        const list = snap.docs.map((d) => d.data() as AttendeeRegistration);
        onData(list, addedIds, removedIds, isInitial);
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Recent registrations listener offline.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, COLLECTIONS.REGISTRATIONS);
        }
        console.warn('Recent registrations listener warning:', error);
      }
    );
  },

  subscribeLocalSync(onSync: (area: SyncArea) => void): () => void {
    const handleMessage = (e: MessageEvent) => {
      if (e.data?.area) {
        onSync(e.data.area as SyncArea);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (!e.key) return;
      if (e.key === CACHE_KEYS.CONFIG) onSync('config');
      else if (e.key === CACHE_KEYS.ROSTER) onSync('roster');
      else if (e.key === CACHE_KEYS.PRIZES) onSync('prizes');
      else if (e.key === CACHE_KEYS.REGISTRATIONS) onSync('registrations');
      else if (e.key === CACHE_KEYS.LUCKY_WINNERS) onSync('winners');
    };
    syncChannel?.addEventListener('message', handleMessage);
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorage);
    }
    return () => {
      syncChannel?.removeEventListener('message', handleMessage);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorage);
      }
    };
  },

  async ensureInitialSeed(): Promise<void> {
    if (seedPromise) return seedPromise;

    seedPromise = (async () => {
      const configRef = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);
      try {
        const snap = await getDoc(configRef);

        if (!snap.exists()) {
          const ops: Array<(batch: WriteBatch) => void> = [];
          ops.push((batch) => batch.set(configRef, sanitizeConfigPayload(DEFAULT_PARTY_CONFIG, true)));

          INITIAL_PRIZES.forEach((prize, idx) => {
            const docId = toSafeDocId('', prize.id);
            ops.push((batch) =>
              batch.set(doc(db, COLLECTIONS.PRIZES, docId), sanitizePrizePayload(prize, idx))
            );
          });

          INITIAL_ROSTER.forEach((emp) => {
            const docId = toSafeDocId('', emp.id);
            ops.push((batch) =>
              batch.set(doc(db, COLLECTIONS.ROSTER, docId), sanitizeRosterPayload(emp))
            );
          });

          await commitChunked(ops, 150);
          return;
        }

        // Config already exists — NEVER overwrite or re-seed roster/prizes once initialized!
      } catch (error) {
        // Never crash the page when offline or network is temporarily unavailable
        if (isOfflineOrNetworkError(error)) {
          console.warn('Firestore unavailable during initial seed; running with Sheets fallback data.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.WRITE, `${COLLECTIONS.CONFIG}/${CONFIG_DOC_ID}`);
        }
        console.warn('Initial seed warning:', error);
      }
    })();

    try {
      await seedPromise;
    } finally {
      seedPromise = null;
    }
  },

  async fetchConfig(): Promise<PartyConfig> {
    const ref = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);
    try {
      const snap = await getDocFromServer(ref);
      if (snap.exists()) {
        const raw = snap.data() as PartyConfig;
        const merged: PartyConfig = {
          ...DEFAULT_PARTY_CONFIG,
          ...raw,
          blockedGroups: Array.isArray(raw.blockedGroups) ? raw.blockedGroups : [],
        };
        writeCache(CACHE_KEYS.CONFIG, merged);
        return merged;
      }
      return DEFAULT_PARTY_CONFIG;
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        return this.getCachedConfig();
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.GET, `${COLLECTIONS.CONFIG}/${CONFIG_DOC_ID}`);
      }
      return this.getCachedConfig();
    }
  },

  subscribeConfig(onData: (config: PartyConfig) => void): Unsubscribe {
    const ref = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);
    let lastSignature = '';
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const raw = snap.data() as PartyConfig;
          const merged: PartyConfig = {
            ...DEFAULT_PARTY_CONFIG,
            ...raw,
            blockedGroups: Array.isArray(raw.blockedGroups) ? raw.blockedGroups : [],
          };
          const sig = JSON.stringify(merged);
          if (sig === lastSignature) return;
          lastSignature = sig;
          writeCache(CACHE_KEYS.CONFIG, merged);
          onData(merged);
        } else if (!snap.metadata.fromCache) {
          const sig = JSON.stringify(DEFAULT_PARTY_CONFIG);
          if (sig === lastSignature) return;
          lastSignature = sig;
          onData(DEFAULT_PARTY_CONFIG);
        }
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Config listener offline; keeping local config.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.GET, `${COLLECTIONS.CONFIG}/${CONFIG_DOC_ID}`);
        }
        console.warn('Config listener warning:', error);
      }
    );
  },

  subscribeRoster(onData: (roster: EmployeeRoster[]) => void): Unsubscribe {
    let hasInitial = false;
    return onSnapshot(
      collection(db, COLLECTIONS.ROSTER),
      (snap) => {
        // Ignore intermediate partial snapshots while a bulk Excel import or roster clear is committing
        if (rosterMutationDepth > 0) {
          return;
        }
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        if (hasInitial && snap.docChanges().length === 0) {
          return;
        }
        hasInitial = true;
        const list = snap.docs
          .map((d) => d.data() as EmployeeRoster)
          .sort((a, b) => a.id.localeCompare(b.id));
        if (list.length > 0) {
          writeCache(CACHE_KEYS.ROSTER, list);
          onData(list);
        } else if (!snap.metadata.fromCache) {
          writeCache(CACHE_KEYS.ROSTER, []);
          onData([]);
        }
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Roster listener offline; keeping Sheets reference roster.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, COLLECTIONS.ROSTER);
        }
        console.warn('Roster listener warning:', error);
      }
    );
  },

  subscribePrizes(onData: (prizes: Prize[]) => void): Unsubscribe {
    let hasInitial = false;
    return onSnapshot(
      collection(db, COLLECTIONS.PRIZES),
      (snap) => {
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        if (hasInitial && snap.docChanges().length === 0) {
          return;
        }
        hasInitial = true;
        const list = snap.docs
          .map((d) => d.data() as Prize & { sortOrder?: number })
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id));
        if (list.length > 0) {
          writeCache(CACHE_KEYS.PRIZES, list);
          onData(list);
        } else if (!snap.metadata.fromCache) {
          writeCache(CACHE_KEYS.PRIZES, []);
          onData([]);
        }
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Prizes listener offline; keeping cached prizes.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, COLLECTIONS.PRIZES);
        }
        console.warn('Prizes listener warning:', error);
      }
    );
  },

  subscribeRegistrations(onData: (registrations: AttendeeRegistration[]) => void): Unsubscribe {
    let hasInitial = false;
    return onSnapshot(
      collection(db, COLLECTIONS.REGISTRATIONS),
      (snap) => {
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        if (hasInitial && snap.docChanges().length === 0) {
          return;
        }
        hasInitial = true;
        const list = snap.docs
          .map((d) => d.data() as AttendeeRegistration)
          .sort((a, b) => b.registeredAt.localeCompare(a.registeredAt));
        writeCache(CACHE_KEYS.REGISTRATIONS, list);
        onData(list);
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Registrations listener offline; keeping local registrations cache.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, COLLECTIONS.REGISTRATIONS);
        }
        console.warn('Registrations listener warning:', error);
      }
    );
  },

  subscribeLuckyWinners(onData: (winners: LuckyDrawRecord[]) => void): Unsubscribe {
    let hasInitial = false;
    return onSnapshot(
      collection(db, COLLECTIONS.LUCKY_WINNERS),
      (snap) => {
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        if (hasInitial && snap.docChanges().length === 0) {
          return;
        }
        hasInitial = true;
        const list = snap.docs
          .map((d) => d.data() as LuckyDrawRecord)
          .sort((a, b) => b.round - a.round || b.wonAt.localeCompare(a.wonAt));
        writeCache(CACHE_KEYS.LUCKY_WINNERS, list);
        onData(list);
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          console.warn('Winners listener offline; keeping local winners cache.');
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, COLLECTIONS.LUCKY_WINNERS);
        }
        console.warn('Winners listener warning:', error);
      }
    );
  },

  /**
   * Ultra-low-quota personal winner listener (1 single document per employee phone).
   * - Initial attach: 1 read per phone.
   * - When ANY other employee wins: 0 reads on this phone.
   * - When THIS employee wins: 1 read, instant push notification!
   */
  subscribeMyWin(
    employeeId: string,
    onWin: (record: LuckyDrawRecord | null) => void
  ): Unsubscribe {
    const trimmed = employeeId.trim().toUpperCase();
    if (!trimmed) return () => {};
    const winnerDocId = toWinnerDocId(trimmed);
    const ref = doc(db, COLLECTIONS.LUCKY_WINNERS, winnerDocId);
    let lastSignature = '';

    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as LuckyDrawRecord;
          const sig = `${data.id}|${data.prizeId}|${data.wonAt}`;
          if (sig === lastSignature) return;
          lastSignature = sig;
          onWin(data);
        } else if (!snap.metadata.fromCache) {
          if (lastSignature === 'NONE') return;
          lastSignature = 'NONE';
          onWin(null);
        }
      },
      (error) => {
        if (isOfflineOrNetworkError(error)) {
          return;
        }
        if (isPermissionError(error)) {
          handleFirestoreError(
            error,
            OperationType.GET,
            `${COLLECTIONS.LUCKY_WINNERS}/${winnerDocId}`
          );
        }
        console.warn('Personal winner listener warning:', error);
      }
    );
  },

  async setConfig(config: PartyConfig): Promise<void> {
    writeCache(CACHE_KEYS.CONFIG, config);
    emitLocalSync('config');
    const path = `${COLLECTIONS.CONFIG}/${CONFIG_DOC_ID}`;
    const ref = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);
    const payload = sanitizeConfigPayload(config, true);

    try {
      await setDoc(ref, payload);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        // Retry once cleanly in case of transient mobile/edge connection blip
        try {
          await setDoc(ref, payload);
          return;
        } catch {
          console.warn('Saved config locally (Firestore offline).');
          return;
        }
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
      console.warn('setConfig warning:', error);
    }
  },

  async setRoster(
    roster: EmployeeRoster[],
    onProgress?: (completedBatches: number, totalBatches: number) => void
  ): Promise<EmployeeRoster[]> {
    // Deduplicate cleanly by safe Firestore document ID so local state and Firestore match 1:1
    const newMap = new Map<string, EmployeeRoster>();
    roster.forEach((emp) => {
      const sanitized = sanitizeRosterPayload(emp) as unknown as EmployeeRoster;
      const docId = toSafeDocId('', sanitized.id);
      newMap.set(docId, sanitized);
    });
    const dedupedList = Array.from(newMap.values()).sort((a, b) => a.id.localeCompare(b.id));

    rosterMutationDepth++;
    try {
      let existingSnap;
      try {
        existingSnap = await getDocsFromServer(collection(db, COLLECTIONS.ROSTER));
      } catch (readErr) {
        if (isOfflineOrNetworkError(readErr)) {
          existingSnap = await getDocs(collection(db, COLLECTIONS.ROSTER));
        } else {
          throw readErr;
        }
      }

      const ops: Array<(batch: WriteBatch) => void> = [];
      existingSnap.docs.forEach((d) => {
        if (!newMap.has(d.id)) {
          ops.push((batch) => batch.delete(d.ref));
        }
      });
      newMap.forEach((emp, docId) => {
        const ref = doc(db, COLLECTIONS.ROSTER, docId);
        ops.push((batch) => batch.set(ref, sanitizeRosterPayload(emp)));
      });

      await commitChunked(ops, 150, onProgress);

      writeCache(CACHE_KEYS.ROSTER, dedupedList);
      emitLocalSync('roster');
      return dedupedList;
    } catch (error) {
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.ROSTER);
      }
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.toLowerCase().includes('quota') || msg.toLowerCase().includes('resource-exhausted')) {
        throw new Error(
          'โควต้าการบันทึกข้อมูลฐานข้อมูลวันนี้เต็ม (Quota Exceeded) จึงไม่สามารถแทนที่รายชื่อเดิมได้ กรุณาตรวจสอบโควต้า Firebase หรือรอรีเซ็ตวันถัดไป'
        );
      }
      if (isOfflineOrNetworkError(error)) {
        throw new Error(
          'ไม่สามารถเชื่อมต่อฐานข้อมูล Firebase ได้ในขณะนี้ (Offline) กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองอัปโหลดใหม่อีกครั้ง'
        );
      }
      throw error;
    } finally {
      rosterMutationDepth = Math.max(0, rosterMutationDepth - 1);
    }
  },

  async addRegistration(registration: AttendeeRegistration): Promise<AttendeeRegistration> {
    const docId = toSafeDocId('REG_', registration.employeeId.toUpperCase());
    const payload = sanitizeRegistrationPayload(registration, docId);
    const saved = payload as unknown as AttendeeRegistration;
    const path = `${COLLECTIONS.REGISTRATIONS}/${docId}`;

    this.setMyRegistrationId(docId);
    this.setMyRegistrationCached(saved);
    const cached = this.getCachedRegistrations().filter((r) => r.id !== docId);
    writeCache(CACHE_KEYS.REGISTRATIONS, [saved, ...cached]);
    emitLocalSync('registrations');

    try {
      await setDoc(doc(db, COLLECTIONS.REGISTRATIONS, docId), payload);
      return saved;
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Registration cached locally (Firestore offline).');
        return saved;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
      console.warn('addRegistration warning:', error);
      return saved;
    }
  },

  async setPrizes(prizes: Prize[]): Promise<void> {
    const orderedPrizes = prizes.map((p, idx) => ({ ...p, sortOrder: idx }));
    writeCache(CACHE_KEYS.PRIZES, orderedPrizes);
    emitLocalSync('prizes');
    try {
      const existingSnap = await getDocs(collection(db, COLLECTIONS.PRIZES));
      const newMap = new Map<string, { prize: Prize; index: number }>();
      orderedPrizes.forEach((p, idx) => {
        const docId = toSafeDocId('', p.id);
        newMap.set(docId, { prize: { ...p, id: docId, sortOrder: idx }, index: idx });
      });

      const ops: Array<(batch: WriteBatch) => void> = [];
      existingSnap.docs.forEach((d) => {
        if (!newMap.has(d.id)) {
          ops.push((batch) => batch.delete(d.ref));
        }
      });
      newMap.forEach(({ prize, index }, docId) => {
        const ref = doc(db, COLLECTIONS.PRIZES, docId);
        ops.push((batch) => batch.set(ref, sanitizePrizePayload(prize, index)));
      });

      await commitChunked(ops, 350);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Saved prizes locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.PRIZES);
      }
      console.warn('setPrizes warning:', error);
    }
  },

  async addLuckyWinner(record: LuckyDrawRecord, currentConfig: PartyConfig): Promise<void> {
    const winnerId = toWinnerDocId(record.employeeId);
    const prizeId = toSafeDocId('', record.prizeId);
    const winnerRef = doc(db, COLLECTIONS.LUCKY_WINNERS, winnerId);
    const prizeRef = doc(db, COLLECTIONS.PRIZES, prizeId);
    const configRef = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);

    const prevWinners = this.getCachedLuckyWinners();
    const prevPrizes = this.getCachedPrizes();

    // Defensive check against duplicate winner or out-of-stock prize
    const alreadyWon = prevWinners.some(
      (w) => w.employeeId.toUpperCase() === record.employeeId.toUpperCase()
    );
    if (alreadyWon) {
      throw new Error('DUPLICATE_WINNER');
    }

    const cachedTargetPrize = prevPrizes.find((p) => toSafeDocId('', p.id) === prizeId);
    if (cachedTargetPrize && cachedTargetPrize.remaining <= 0) {
      throw new Error('PRIZE_OUT_OF_STOCK');
    }

    const clearedCountdownConfig: PartyConfig = {
      ...currentConfig,
      isVipTriggerActive: false,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
    };

    // Update local cache optimistically
    const normalizedWinner: LuckyDrawRecord = { ...record, id: winnerId, prizeId };
    const cachedWinners = prevWinners.filter((w) => w.id !== winnerId);
    const cachedPrizes = prevPrizes.map((p) =>
      toSafeDocId('', p.id) === prizeId ? { ...p, remaining: Math.max(0, p.remaining - 1) } : p
    );
    writeCache(CACHE_KEYS.LUCKY_WINNERS, [normalizedWinner, ...cachedWinners]);
    writeCache(CACHE_KEYS.PRIZES, cachedPrizes);
    writeCache(CACHE_KEYS.CONFIG, clearedCountdownConfig);
    emitLocalSync('all');

    try {
      await runTransaction(db, async (tx) => {
        const prizeSnap = await tx.get(prizeRef);
        const fallbackPrize =
          cachedTargetPrize || INITIAL_PRIZES.find((p) => toSafeDocId('', p.id) === prizeId);

        let prizeData: Prize & { sortOrder?: number };
        if (prizeSnap.exists()) {
          prizeData = prizeSnap.data() as Prize & { sortOrder?: number };
        } else if (fallbackPrize) {
          prizeData = { ...fallbackPrize, id: prizeId };
        } else {
          throw new Error('PRIZE_OUT_OF_STOCK');
        }

        const currentRem = Math.floor(Number(prizeData.remaining) || 0);
        if (currentRem <= 0) {
          throw new Error('PRIZE_OUT_OF_STOCK');
        }
        const nextRemaining = Math.max(0, currentRem - 1);

        tx.set(winnerRef, sanitizeWinnerPayload(normalizedWinner));
        tx.set(
          prizeRef,
          sanitizePrizePayload(
            {
              ...prizeData,
              id: prizeId,
              remaining: nextRemaining,
            },
            prizeData.sortOrder ?? 0
          )
        );
        tx.set(configRef, sanitizeConfigPayload(clearedCountdownConfig, true));
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'PRIZE_OUT_OF_STOCK') {
        writeCache(CACHE_KEYS.LUCKY_WINNERS, prevWinners);
        writeCache(CACHE_KEYS.PRIZES, prevPrizes);
        writeCache(CACHE_KEYS.CONFIG, currentConfig);
        emitLocalSync('all');
        throw error;
      }
      if (isOfflineOrNetworkError(error)) {
        // Offline-safe fallback: queue writeBatch without tx.get so Firestore syncs once online
        try {
          const batch = writeBatch(db);
          batch.set(winnerRef, sanitizeWinnerPayload(normalizedWinner));
          if (cachedTargetPrize) {
            batch.set(
              prizeRef,
              sanitizePrizePayload(
                {
                  ...cachedTargetPrize,
                  id: prizeId,
                  remaining: Math.max(0, cachedTargetPrize.remaining - 1),
                },
                cachedTargetPrize.sortOrder ?? prevPrizes.findIndex((p) => toSafeDocId('', p.id) === prizeId)
              )
            );
          }
          batch.set(configRef, sanitizeConfigPayload(clearedCountdownConfig, true));
          batch.commit().catch(() => {});
        } catch {
          // ignore offline queue failures
        }
        console.warn('Lucky winner updated locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, `${COLLECTIONS.LUCKY_WINNERS}/${winnerId}`);
      }
      console.warn('addLuckyWinner warning:', error);
    }
  },

  async deleteLuckyWinner(record: LuckyDrawRecord): Promise<void> {
    const winnerId = toSafeDocId('', record.id);
    const prizeId = toSafeDocId('', record.prizeId);
    const winnerRef = doc(db, COLLECTIONS.LUCKY_WINNERS, winnerId);
    const prizeRef = doc(db, COLLECTIONS.PRIZES, prizeId);

    const cachedWinners = this.getCachedLuckyWinners().filter((w) => w.id !== winnerId);
    const cachedPrizes = this.getCachedPrizes().map((p) =>
      toSafeDocId('', p.id) === prizeId
        ? { ...p, remaining: Math.min(p.quantity, p.remaining + 1) }
        : p
    );
    writeCache(CACHE_KEYS.LUCKY_WINNERS, cachedWinners);
    writeCache(CACHE_KEYS.PRIZES, cachedPrizes);
    emitLocalSync('all');

    try {
      await runTransaction(db, async (tx) => {
        const prizeSnap = await tx.get(prizeRef);
        tx.delete(winnerRef);

        if (prizeSnap.exists()) {
          const prizeData = prizeSnap.data() as Prize & { sortOrder?: number };
          const qty = Math.max(1, Math.floor(Number(prizeData.quantity) || 1));
          const restored = Math.min(qty, Math.floor(Number(prizeData.remaining) || 0) + 1);
          tx.set(
            prizeRef,
            sanitizePrizePayload(
              {
                ...prizeData,
                id: prizeId,
                remaining: restored,
              },
              prizeData.sortOrder ?? 0
            )
          );
        }
      });
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        try {
          const batch = writeBatch(db);
          batch.delete(winnerRef);
          const restoredPrizeIdx = cachedPrizes.findIndex((p) => toSafeDocId('', p.id) === prizeId);
          const restoredPrize = restoredPrizeIdx >= 0 ? cachedPrizes[restoredPrizeIdx] : undefined;
          if (restoredPrize) {
            batch.set(
              prizeRef,
              sanitizePrizePayload(
                { ...restoredPrize, id: prizeId },
                restoredPrize.sortOrder ?? restoredPrizeIdx
              )
            );
          }
          batch.commit().catch(() => {});
        } catch {
          // ignore
        }
        console.warn('Winner removal cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, `${COLLECTIONS.LUCKY_WINNERS}/${winnerId}`);
      }
      console.warn('deleteLuckyWinner warning:', error);
    }
  },

  async forfeitWinnerAndBlock(
    record: LuckyDrawRecord,
    roster: EmployeeRoster[],
    registrations: AttendeeRegistration[],
    currentConfig: PartyConfig
  ): Promise<void> {
    const winnerId = toSafeDocId('', record.id);
    const prizeId = toSafeDocId('', record.prizeId);
    const targetEmpIdUpper = record.employeeId.trim().toUpperCase();

    const winnerRef = doc(db, COLLECTIONS.LUCKY_WINNERS, winnerId);
    const prizeRef = doc(db, COLLECTIONS.PRIZES, prizeId);
    const configRef = doc(db, COLLECTIONS.CONFIG, CONFIG_DOC_ID);

    // 1. Update local caches immediately (remove winner, restore prize stock, block employee in roster + registrations, clear countdown)
    const nextWinners = this.getCachedLuckyWinners().filter((w) => w.id !== winnerId);
    const nextPrizes = this.getCachedPrizes().map((p) =>
      toSafeDocId('', p.id) === prizeId
        ? { ...p, remaining: Math.min(p.quantity, p.remaining + 1) }
        : p
    );

    const matchingRegs = registrations.filter(
      (r) => r.employeeId.trim().toUpperCase() === targetEmpIdUpper
    );
    const nextRegs = (this.getCachedRegistrations().length > 0
      ? this.getCachedRegistrations()
      : registrations
    ).map((r) =>
      r.employeeId.trim().toUpperCase() === targetEmpIdUpper
        ? { ...r, isBlockedFromDraw: true }
        : r
    );

    const nextRoster = (this.getCachedRoster().length > 0 ? this.getCachedRoster() : roster).map(
      (emp) =>
        emp.id.trim().toUpperCase() === targetEmpIdUpper
          ? { ...emp, isBlockedFromDraw: true }
          : emp
    );

    const nextConfig: PartyConfig = {
      ...currentConfig,
      isRegistrationOpen: false,
      isVipTriggerActive: true,
      vipActivePrizeId: prizeId,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
    };

    writeCache(CACHE_KEYS.LUCKY_WINNERS, nextWinners);
    writeCache(CACHE_KEYS.PRIZES, nextPrizes);
    writeCache(CACHE_KEYS.REGISTRATIONS, nextRegs);
    writeCache(CACHE_KEYS.ROSTER, nextRoster);
    writeCache(CACHE_KEYS.CONFIG, nextConfig);
    emitLocalSync('all');

    try {
      const batch = writeBatch(db);
      batch.delete(winnerRef);

      const restoredPrizeIdx = nextPrizes.findIndex((p) => toSafeDocId('', p.id) === prizeId);
      const restoredPrize = restoredPrizeIdx >= 0 ? nextPrizes[restoredPrizeIdx] : undefined;
      if (restoredPrize) {
        batch.set(
          prizeRef,
          sanitizePrizePayload(
            { ...restoredPrize, id: prizeId },
            restoredPrize.sortOrder ?? restoredPrizeIdx
          )
        );
      }

      // Block all matching registration docs
      const regDocIds = new Set<string>([toSafeDocId('REG_', targetEmpIdUpper)]);
      matchingRegs.forEach((r) => {
        if (r.id) regDocIds.add(toSafeDocId('', r.id));
      });
      regDocIds.forEach((rDocId) => {
        const regData = matchingRegs[0];
        if (regData) {
          batch.set(
            doc(db, COLLECTIONS.REGISTRATIONS, rDocId),
            sanitizeRegistrationPayload({ ...regData, isBlockedFromDraw: true }, rDocId)
          );
        }
      });

      // Block matching roster doc
      const matchedRoster = nextRoster.find(
        (emp) => emp.id.trim().toUpperCase() === targetEmpIdUpper
      );
      if (matchedRoster) {
        const rosterDocId = toSafeDocId('', matchedRoster.id);
        batch.set(
          doc(db, COLLECTIONS.ROSTER, rosterDocId),
          sanitizeRosterPayload({ ...matchedRoster, isBlockedFromDraw: true })
        );
      }

      batch.set(configRef, sanitizeConfigPayload(nextConfig, true));
      await batch.commit();
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Forfeit & block cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, `${COLLECTIONS.LUCKY_WINNERS}/${winnerId}`);
      }
      console.warn('forfeitWinnerAndBlock warning:', error);
    }
  },

  async setAttendeeBlockStatus(
    attendee: AttendeeRegistration,
    isBlocked: boolean,
    roster: EmployeeRoster[],
    registrations: AttendeeRegistration[]
  ): Promise<void> {
    const targetEmpIdUpper = attendee.employeeId.trim().toUpperCase();

    const currentRegs =
      this.getCachedRegistrations().length > 0 ? this.getCachedRegistrations() : registrations;
    const matchingRegs = currentRegs.filter(
      (r) => r.employeeId.trim().toUpperCase() === targetEmpIdUpper
    );
    const nextRegs = currentRegs.map((r) =>
      r.employeeId.trim().toUpperCase() === targetEmpIdUpper
        ? { ...r, isBlockedFromDraw: isBlocked }
        : r
    );

    const currentRoster = this.getCachedRoster().length > 0 ? this.getCachedRoster() : roster;
    const nextRoster = currentRoster.map((emp) =>
      emp.id.trim().toUpperCase() === targetEmpIdUpper
        ? { ...emp, isBlockedFromDraw: isBlocked }
        : emp
    );

    writeCache(CACHE_KEYS.REGISTRATIONS, nextRegs);
    writeCache(CACHE_KEYS.ROSTER, nextRoster);
    emitLocalSync('all');

    const primaryDocId = attendee.id
      ? toSafeDocId('', attendee.id)
      : toSafeDocId('REG_', targetEmpIdUpper);

    try {
      const batch = writeBatch(db);

      const regDocIds = new Set<string>([toSafeDocId('REG_', targetEmpIdUpper), primaryDocId]);
      matchingRegs.forEach((r) => {
        if (r.id) regDocIds.add(toSafeDocId('', r.id));
      });

      const baseReg = matchingRegs[0] || attendee;
      regDocIds.forEach((rDocId) => {
        batch.set(
          doc(db, COLLECTIONS.REGISTRATIONS, rDocId),
          sanitizeRegistrationPayload({ ...baseReg, isBlockedFromDraw: isBlocked }, rDocId)
        );
      });

      const matchedRoster = nextRoster.find(
        (emp) => emp.id.trim().toUpperCase() === targetEmpIdUpper
      );
      if (matchedRoster) {
        const rosterDocId = toSafeDocId('', matchedRoster.id);
        batch.set(
          doc(db, COLLECTIONS.ROSTER, rosterDocId),
          sanitizeRosterPayload({ ...matchedRoster, isBlockedFromDraw: isBlocked })
        );
      }

      await batch.commit();
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Attendee block toggle cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(
          error,
          OperationType.WRITE,
          `${COLLECTIONS.REGISTRATIONS}/${primaryDocId}`
        );
      }
      console.warn('setAttendeeBlockStatus warning:', error);
    }
  },

  async resetAllLuckyDraws(prizes: Prize[]): Promise<void> {
    writeCache(CACHE_KEYS.LUCKY_WINNERS, []);
    writeCache(
      CACHE_KEYS.PRIZES,
      prizes.map((p) => ({ ...p, remaining: p.quantity }))
    );
    emitLocalSync('all');

    try {
      await commitBatchedDeletes(COLLECTIONS.LUCKY_WINNERS);
      const ops = prizes.map((p, idx) => {
        const docId = toSafeDocId('', p.id);
        return (batch: WriteBatch) =>
          batch.set(
            doc(db, COLLECTIONS.PRIZES, docId),
            sanitizePrizePayload({ ...p, id: docId, remaining: p.quantity }, idx)
          );
      });
      await commitChunked(ops, 350);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Reset lucky draws cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.LUCKY_WINNERS);
      }
      console.warn('resetAllLuckyDraws warning:', error);
    }
  },

  async clearRegistrations(currentConfig?: PartyConfig): Promise<void> {
    writeCache(CACHE_KEYS.REGISTRATIONS, []);
    this.clearMyRegistrationId();
    emitLocalSync('registrations');

    try {
      await commitBatchedDeletes(COLLECTIONS.REGISTRATIONS);
      // Bump config.updatedAt so open attendee phones immediately re-verify & purge stale local passes
      const configToTouch = currentConfig || this.getCachedConfig();
      await this.setConfig(configToTouch);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Clear registrations cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, COLLECTIONS.REGISTRATIONS);
      }
      console.warn('clearRegistrations warning:', error);
    }
  },

  async importRegistrations(
    items: AttendeeRegistration[],
    mode: 'merge' | 'replace' = 'merge'
  ): Promise<AttendeeRegistration[]> {
    const incomingByDocId = new Map<string, AttendeeRegistration>();
    items.forEach((item) => {
      const cleanEmpId = item.employeeId.trim();
      if (!cleanEmpId) return;
      const docId = toSafeDocId('REG_', cleanEmpId.toUpperCase());
      const sanitized = sanitizeRegistrationPayload(item, docId);
      incomingByDocId.set(docId, {
        id: String(sanitized.id),
        employeeId: String(sanitized.employeeId),
        fullName: String(sanitized.fullName),
        nickname: String(sanitized.nickname || ''),
        department: String(sanitized.department),
        tableNumber: String(sanitized.tableNumber),
        phone: String(sanitized.phone),
        selfieUrl: String(sanitized.selfieUrl),
        registeredAt: String(sanitized.registeredAt),
        dietaryOrNote: String(sanitized.dietaryOrNote || ''),
        groupRole: String(sanitized.groupRole || 'พนักงานทั่วไป'),
        isBlockedFromDraw: Boolean(sanitized.isBlockedFromDraw),
      });
    });

    const cachedExisting = this.getCachedRegistrations();
    const mergedMap = new Map<string, AttendeeRegistration>();

    if (mode === 'merge') {
      cachedExisting.forEach((existing) => {
        const docId = toSafeDocId('REG_', existing.employeeId.trim().toUpperCase());
        mergedMap.set(docId, existing);
      });
    }

    incomingByDocId.forEach((val, key) => {
      mergedMap.set(key, val);
    });

    const finalList = Array.from(mergedMap.values()).sort((a, b) =>
      b.registeredAt.localeCompare(a.registeredAt)
    );

    writeCache(CACHE_KEYS.REGISTRATIONS, finalList);
    if (mode === 'replace') {
      this.clearMyRegistrationId();
    }
    emitLocalSync('registrations');

    try {
      const ops: Array<(batch: WriteBatch) => void> = [];

      if (mode === 'replace') {
        const existingSnap = await getDocs(collection(db, COLLECTIONS.REGISTRATIONS));
        existingSnap.docs.forEach((d) => {
          if (!incomingByDocId.has(d.id)) {
            ops.push((batch) => batch.delete(d.ref));
          }
        });
      }

      incomingByDocId.forEach((reg, docId) => {
        const payload = sanitizeRegistrationPayload(reg, docId);
        ops.push((batch) =>
          batch.set(doc(db, COLLECTIONS.REGISTRATIONS, docId), payload)
        );
      });

      await commitChunked(ops, 350);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Imported registrations cached locally (Firestore offline).');
        return finalList;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.REGISTRATIONS);
      }
      console.warn('importRegistrations warning:', error);
    }

    return finalList;
  },

  async startNewParty(
    currentConfig: PartyConfig,
    prizes: Prize[],
    newConfig?: Partial<PartyConfig>,
    options: { clearRoster?: boolean; clearPrizes?: boolean } = {}
  ): Promise<void> {
    writeCache(CACHE_KEYS.REGISTRATIONS, []);
    writeCache(CACHE_KEYS.LUCKY_WINNERS, []);
    this.clearMyRegistrationId();

    const updatedConfig: PartyConfig = {
      ...currentConfig,
      ...newConfig,
      isRegistrationOpen: true,
      isVipTriggerActive: false,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
    };
    writeCache(CACHE_KEYS.CONFIG, updatedConfig);
    if (options.clearRoster) writeCache(CACHE_KEYS.ROSTER, []);
    if (options.clearPrizes) writeCache(CACHE_KEYS.PRIZES, []);
    else writeCache(CACHE_KEYS.PRIZES, prizes.map((p) => ({ ...p, remaining: p.quantity })));
    emitLocalSync('all');

    try {
      await commitBatchedDeletes(COLLECTIONS.REGISTRATIONS);
      await commitBatchedDeletes(COLLECTIONS.LUCKY_WINNERS);

      if (options.clearRoster) {
        rosterMutationDepth++;
        try {
          writeCache(CACHE_KEYS.ROSTER, []);
          await commitBatchedDeletes(COLLECTIONS.ROSTER);
        } finally {
          rosterMutationDepth = Math.max(0, rosterMutationDepth - 1);
        }
      }

      if (options.clearPrizes) {
        writeCache(CACHE_KEYS.PRIZES, []);
        await commitBatchedDeletes(COLLECTIONS.PRIZES);
      } else {
        const ops = prizes.map((p, idx) => {
          const docId = toSafeDocId('', p.id);
          return (batch: WriteBatch) =>
            batch.set(
              doc(db, COLLECTIONS.PRIZES, docId),
              sanitizePrizePayload({ ...p, id: docId, remaining: p.quantity }, idx)
            );
        });
        await commitChunked(ops, 350);
      }

      await this.setConfig(updatedConfig);
    } catch (error) {
      if (isOfflineOrNetworkError(error)) {
        console.warn('Start new party cached locally (Firestore offline).');
        return;
      }
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.CONFIG);
      }
      console.warn('startNewParty warning:', error);
    }
  },

  async startSimulationMode(
    currentConfig: PartyConfig,
    currentRoster: EmployeeRoster[],
    currentPrizes: Prize[],
    currentRegistrations: AttendeeRegistration[],
    currentWinners: LuckyDrawRecord[]
  ): Promise<PartyConfig> {
    const startedAt = new Date().toISOString();

    const fetchServerOrFallback = async <T,>(
      colName: string,
      fallback: T[],
      getId: (item: T) => string
    ): Promise<Array<{ id: string; data: T }>> => {
      try {
        const snap = await getDocsFromServer(collection(db, colName));
        return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
      } catch (err) {
        if (isOfflineOrNetworkError(err)) {
          return fallback.map((item) => ({ id: getId(item), data: item }));
        }
        return fallback.map((item) => ({ id: getId(item), data: item }));
      }
    };

    const [liveRegs, liveWinners, livePrizes, liveRoster] = await Promise.all([
      fetchServerOrFallback<AttendeeRegistration>(
        COLLECTIONS.REGISTRATIONS,
        currentRegistrations,
        (r) => toSafeDocId('REG_', r.employeeId.toUpperCase())
      ),
      fetchServerOrFallback<LuckyDrawRecord>(
        COLLECTIONS.LUCKY_WINNERS,
        currentWinners,
        (w) => toWinnerDocId(w.employeeId)
      ),
      fetchServerOrFallback<Prize & { sortOrder?: number }>(
        COLLECTIONS.PRIZES,
        currentPrizes,
        (p) => toSafeDocId('', p.id)
      ),
      fetchServerOrFallback<EmployeeRoster>(
        COLLECTIONS.ROSTER,
        currentRoster,
        (emp) => toSafeDocId('', emp.id)
      ),
    ]);

    const sortedPrizes = livePrizes
      .map((entry) => ({ ...entry.data, id: entry.id }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id));

    const snapshot: SimulationSnapshot = {
      startedAt,
      savedConfig: {
        isRegistrationOpen: Boolean(currentConfig.isRegistrationOpen),
        isVipTriggerActive: Boolean(currentConfig.isVipTriggerActive),
        vipActivePrizeId: clip(currentConfig.vipActivePrizeId, 128),
        blockedGroups: Array.isArray(currentConfig.blockedGroups)
          ? currentConfig.blockedGroups.map((g) => clip(g, 100)).filter(Boolean).slice(0, 50)
          : [],
        autoBlockPreviousWinners: Boolean(currentConfig.autoBlockPreviousWinners),
      },
      prizeStates: sortedPrizes.slice(0, 1000).map((p) => {
        const qty = Math.min(10000, Math.max(1, Math.floor(Number(p.quantity) || 1)));
        const rem = Math.min(qty, Math.max(0, Math.floor(Number(p.remaining ?? qty))));
        return {
          id: clip(p.id, 128),
          quantity: qty,
          remaining: rem,
        };
      }),
      preSimRegistrationIds: liveRegs.map((d) => clip(d.id, 128)).slice(0, 5000),
      preSimWinnerIds: liveWinners.map((d) => clip(d.id, 128)).slice(0, 5000),
      preSimBlockedRosterIds: liveRoster
        .filter((d) => Boolean(d.data.isBlockedFromDraw))
        .map((d) => clip(d.id, 128))
        .slice(0, 5000),
    };

    // Save local backup (including full prize data with images in case a prize is edited/deleted during rehearsal)
    writeCache(CACHE_KEYS.SIMULATION_SNAPSHOT, snapshot);
    writeCache(CACHE_KEYS.SIMULATION_PRIZES_BACKUP, sortedPrizes);

    const snapshotPath = `${COLLECTIONS.SIMULATION_SNAPSHOTS}/${SIMULATION_SNAPSHOT_DOC_ID}`;
    try {
      await setDoc(doc(db, COLLECTIONS.SIMULATION_SNAPSHOTS, SIMULATION_SNAPSHOT_DOC_ID), snapshot);
    } catch (error) {
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, snapshotPath);
      }
      if (!isOfflineOrNetworkError(error)) {
        console.warn('Save simulation snapshot warning:', error);
      }
    }

    const nextConfig: PartyConfig = {
      ...currentConfig,
      isSimulationMode: true,
      simulationStartedAt: startedAt,
      isRegistrationOpen: true,
      isVipTriggerActive: false,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
    };

    await this.setConfig(nextConfig);
    return nextConfig;
  },

  async stopSimulationMode(
    currentConfig: PartyConfig,
    currentRoster: EmployeeRoster[],
    currentPrizes: Prize[]
  ): Promise<{
    config: PartyConfig;
    prizes: Prize[];
    registrations: AttendeeRegistration[];
    luckyWinners: LuckyDrawRecord[];
    roster: EmployeeRoster[];
  }> {
    const snapshotRef = doc(db, COLLECTIONS.SIMULATION_SNAPSHOTS, SIMULATION_SNAPSHOT_DOC_ID);
    let snapshot: SimulationSnapshot | null = null;

    try {
      const snap = await getDocFromServer(snapshotRef);
      if (snap.exists()) {
        snapshot = snap.data() as SimulationSnapshot;
      }
    } catch {
      try {
        const cachedSnap = await getDoc(snapshotRef);
        if (cachedSnap.exists()) {
          snapshot = cachedSnap.data() as SimulationSnapshot;
        }
      } catch {
        // fallback to localStorage below
      }
    }

    if (!snapshot) {
      snapshot = readCache<SimulationSnapshot>(CACHE_KEYS.SIMULATION_SNAPSHOT);
    }

    const localFullPrizesBackup = readCache<Prize[]>(CACHE_KEYS.SIMULATION_PRIZES_BACKUP);

    const preSimRegSet = new Set(snapshot?.preSimRegistrationIds || []);
    const preSimWinnerSet = new Set(snapshot?.preSimWinnerIds || []);
    const preSimBlockedRosterSet = new Set(snapshot?.preSimBlockedRosterIds || []);
    const prizeStateMap = new Map<string, { quantity: number; remaining: number }>();
    (snapshot?.prizeStates || []).forEach((ps) => {
      prizeStateMap.set(ps.id, { quantity: ps.quantity, remaining: ps.remaining });
    });

    const getCollectionServerOrCache = async (colName: string) => {
      try {
        return await getDocsFromServer(collection(db, colName));
      } catch {
        return await getDocs(collection(db, colName));
      }
    };

    const [regSnap, winSnap, prizeSnap, rosterSnap] = await Promise.all([
      getCollectionServerOrCache(COLLECTIONS.REGISTRATIONS),
      getCollectionServerOrCache(COLLECTIONS.LUCKY_WINNERS),
      getCollectionServerOrCache(COLLECTIONS.PRIZES),
      getCollectionServerOrCache(COLLECTIONS.ROSTER),
    ]);

    const ops: Array<(batch: WriteBatch) => void> = [];

    // 1. Remove test registrations added during simulation; restore block flags on pre-sim registrations
    const restoredRegistrations: AttendeeRegistration[] = [];
    regSnap.docs.forEach((d) => {
      if (!preSimRegSet.has(d.id)) {
        ops.push((batch) => batch.delete(d.ref));
      } else {
        const reg = d.data() as AttendeeRegistration;
        const empDocId = toSafeDocId('', reg.employeeId.trim().toUpperCase());
        const shouldBeBlocked = preSimBlockedRosterSet.has(empDocId);
        if (Boolean(reg.isBlockedFromDraw) !== shouldBeBlocked) {
          const updatedReg = { ...reg, isBlockedFromDraw: shouldBeBlocked };
          ops.push((batch) => batch.set(d.ref, sanitizeRegistrationPayload(updatedReg, d.id)));
          restoredRegistrations.push(updatedReg);
        } else {
          restoredRegistrations.push(reg);
        }
      }
    });
    restoredRegistrations.sort((a, b) => b.registeredAt.localeCompare(a.registeredAt));

    // 2. Remove test lucky winners drawn during simulation
    const restoredWinners: LuckyDrawRecord[] = [];
    winSnap.docs.forEach((d) => {
      if (!preSimWinnerSet.has(d.id)) {
        ops.push((batch) => batch.delete(d.ref));
      } else {
        restoredWinners.push(d.data() as LuckyDrawRecord);
      }
    });
    restoredWinners.sort((a, b) => b.round - a.round || b.wonAt.localeCompare(a.wonAt));

    // 3. Restore prizes (full local backup if available, otherwise exact pre-sim remaining/quantity from Firestore snapshot)
    let restoredPrizes: Prize[] = [];
    if (Array.isArray(localFullPrizesBackup) && localFullPrizesBackup.length > 0) {
      const backupIds = new Set<string>();
      localFullPrizesBackup.forEach((p, idx) => {
        const docId = toSafeDocId('', p.id);
        backupIds.add(docId);
        const restored = { ...p, id: docId };
        restoredPrizes.push(restored);
        ops.push((batch) =>
          batch.set(doc(db, COLLECTIONS.PRIZES, docId), sanitizePrizePayload(restored, idx))
        );
      });
      prizeSnap.docs.forEach((d) => {
        if (!backupIds.has(d.id)) {
          ops.push((batch) => batch.delete(d.ref));
        }
      });
    } else if (prizeStateMap.size > 0) {
      const liveList = prizeSnap.docs
        .map((d) => ({ ref: d.ref, id: d.id, data: d.data() as Prize & { sortOrder?: number } }))
        .sort((a, b) => (a.data.sortOrder ?? 0) - (b.data.sortOrder ?? 0) || a.id.localeCompare(b.id));

      liveList.forEach((entry, idx) => {
        const savedState = prizeStateMap.get(entry.id);
        if (savedState) {
          const restored: Prize = {
            ...entry.data,
            id: entry.id,
            quantity: savedState.quantity,
            remaining: savedState.remaining,
          };
          restoredPrizes.push(restored);
          ops.push((batch) =>
            batch.set(entry.ref, sanitizePrizePayload(restored, entry.data.sortOrder ?? idx))
          );
        } else {
          // Prize created during simulation — remove it
          ops.push((batch) => batch.delete(entry.ref));
        }
      });
    } else {
      // Fallback if snapshot doc was missing: reset remaining to quantity
      restoredPrizes = currentPrizes.map((p) => ({ ...p, remaining: p.quantity }));
      restoredPrizes.forEach((p, idx) => {
        const docId = toSafeDocId('', p.id);
        ops.push((batch) =>
          batch.set(doc(db, COLLECTIONS.PRIZES, docId), sanitizePrizePayload({ ...p, id: docId }, idx))
        );
      });
    }

    // 4. Restore roster isBlockedFromDraw flags (never deletes employee roster!)
    const restoredRoster: EmployeeRoster[] = [];
    if (rosterSnap.docs.length > 0) {
      rosterSnap.docs.forEach((d) => {
        const emp = d.data() as EmployeeRoster;
        const shouldBeBlocked = preSimBlockedRosterSet.has(d.id);
        if (Boolean(emp.isBlockedFromDraw) !== shouldBeBlocked) {
          const updatedEmp = { ...emp, isBlockedFromDraw: shouldBeBlocked };
          ops.push((batch) => batch.set(d.ref, sanitizeRosterPayload(updatedEmp)));
          restoredRoster.push(updatedEmp);
        } else {
          restoredRoster.push(emp);
        }
      });
      restoredRoster.sort((a, b) => a.id.localeCompare(b.id));
    } else {
      restoredRoster.push(...currentRoster);
    }

    // Commit all restoration batches in 150-op chunks
    try {
      await commitChunked(ops, 150);
    } catch (error) {
      if (isPermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, COLLECTIONS.SIMULATION_SNAPSHOTS);
      }
      if (!isOfflineOrNetworkError(error)) {
        console.warn('stopSimulationMode commit warning:', error);
      }
    }

    // Remove snapshot doc & clear local simulation caches
    try {
      await deleteDoc(snapshotRef);
    } catch {
      // ignore if already removed or offline
    }
    try {
      localStorage.removeItem(CACHE_KEYS.SIMULATION_SNAPSHOT);
      localStorage.removeItem(CACHE_KEYS.SIMULATION_PRIZES_BACKUP);
    } catch {
      // ignore
    }

    // Clear this device's pass if it was created during simulation
    const myLocalRegId = this.getMyRegistrationId();
    if (myLocalRegId && !preSimRegSet.has(myLocalRegId)) {
      this.clearMyRegistrationId();
    }

    const restoredConfig: PartyConfig = {
      ...currentConfig,
      isRegistrationOpen: snapshot?.savedConfig?.isRegistrationOpen ?? true,
      isVipTriggerActive: false,
      vipActivePrizeId:
        snapshot?.savedConfig?.vipActivePrizeId || restoredPrizes[0]?.id || currentConfig.vipActivePrizeId || '',
      blockedGroups: snapshot?.savedConfig?.blockedGroups ?? currentConfig.blockedGroups,
      autoBlockPreviousWinners:
        snapshot?.savedConfig?.autoBlockPreviousWinners ?? currentConfig.autoBlockPreviousWinners,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
      isSimulationMode: false,
      simulationStartedAt: '',
    };

    writeCache(CACHE_KEYS.REGISTRATIONS, restoredRegistrations);
    writeCache(CACHE_KEYS.LUCKY_WINNERS, restoredWinners);
    writeCache(CACHE_KEYS.PRIZES, restoredPrizes);
    writeCache(CACHE_KEYS.ROSTER, restoredRoster);
    await this.setConfig(restoredConfig);
    emitLocalSync('all');

    return {
      config: restoredConfig,
      prizes: restoredPrizes,
      registrations: restoredRegistrations,
      luckyWinners: restoredWinners,
      roster: restoredRoster,
    };
  },
};
