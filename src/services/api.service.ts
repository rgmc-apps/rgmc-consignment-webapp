import axios from 'axios';
import { useSlowLoadingWatcher } from '@/composables/useSlowLoadingWatcher';

/** Richer error that preserves HTTP status + endpoint for bug reports. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly endpoint?: string,
    public readonly method?: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

import type {
  Brand,
  Company,
  Contact,
  ContactUpdatePayload,
  Customer,
  Item,
  ItemCategory,
  ItemFamily,
  PriceListHeader,
  SalesOrderPayload,
  SalesReturnOrderPayload,
} from '@/types';

const apiClient = axios.create({
  baseURL: '',
  timeout: 120_000,
  headers: {
    'Content-Type': 'application/json',
  },
});

/*
 * Selected company name — set once at login and restored on startup.
 * The request interceptor below injects it as ?company=<name> on every
 * /bc/ call so individual methods never need to handle it.
 */
let _companyName: string | null = null;

export function setApiCompany(name: string | null): void {
  _companyName = name;
}

const { onRequestStart, onRequestEnd } = useSlowLoadingWatcher();

apiClient.interceptors.request.use((config) => {
  if (_companyName && config.url?.startsWith('/bc/')) {
    config.params = { ...config.params, company: _companyName };
  }
  onRequestStart(config.url ?? 'unknown');
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    onRequestEnd();
    return response;
  },
  (error) => {
    onRequestEnd();
    const message: string =
      error.response?.data?.detail ||
      error.response?.data?.message ||
      error.response?.data?.error ||
      error.message ||
      'An unexpected error occurred';
    const status: number | undefined = error.response?.status;
    const endpoint: string | undefined = error.config?.url;
    const method: string | undefined = error.config?.method?.toUpperCase();
    let body: unknown;
    try {
      body = error.config?.data
        ? (typeof error.config.data === 'string' ? JSON.parse(error.config.data) : error.config.data)
        : undefined;
    } catch { body = error.config?.data; }
    return Promise.reject(new ApiError(message, status, endpoint, method, body));
  },
);

/**
 * Extract a list from any of the three shapes the GCP API may return:
 *   { data: T[] }   — our expected wrapper
 *   { value: T[] }  — Business Central OData native
 *   T[]             — bare array
 * Returns [] (never undefined) so callers never crash on .map().
 */
function extractList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (Array.isArray(b['data']))  return b['data']  as T[];
    if (Array.isArray(b['value'])) return b['value'] as T[];
  }
  return [];
}

/**
 * Fetch one price chunk with per-attempt retry on transient server errors (502/503).
 * AbortErrors propagate immediately. After exhausting retries the chunk returns []
 * so the caller can still use results from other successful chunks.
 */
async function fetchPriceChunk(
  chunk: string[],
  onDate: string,
  signal: AbortSignal | undefined,
  retries = 3,
): Promise<Record<string, unknown>[]> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await apiClient.get('/bc/custom/v3/item-prices', {
        params: { on_date: onDate, product_nos: chunk.join(',') },
        signal,
      });
      return extractList<Record<string, unknown>>(res.data);
    } catch (err) {
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
      const status = err instanceof ApiError ? err.status : undefined;
      if ((status === 502 || status === 503) && attempt < retries) {
        await new Promise<void>((r) => setTimeout(r, Math.min(500 * 2 ** attempt, 4000)));
        continue;
      }
      return [];
    }
  }
  return [];
}

/**
 * When the same item appears in multiple price lists that are all valid on the requested
 * date, the backend returns one row per price list entry. We must keep the entry with the
 * latest startingDate — that is the most recently effective price list for each item.
 * "First seen" (the old approach) picked whichever the backend happened to order first,
 * which was the earliest start date and therefore the wrong price list code.
 */
function dedupeByLatestStart(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const best = new Map<string, { row: Record<string, unknown>; startDate: string }>();
  for (const row of rows) {
    const no = (row['productNo'] ?? '') as string;
    if (!no) continue;
    const startDate = (row['startingDate'] as string | undefined) ?? '';
    const existing = best.get(no);
    if (!existing || startDate > existing.startDate) {
      best.set(no, { row, startDate });
    }
  }
  return Array.from(best.values()).map((e) => e.row);
}

