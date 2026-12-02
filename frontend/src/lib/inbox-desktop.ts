const dbName = 'deskhive-inbox-desktop';
const watermarkStore = 'account-watermarks';
const consentKey = (account: string) => `deskhive:inbox-desktop:${account}`;

export function inboxDesktopSupported() {
  try { return window.isSecureContext && typeof window.Notification === 'function' && Boolean(window.indexedDB); }
  catch { return false; }
}

export function inboxDesktopOptedIn(account: string) {
  try { return localStorage.getItem(consentKey(account)) === 'on'; }
  catch { return false; }
}

export function setInboxDesktopOptIn(account: string, enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(consentKey(account), 'on');
    else localStorage.removeItem(consentKey(account));
    return true;
  } catch { return false; }
}

/** Claim before displaying; all tabs contend on the same account in a read-write transaction. */
export function claimInboxDesktopNotice(account: string, id: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(watermarkStore);
    open.onerror = () => reject(open.error);
    let blocked = false;
    open.onblocked = () => { blocked = true; reject(new Error('Inbox desktop storage is blocked.')); };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) { db.close(); return; }
      try {
        const tx = db.transaction(watermarkStore, 'readwrite');
        const store = tx.objectStore(watermarkStore);
        const read = store.get(account);
        let claimed = false;
        read.onsuccess = () => {
          if (typeof read.result === 'number' && read.result >= id) return;
          store.put(id, account);
          claimed = true;
        };
        tx.oncomplete = () => { db.close(); resolve(claimed); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}

export function showInboxDesktopNotice(onClick: () => void) {
  const notice = new Notification('Thông báo mới', { body: 'Mở ứng dụng để xem chi tiết.' });
  notice.onclick = () => { window.focus(); onClick(); notice.close(); };
}
