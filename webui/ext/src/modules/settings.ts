import { get, writable } from 'svelte/store';
import { fetchProfile, type Profile } from './network';

const DEFAULT_SERVER_URL = 'http://127.0.0.1:4433/';
export const profileMessages = {
  rejected: 'Authentication required',
  unreachable: 'Server unreachable',
  unavailable: 'Could not verify the server profile',
};

type Connection = {
  histerURL?: string;
  histerToken?: string;
  histerCustomHeaders?: { name: string; value: string }[];
};
type SavedSettings = Connection & { histerProfileUserID?: number; submitPublicDocuments?: boolean };
const connectionKeys: (keyof Connection)[] = ['histerURL', 'histerToken', 'histerCustomHeaders'];

function sameConnection(a: Connection, b: Connection) {
  return (
    a.histerURL === b.histerURL &&
    a.histerToken === b.histerToken &&
    JSON.stringify(a.histerCustomHeaders) === JSON.stringify(b.histerCustomHeaders)
  );
}

function readSettings() {
  return chrome.storage.local.get<SavedSettings>([
    ...connectionKeys,
    'histerProfileUserID',
    'submitPublicDocuments',
  ]);
}

async function ensureDefaultServerURL(): Promise<string> {
  const data = await chrome.storage.local.get<Connection>('histerURL');
  if (data['histerURL']) {
    return data['histerURL'];
  }
  await chrome.storage.local.set({ histerURL: DEFAULT_SERVER_URL });
  return DEFAULT_SERVER_URL;
}

export { DEFAULT_SERVER_URL, ensureDefaultServerURL };

export async function saveConnection(
  url: string,
  token: string,
  customHeaders: { name: string; value: string }[],
) {
  const stored = await chrome.storage.local.get<Connection>('histerURL');
  const changedServer =
    (stored.histerURL || DEFAULT_SERVER_URL).replace(/\/$/, '') !== url.replace(/\/$/, '');
  await chrome.storage.local.set({
    histerURL: url,
    histerToken: token,
    histerCustomHeaders: customHeaders,
    ...(changedServer && { histerProfileUserID: 0, submitPublicDocuments: false }),
  });
}

export function createProfileSettings() {
  const state = writable<(Profile & { submitPublicDocuments: boolean }) | null>(null);
  let latest = 0;
  let checkedConnection: Connection | undefined;
  async function check(): Promise<Profile['status'] | undefined> {
    const request = ++latest;
    state.set(null);
    const connection = await chrome.storage.local.get<Connection>(connectionKeys);
    const profile = await fetchProfile(
      connection.histerURL || DEFAULT_SERVER_URL,
      connection.histerCustomHeaders || [],
      connection.histerToken || '',
    );
    const stored = await readSettings();
    if (request !== latest) return;
    if (!sameConnection(stored, connection)) {
      return check();
    }
    let enabled = stored.submitPublicDocuments === true;
    if (profile.status === 'connected' || profile.status === 'rejected') {
      const userID = profile.status === 'connected' ? profile.userID : 0;
      const clearPreference = enabled && (userID === 0 || userID !== stored.histerProfileUserID);
      if (clearPreference) enabled = false;
      await chrome.storage.local.set({
        histerProfileUserID: userID,
        ...(clearPreference && { submitPublicDocuments: false }),
      });
    }
    if (request !== latest) return;
    checkedConnection = connection;
    state.set({ ...profile, submitPublicDocuments: enabled });
    return profile.status;
  }
  async function setPublicDocuments(enabled: boolean) {
    const profile = get(state);
    if (profile?.status !== 'connected' || !profile.userID || !checkedConnection) return;
    const request = ++latest;
    const stored = await readSettings();
    if (request !== latest) return;
    if (
      !sameConnection(stored, checkedConnection) ||
      stored.histerProfileUserID !== profile.userID
    ) {
      await check();
      return;
    }
    state.set({ ...profile, submitPublicDocuments: enabled });
    return chrome.storage.local.set({ submitPublicDocuments: enabled });
  }
  return { subscribe: state.subscribe, check, setPublicDocuments };
}