function mapItemRow(row: Record<string, unknown>): Item {
  const number = (row['productNo'] ?? '') as string;
  return {
    id:                   (row['systemId'] ?? row['id'] ?? number) as string,
    number,
    displayName:          (row['displayName'] ?? row['description'] ?? number) as string,
    description:          (row['description'] ?? row['displayName'] ?? '') as string,
    type:                 (row['type'] ?? '') as string,
    itemCategoryId:       (row['itemCategoryId'] ?? '') as string,
    itemCategoryCode:     (row['itemCategoryCode'] ?? '') as string,
    familyCode:           (row['familyCode'] as string | undefined) ?? undefined,
    baseUnitOfMeasure:    (row['baseUnitOfMeasure'] ?? row['baseUnitOfMeasureCode'] ?? '') as string,
    unitPriceIncVAT:      (row['unitPriceIncVAT'] ?? row['unitPrice'] ?? row['unit_price'] ?? 0) as number,
    priceListCode:        (row['priceListCode'] as string | undefined) ?? undefined,
    lastModifiedDateTime: (row['lastModifiedDateTime'] ?? '') as string,
  };
}

export const ApiService = {
  async getCompanies(): Promise<Company[]> {
    const RETRIES = 6;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v2/company-settings', { timeout: 180_000 });
        const raw = extractList<Record<string, unknown>>(res.data);
        return raw
          .filter((c) => c['consignmentAppVisible'] === true)
          .map((c) => ({
            id:                   (c['id']                   ?? '') as string,
            code:                 (c['code'] ?? c['companyName'] ?? c['name'] ?? '') as string,
            name:                 (c['name'] ?? c['companyName'] ?? '') as string,
            displayName:          (c['displayName']          ?? '') as string,
            consignmentAppVisible: c['consignmentAppVisible'] as boolean | undefined,
          }));
      } catch (err) {
        const status = err instanceof ApiError ? err.status : undefined;
        // Retry on: no HTTP status (cancelled/network/timeout), 429, or any 5xx.
        // Throw immediately on genuine client errors (400, 401, 403, 404, etc.).
        const shouldRetry = !status || status === 429 || status >= 500;
        if (shouldRetry && attempt < RETRIES) {
          lastErr = err;
          // Cancelled/network errors retry quickly; rate-limit/server errors use backoff.
          const delay = !status ? 2000 : Math.min(4000 * 2 ** attempt, 60_000);
          await new Promise<void>((r) => setTimeout(r, delay));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  },

  async getBrands(company?: string): Promise<Brand[]> {
    const res = await apiClient.get('/bc/brands', {
      params: company ? { company } : undefined,
    });
    return extractList<Brand>(res.data);
  },

  async getContacts(timeout?: number, modifiedSince?: string): Promise<Contact[]> {
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v2/contacts', {
          params: modifiedSince ? { modified_since: modifiedSince } : undefined,
          timeout,
        });
        const raw = extractList<Record<string, unknown>>(res.data);
        return raw.map((c) => ({
          ...c,
          id:                 (c['id']                                                                          ?? '') as string,
          number:             (c['number']           ?? c['companyNo']                                          ?? '') as string,
          type:               (c['type']                                                                        ?? '') as string,
          displayName:        (c['displayName']       ?? c['name']                                              ?? '') as string,
          jobTitle:           (c['jobTitle']                                                                    ?? '') as string,
          companyNumber:      (c['companyNumber']     ?? c['companyNo']                                         ?? '') as string,
          companyName:        (c['companyName']                                                                 ?? '') as string,
          phoneNumber:        (c['phoneNumber']       ?? c['phoneNo']                                           ?? '') as string,
          mobilePhoneNumber:  (c['mobilePhoneNumber'] ?? c['mobilePhoneNo']                                    ?? '') as string,
          email:              (c['email']                                                                       ?? '') as string,
          lastModifiedDateTime: (c['lastModifiedDateTime']                                                      ?? '') as string,
          username:           (c['username']          ?? c['userName']     ?? c['user_name']                    ?? undefined) as string | undefined,
          passwordHash:       (c['passwordHash']      ?? c['passwordhash'] ?? c['password_hash'] ?? c['PasswordHash'] ?? undefined) as string | undefined,
        })) as Contact[];
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr;
  },

  async updateContact(id: string, data: ContactUpdatePayload): Promise<Contact> {
    const res = await apiClient.patch(`/bc/custom/v2/contacts/${id}`, data);
    return res.data as Contact;
  },

  async getContactPicture(id: string): Promise<string | null> {
    try {
      const res = await apiClient.get(`/bc/custom/v2/contacts/${id}/picture`, {
        responseType: 'blob',
      });
      if (!res.data || res.data.size === 0) return null;
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload  = () => resolve(reader.result as string);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(res.data);
      });
    } catch {
      return null;
    }
  },

  async updateContactPicture(id: string, file: File): Promise<void> {
    const form = new FormData();
    form.append('file', file);
    await apiClient.patch(`/bc/custom/v2/contacts/${id}/picture`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  async getCustomers(brandCode?: string, timeout?: number, modifiedSince?: string): Promise<Customer[]> {
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v2/customers', {
          params: {
            // chain is always true here — enforced via this request param rather than
            // filtering client-side after the fact (matches the food consignment app's
            // /food/customers, which enforces chain=true server-side). Unlike that
            // dedicated endpoint, /bc/custom/v2/customers is a shared CRUD endpoint
            // other callers (e.g. SO-import reconciliation) rely on for non-chain
            // customers too, so it isn't hardcoded on the server — this app just
            // always asks for the chain-only subset.
            chain: true,
            ...(brandCode ? { brand: brandCode } : {}),
            ...(modifiedSince ? { modified_since: modifiedSince } : {}),
          },
          timeout,
        });
        const raw = extractList<Record<string, unknown>>(res.data);
        return raw
          .map((c) => ({
            ...c,
            id:          (c['id']          ?? c['Id']                                         ?? '') as string,
            number:      (c['number']      ?? c['no']       ?? c['customerNo']                ?? '') as string,
            displayName: (c['name']        ?? c['displayName'] ?? c['customerName']           ?? '') as string,
            city:        (c['city']        ?? c['City']     ?? c['addressCity']               ?? '') as string,
            addressLine1:(c['addressLine1']?? c['address']  ?? c['address1']                  ?? '') as string,
            country:     (c['country']     ?? c['countryRegionCode']                          ?? '') as string,
            postalCode:  (c['postalCode']  ?? c['postCode'] ?? c['zip']                       ?? '') as string,
            currencyCode:(c['currencyCode']?? c['currency']                                   ?? '') as string,
            lastModifiedDateTime: (c['lastModifiedDateTime'] ?? '') as string,
            chain:       (c['chain']       ?? c['Chain']                                      ?? false) as boolean,
            prodShelfLife: (c['prodShelfLife'] as number | undefined) ?? undefined,
          })) as Customer[];
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr;
  },

  async getItemFamilies(timeout?: number): Promise<ItemFamily[]> {
    const res = await apiClient.get('/bc/custom/v2/item-families', { timeout });
    return extractList<ItemFamily>(res.data);
  },

  // Items and their prices are now served from the same v3 item-prices endpoint.
  // One call returns both the item catalogue and the effective prices for the given date.
  async getItemsForDate(
    date: string,
    familyCode?: string,
    signal?: AbortSignal,
    timeout?: number,
    modifiedSince?: string,
  ): Promise<{ items: Item[]; priceMap: Record<string, number> }> {
    // The backend blocks internally until the catalog is ready (up to 40 s), so a
    // single request normally succeeds on first try even from a cold start.
    // Keep 3 retries with short backoff as a safety net for genuine transient errors.
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v3/item-prices', {
          params: {
            on_date: date,
            ...(familyCode ? { family_code: familyCode } : {}),
            ...(modifiedSince ? { modified_since: modifiedSince } : {}),
          },
          signal,
          timeout: timeout ?? 120_000,
        });
        const rows = dedupeByLatestStart(extractList<Record<string, unknown>>(res.data));
        const items: Item[] = [];
        const priceMap: Record<string, number> = {};
        for (const row of rows) {
          const item = mapItemRow(row);
          if (!item.number) continue;
          items.push(item);
          priceMap[item.number] = item.unitPriceIncVAT;
        }
        return { items, priceMap };
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          await new Promise<void>((r) => setTimeout(r, Math.min(3000 * 2 ** attempt, 15000)));
        }
      }
    }
    throw lastErr;
  },

  async getItemsPage(
    date: string,
    familyCode?: string,
    bcOffset = 0,
    bcLimit = 0,
    signal?: AbortSignal,
    timeout?: number,
  ): Promise<{ items: Item[]; priceMap: Record<string, number>; total: number | null }> {
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v3/item-prices', {
          params: {
            on_date: date,
            ...(familyCode ? { family_code: familyCode } : {}),
            ...(bcOffset > 0 ? { bc_offset: bcOffset } : {}),
            ...(bcLimit > 0 ? { bc_limit: bcLimit } : {}),
          },
          signal,
          timeout: timeout ?? 300_000,
        });
        const body = res.data as Record<string, unknown>;
        const rawRows: Record<string, unknown>[] = Array.isArray(body.data)
          ? (body.data as Record<string, unknown>[])
          : extractList<Record<string, unknown>>(body);
        const total = typeof body.total === 'number' ? (body.total as number) : null;
        const items: Item[] = [];
        const priceMap: Record<string, number> = {};
        for (const row of dedupeByLatestStart(rawRows)) {
          const item = mapItemRow(row);
          if (!item.number) continue;
          items.push(item);
          priceMap[item.number] = item.unitPriceIncVAT;
        }
        return { items, priceMap, total };
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500) throw err;
        if (attempt < RETRIES) {
          lastErr = err;
          await new Promise<void>((r) => setTimeout(r, Math.min(3000 * 2 ** attempt, 15000)));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  },

  async getItemPriceCount(
    date: string,
    familyCode?: string,
  ): Promise<number> {
    try {
      const res = await apiClient.get('/bc/custom/v3/item-prices/count', {
        params: {
          on_date: date,
          ...(familyCode ? { family_code: familyCode } : {}),
        },
        timeout: 60_000,
      });
      return (res.data as Record<string, unknown>).totalCount as number ?? 0;
    } catch {
      return 0;
    }
  },

  async getItemsPaged(
    date: string,
    skip: number,
    limit: number,
    signal?: AbortSignal,
    timeout?: number,
    familyCode?: string,
  ): Promise<{ items: Item[]; priceMap: Record<string, number>; total: number }> {
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/custom/v3/item-prices', {
          params: { on_date: date, skip, limit, ...(familyCode ? { family_code: familyCode } : {}) },
          signal,
          timeout: timeout ?? 120_000,
        });
        const body = res.data as Record<string, unknown>;
        const rawRows = Array.isArray(body.data)
          ? (body.data as Record<string, unknown>[])
          : extractList<Record<string, unknown>>(body);
        const total = typeof body.total === 'number' ? body.total : 0;
        const items: Item[] = [];
        const priceMap: Record<string, number> = {};
        for (const row of dedupeByLatestStart(rawRows)) {
          const item = mapItemRow(row);
          if (!item.number) continue;
          items.push(item);
          priceMap[item.number] = item.unitPriceIncVAT;
        }
        return { items, priceMap, total };
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr;
  },

  async getItemCategories(timeout?: number, modifiedSince?: string): Promise<ItemCategory[]> {
    const RETRIES = 3;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await apiClient.get('/bc/item-categories', {
          params: modifiedSince ? { modified_since: modifiedSince } : undefined,
          timeout,
        });
        return extractList<ItemCategory>(res.data);
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr;
  },

  async getContactBrandTags(contactId: string): Promise<string[]> {
    const res = await apiClient.get(`/bc/custom/contacts/${contactId}/brand-tags`);
    const items = extractList<Record<string, unknown>>(res.data);
    return items.map((t) => t.brandCode as string).filter(Boolean);
  },

  async searchItemsByNumber(
    query: string,
    onDate: string,
    familyCode?: string,
  ): Promise<Item[]> {
    const res = await apiClient.get('/bc/custom/v3/item-prices', {
      params: {
        on_date: onDate,
        product_no: query,
        ...(familyCode ? { family_code: familyCode } : {}),
      },
      timeout: 30_000,
    });
    const rows = dedupeByLatestStart(extractList<Record<string, unknown>>(res.data));
    return rows.map(mapItemRow).filter((i) => Boolean(i.number));
  },

  async syncItemPrice(productNo: string, onDate: string): Promise<{
    productNo: string;
    bcPrice: number | null;
    bcPriceListCode: string | null;
    firestorePrice: number | null;
    updated: boolean;
    removed?: boolean;
    message: string;
  }> {
    const res = await apiClient.post(
      `/bc/custom/v3/item-prices/${encodeURIComponent(productNo)}/sync`,
      null,
      { params: { on_date: onDate }, timeout: 30_000 },
    );
    return res.data;
  },

  async getActiveItemPrice(productNo: string, onDate: string): Promise<{ price: number | null; priceListCode: string | null }> {
    try {
      const res = await apiClient.get('/bc/custom/v3/item-prices', {
        params: { product_no: productNo, on_date: onDate },
      });
      const rows = dedupeByLatestStart(extractList<Record<string, unknown>>(res.data));
      const d = rows[0];
      const raw = d?.unitPriceIncVAT ?? d?.unitPrice ?? d?.unit_price ?? d?.price;
      return {
        price: typeof raw === 'number' ? raw : null,
        priceListCode: (d?.priceListCode as string | undefined) ?? null,
      };
    } catch {
      return { price: null, priceListCode: null };
    }
  },

  async getAllItemPricesForDate(
    onDate: string,
    productNos: string[],
    signal?: AbortSignal,
    onChunkDone?: () => void,
    familyCode?: string,
  ): Promise<{ priceMap: Record<string, number>; priceListMap: Record<string, string | null> }> {
    const buildMaps = (rows: Record<string, unknown>[]): { priceMap: Record<string, number>; priceListMap: Record<string, string | null> } => {
      const priceMap: Record<string, number> = {};
      const priceListMap: Record<string, string | null> = {};
      for (const row of dedupeByLatestStart(rows)) {
        const no = row['productNo'] as string | undefined;
        const price = (row['unitPriceIncVAT'] ?? row['unitPrice'] ?? row['unit_price']) as number | undefined;
        if (no && typeof price === 'number') {
          priceMap[no] = price;
          priceListMap[no] = (row['priceListCode'] as string | undefined) ?? null;
        }
      }
      return { priceMap, priceListMap };
    };

    // Fast path: single call — backend filters from its in-memory full-catalog cache.
    // On a cold backend start the cache may not be warm yet, so the backend fetches the
    // full BC catalog synchronously before filtering; allow 5 min for that one-time cost.
    //
    // NOTE: this path does NOT send productNos to the backend — it returns prices for
    // the WHOLE family, ignoring the requested subset. That's fine for callers who want
    // the whole family anyway (e.g. ScanningPage's prefetchAllPrices), but a caller
    // asking for a specific subset gets back extra data for every other item in the
    // family too. If you write the response back keyed by item number, filter it down
    // to the productNos you actually asked for first — see ItemSelectorModal's
    // onListRefresh for the bug this caused when that filtering was missing (a
    // "background" price refresh for non-visible items ended up overwriting prices for
    // visible items that had just been correctly synced).
    if (familyCode) {
      try {
        const res = await apiClient.get('/bc/custom/v3/item-prices', {
          params: { on_date: onDate, family_code: familyCode },
          signal,
          timeout: 300000,
        });
        onChunkDone?.();
        return buildMaps(extractList<Record<string, unknown>>(res.data));
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        return { priceMap: {}, priceListMap: {} };
      }
    }

    if (!productNos.length) return { priceMap: {}, priceListMap: {} };
    // Chunk into batches of 150 — item numbers are short (≤15 chars) so 150 per request
    // stays well within BC's URL length limit while reducing round-trip count 3×.
    const CHUNK = 150;
    const chunks: string[][] = [];
    for (let i = 0; i < productNos.length; i += CHUNK) {
      chunks.push(productNos.slice(i, i + CHUNK));
    }
    // Three concurrent chunks at a time — BC allows up to ~6 concurrent tenant requests;
    // 3 gives good throughput without crowding out other in-flight calls.
    const CONCURRENCY = 3;
    const allRows: Record<string, unknown>[] = [];
    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      const batch = chunks.slice(i, i + CONCURRENCY);
      const rows = (
        await Promise.all(
          batch.map((chunk) =>
            fetchPriceChunk(chunk, onDate, signal).then((r) => { onChunkDone?.(); return r; }),
          ),
        )
      ).flat();
      allRows.push(...rows);
    }
    return buildMaps(allRows);
  },

  async triggerItemPricesSync(company: string): Promise<void> {
    const secret = import.meta.env.VITE_TASK_SECRET as string | undefined;
    await apiClient.post('/internal/firestore/sync-item-prices', null, {
      params: { company },
      headers: secret ? { 'X-Task-Secret': secret } : {},
      timeout: 15_000,
    });
  },

  async getPriceListHeaderCatalog(
    statusFilter?: string,
    priceType?: string,
  ): Promise<PriceListHeader[]> {
    const params: Record<string, string> = {};
    if (statusFilter) params['status'] = statusFilter;
    if (priceType) params['price_type'] = priceType;
    const res = await apiClient.get('/bc/custom/v2/price-list-headers/catalog', {
      params,
      timeout: 15_000,
    });
    return extractList<PriceListHeader>(res.data);
  },

  async getApiStatus(company?: string): Promise<{ warming_up: boolean; active_bc_requests: number; busy: boolean }> {
    try {
      const res = await apiClient.get('/bc/status', {
        params: company ? { company } : undefined,
        timeout: 5000,
      });
      return res.data;
    } catch {
      return { warming_up: false, active_bc_requests: 0, busy: false };
    }
  },

  async submitSalesOrder(payload: SalesOrderPayload): Promise<unknown> {
    const res = await apiClient.post('/bc/sales-orders', payload, { timeout: 180_000 });
    return res.data;
  },

  async submitSalesReturnOrder(payload: SalesReturnOrderPayload): Promise<unknown> {
    const res = await apiClient.post('/bc/custom/v2/sales-return-orders', payload, { timeout: 180_000 });
    return res.data;
  },

  async submitSalesOrderAsync(payload: SalesOrderPayload): Promise<{ taskId: string; status: string }> {
    const res = await apiClient.post('/bc/sales-orders/submit', payload);
    return res.data;
  },

  async submitSalesReturnOrderAsync(payload: SalesReturnOrderPayload): Promise<{ taskId: string; status: string }> {
    const res = await apiClient.post('/bc/custom/v2/sales-return-orders/submit', payload);
    return res.data;
  },

  async pollTask(taskId: string): Promise<{ status: string; result?: unknown; error?: string }> {
    const res = await apiClient.get(`/tasks/${taskId}`);
    return res.data;
  },

  async getBCSalesOrders(date: string, customerNo?: string): Promise<unknown> {
    const res = await apiClient.get('/bc/sales-orders', {
      params: {
        filter: `postingDate eq ${date}`,
        ...(customerNo ? { customer_no: customerNo } : {}),
      },
    });
    return res.data;
  },

  async getBCSalesReturnOrders(date: string, customerNo?: string): Promise<unknown> {
    const res = await apiClient.get('/bc/custom/v2/sales-return-orders', {
      params: {
        filter: `postingDate eq ${date}`,
        ...(customerNo ? { customer_no: customerNo } : {}),
      },
    });
    return res.data;
  },

  async getBCSalesOrderLines(orderId: string): Promise<unknown> {
    const res = await apiClient.get(`/bc/sales-orders/${orderId}/lines`);
    return res.data;
  },

  async getBCSalesReturnOrderLines(orderId: string): Promise<unknown> {
    const res = await apiClient.get(`/bc/custom/v2/sales-return-orders/${orderId}/lines`);
    return res.data;
  },

  // Fire-and-forget from the caller's perspective (all call sites do `.catch(() => {})`),
  // but retried internally — this is the only write of a completed session to Firestore.
  // Without a retry, a single transient failure (cold start / 5xx / dropped connection —
  // known to happen on rgmc-bc-api-prod, see handoff notes on Cloud Run cold starts)
  // permanently loses that submission from cross-device history, since there is no
  // separate re-send mechanism once the session has already been marked submitted/failed.
  async saveSessionHistory(session: import('@/types').ScanSession): Promise<void> {
    const RETRIES = 3;
    const body = {
      id: session.id,
      companyCode: session.companyCode ?? null,
      userId: session.user.id ?? null,
      userDisplayName: session.user.displayName,
      userEmail: session.user.email ?? null,
      userNumber: session.user.number ?? null,
      brandCode: session.brand.code,
      brandDisplayName: session.brand.displayName,
      customerNumber: session.customer?.number ?? null,
      customerDisplayName: session.customer?.displayName ?? null,
      postingDate: session.postingDate ?? null,
      noSales: session.noSales ?? false,
      salesOrders: session.salesOrders,
      returnOrders: session.returnOrders,
      status: session.status,
      salesOrderSeries: session.salesOrderSeries ?? null,
      returnOrderSeries: session.returnOrderSeries ?? null,
      errorMessage: session.errorMessage ?? null,
      createdAt: session.createdAt,
      submittedAt: session.submittedAt ?? null,
      updatedAt: session.updatedAt,
    };
    let lastErr: unknown;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        await apiClient.post('/session-history', body);
        return;
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr;
  },

  // Retried for the same reason as saveSessionHistory — the History page's own load
  // must not read as "no history" just because the backend was cold-starting when the
  // page opened (no user-facing retry existed for this call before).
  async getSessionHistory(companyCode: string, userId?: string, userNumber?: string, limit = 100): Promise<import('@/types').ScanSession[]> {
    const RETRIES = 3;
    const params: Record<string, string | number> = { company_code: companyCode, limit };
    if (userId) params.user_id = userId;
    if (userNumber) params.user_number = userNumber;
    let lastErr: unknown;
    let res: { data: unknown } | undefined;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        res = await apiClient.get('/session-history', { params });
        break;
      } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'CanceledError')) throw err;
        const status = err instanceof ApiError ? err.status : undefined;
        if (status && status >= 400 && status < 500 && status !== 429) throw err;
        lastErr = err;
        if (attempt < RETRIES) {
          const delay = status === 429
            ? Math.min(5000 * 2 ** attempt, 30_000)
            : Math.min(3000 * 2 ** attempt, 15_000);
          await new Promise<void>((r) => setTimeout(r, delay));
        }
      }
    }
    if (!res) throw lastErr;
    const rows = extractList<Record<string, unknown>>(res.data);
    return rows.map((r) => ({
      id: (r['id'] as string) ?? '',
      brand: {
        id: (r['brandId'] as string | undefined) ?? '',
        code: (r['brandCode'] as string) ?? '',
        displayName: (r['brandDisplayName'] as string) ?? '',
      },
      companyCode: (r['companyCode'] as string | undefined) ?? undefined,
      user: {
        displayName: (r['userDisplayName'] as string) ?? '',
        id: (r['userId'] as string | undefined) ?? undefined,
        email: (r['userEmail'] as string | undefined) ?? undefined,
        number: (r['userNumber'] as string | undefined) ?? undefined,
      },
      customer: r['customerNumber']
        ? ({
            number: r['customerNumber'] as string,
            displayName: (r['customerDisplayName'] as string) ?? '',
          } as import('@/types').Customer)
        : null,
      postingDate: (r['postingDate'] as string | undefined) ?? undefined,
      noSales: (r['noSales'] as boolean | undefined) ?? false,
      salesOrders: (r['salesOrders'] as import('@/types').OrderLine[]) ?? [],
      returnOrders: (r['returnOrders'] as import('@/types').OrderLine[]) ?? [],
      status: (r['status'] as import('@/types').SessionStatus) ?? 'submitted',
      salesOrderSeries: (r['salesOrderSeries'] as string | undefined) ?? undefined,
      returnOrderSeries: (r['returnOrderSeries'] as string | undefined) ?? undefined,
      salesOrderRecord: (r['salesOrderRecord'] as Record<string, unknown> | null | undefined) ?? null,
      returnOrderRecord: (r['returnOrderRecord'] as Record<string, unknown> | null | undefined) ?? null,
      errorMessage: (r['errorMessage'] as string | undefined) ?? undefined,
      createdAt: (r['createdAt'] as string) ?? '',
      updatedAt: (r['updatedAt'] as string | undefined) ?? (r['createdAt'] as string) ?? '',
      submittedAt: (r['submittedAt'] as string | undefined) ?? undefined,
      inBc: (r['inBc'] as boolean | null | undefined) ?? null,
      inBcStatus: (r['inBcStatus'] as import('@/types').ScanSession['inBcStatus']) ?? undefined,
    }));
  },

  /** On-demand re-check of one failed session's inBc flag against live BC data.
   *  Firestore's doc id is "{companyCode}_{sessionId}", not the bare session id. */
  async verifySessionHistory(companyCode: string, sessionId: string): Promise<{
    inBc?: boolean | null;
    inBcStatus?: import('@/types').ScanSession['inBcStatus'];
    salesOrderSeries?: string;
    returnOrderSeries?: string;
  }> {
    const res = await apiClient.post(`/session-history/${companyCode}_${sessionId}/verify`);
    return res.data;
  },
};
