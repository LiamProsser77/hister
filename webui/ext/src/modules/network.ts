const FETCHABLE_FAVICON_PROTOCOLS = new Set(['http:', 'https:']);

function isFetchableFaviconURL(rawURL: string): boolean {
  try {
    const url = new URL(rawURL);
    return FETCHABLE_FAVICON_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

async function fetchFavicon(url: string): Promise<string> {
  if (!isFetchableFaviconURL(url)) {
    return '';
  }
  const response = await fetch(url);
  let iconBytes = await response.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => resolve('');
    reader.readAsDataURL(iconBytes);
  });
}

const unauthorizedStatuses = new Set([401, 403]);

export type Profile =
  { status: 'connected'; userID: number } | { status: 'rejected' | 'unreachable' | 'unavailable' };

async function readProfile(response: Response): Promise<Profile> {
  if (unauthorizedStatuses.has(response.status)) return { status: 'rejected' };
  if (response.status !== 200) return { status: 'unavailable' };
  const body = await response.text();
  // Servers without user handling return an empty successful response.
  if (!body) return { status: 'connected', userID: 0 };
  try {
    const userID = JSON.parse(body)?.user_id;
    if (Number.isSafeInteger(userID) && userID >= 0) return { status: 'connected', userID };
  } catch {}
  return { status: 'unavailable' };
}

export async function fetchProfile(
  baseURL: string,
  customHeaders: { name: string; value: string }[],
  accessToken: string,
): Promise<Profile> {
  try {
    const response = await fetchAPI(baseURL.replace(/\/$/, '') + '/api/profile', {
      customHeaders,
      accessToken,
    });
    return await readProfile(response);
  } catch {
    return { status: 'unreachable' };
  }
}

type StoredAuth = {
  cookieHeader: string;
  accessToken: string;
};

async function getStoredAuth(): Promise<StoredAuth> {
  return new Promise((resolve) => {
    chrome.storage.local.get<{ histerCookies?: string; histerToken?: string }>(
      ['histerCookies', 'histerToken'],
      (data) => {
        resolve({
          cookieHeader: data['histerCookies'] || '',
          accessToken: data['histerToken'] || '',
        });
      },
    );
  });
}

function serializeCookies(cookies: chrome.cookies.Cookie[]): string {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

function normalizeCookieHeader(cookieHeader: string): string {
  return cookieHeader
    .split(';')
    .map((cookie) => cookie.trim())
    .filter(Boolean)
    .sort()
    .join(';');
}

async function getBrowserCookies(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.cookies.getAll({ url }, (cookies) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message ?? 'Failed to read browser cookies'));
        return;
      }
      resolve(serializeCookies(cookies));
    });
  });
}

async function syncServerCookies(url: string): Promise<string> {
  const cookieHeader = await getBrowserCookies(url);
  await chrome.storage.local.set({ histerCookies: cookieHeader });
  return cookieHeader;
}

async function refreshServerCookies(
  url: string,
  rejectedCookieHeader: string,
): Promise<string | null> {
  try {
    const cookieHeader = await getBrowserCookies(url);
    if (normalizeCookieHeader(cookieHeader) === normalizeCookieHeader(rejectedCookieHeader)) {
      return null;
    }
    await chrome.storage.local.set({ histerCookies: cookieHeader });
    return cookieHeader;
  } catch (_) {
    return null;
  }
}

async function fetchWithCookies(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  cookieHeader: string,
): Promise<Response> {
  const requestHeaders = { ...headers };
  const hasCustomCookieHeader = Object.keys(requestHeaders).some(
    (name) => name.toLowerCase() === 'cookie',
  );
  if (cookieHeader && !hasCustomCookieHeader) {
    requestHeaders['Cookie'] = cookieHeader;
  }
  return fetch(url, {
    method,
    headers: requestHeaders,
    body,
    credentials: 'include',
  });
}

type SubmissionOptions = {
  customHeaders?: { name: string; value: string }[];
  accessToken?: string;
  publicUserID?: number;
};

async function fetchAPI(
  url: string,
  options: SubmissionOptions & {
    method?: string;
    body?: unknown;
    formData?: Record<string, string>;
  } = {},
): Promise<Response> {
  const storedAuth = await getStoredAuth();
  const cookieHeader = storedAuth.cookieHeader;
  const accessToken = (
    options.accessToken === undefined ? storedAuth.accessToken : options.accessToken
  ).trim();
  const headers: Record<string, string> = {};

  if (options.body !== undefined) {
    headers['Content-type'] = 'application/json; charset=UTF-8';
  } else if (options.formData !== undefined) {
    headers['Content-type'] = 'application/x-www-form-urlencoded';
  }
  for (const h of options.customHeaders ?? []) {
    if (h.name) headers[h.name] = h.value || '';
  }
  if (accessToken) {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'x-access-token') {
        delete headers[name];
      }
    }
    headers['X-Access-Token'] = accessToken;
  }

  let fetchBody: BodyInit | undefined;
  if (options.body !== undefined) {
    fetchBody = JSON.stringify(options.body);
  } else if (options.formData !== undefined) {
    fetchBody = new URLSearchParams(options.formData).toString();
  }

  const method = options.method ?? (fetchBody !== undefined ? 'POST' : 'GET');
  async function send(cookies: string): Promise<Response> {
    let requestHeaders = headers;
    if (options.publicUserID !== undefined) {
      const response = await fetchWithCookies(
        new URL('profile', url).href,
        'GET',
        headers,
        undefined,
        cookies,
      );
      if (unauthorizedStatuses.has(response.status)) return response;
      const profile = await readProfile(response);
      if (profile.status !== 'connected')
        throw new Error('Could not verify the account for public submission.');
      if (!profile.userID || profile.userID !== options.publicUserID) {
        throw new Error(
          'Confirm public submissions for the current account in extension settings.',
        );
      }
      requestHeaders = { ...headers, 'X-Nogon-Public': '1', 'X-Hister-Public': '1' };
    }
    return fetchWithCookies(url, method, requestHeaders, fetchBody, cookies);
  }
  const response = await send(cookieHeader);
  if (!unauthorizedStatuses.has(response.status)) {
    return response;
  }

  const refreshedCookieHeader = await refreshServerCookies(url, cookieHeader);
  if (refreshedCookieHeader === null) {
    return response;
  }
  return send(refreshedCookieHeader);
}

async function sendPageData(url: string, doc: Record<string, unknown>, options: SubmissionOptions) {
  try {
    doc['favicon'] = await fetchFavicon(String(doc.faviconURL ?? ''));
  } catch (e) {
    doc['favicon'] = '';
  }
  return fetchAPI(url, { ...options, body: doc });
}

async function sendResult(
  url: string,
  res: unknown,
  customHeaders: SubmissionOptions['customHeaders'] = [],
) {
  return fetchAPI(url, { body: res, customHeaders });
}

async function sendPDFData(
  url: string,
  doc: Record<string, unknown>,
  pdfBase64: string,
  options: SubmissionOptions,
): Promise<Response> {
  return fetchAPI(url, { ...options, body: { document: doc, pdf: pdfBase64 } });
}

export { fetchAPI, sendPageData, sendResult, sendPDFData, syncServerCookies };
