(function (global) {
  const FIRESTORE_COLLECTION = "transactions";
  const DB_NAME = "finance-tracker-db";
  const DB_VERSION = 1;
  const STORES = {
    TRANSACTIONS: "transactions",
    PENDING: "pendingOperations",
  };

  let dbPromise;
  let currentData = [];
  const subscribers = new Set();
  let syncing = false;
  const DEBUG = false;

  const firebaseServices = global.firebaseServices || {};
  const firestore = firebaseServices.db;

  if (!firestore) {
    console.warn(
      "[DataStore] Firestore not available. Ensure firebaseConfig.js runs before dataStore.js."
    );
  }

  function openDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORES.TRANSACTIONS)) {
          db.createObjectStore(STORES.TRANSACTIONS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORES.PENDING)) {
          const queueStore = db.createObjectStore(STORES.PENDING, {
            keyPath: "queueId",
            autoIncrement: true,
          });
          queueStore.createIndex("byTimestamp", "timestamp");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  function tx(storeName, mode, handler) {
    return openDatabase().then(
      (db) =>
        new Promise((resolve, reject) => {
          const transaction = db.transaction(storeName, mode);
          const store = transaction.objectStore(storeName);
          const requestOrValue = handler(store, transaction);
          transaction.oncomplete = () => {
            if (
              requestOrValue &&
              typeof requestOrValue === "object" &&
              "result" in requestOrValue
            ) {
              resolve(requestOrValue.result);
            } else {
              resolve(requestOrValue);
            }
          };
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        })
    );
  }

  async function readAllTransactions() {
    return tx(STORES.TRANSACTIONS, "readonly", (store) => store.getAll());
  }

  async function replaceLocalTransactions(list) {
    await tx(STORES.TRANSACTIONS, "readwrite", (store) => {
      store.clear();
      list.forEach((item) => store.put(item));
    });
  }

  async function upsertLocalTransaction(txn) {
    await tx(STORES.TRANSACTIONS, "readwrite", (store) => store.put(txn));
  }

  async function removeLocalTransaction(id) {
    await tx(STORES.TRANSACTIONS, "readwrite", (store) => store.delete(id));
  }

  async function addPendingOperation(operation) {
    await tx(STORES.PENDING, "readwrite", (store) => store.add(operation));
  }

  async function getPendingOperations() {
    const items = await tx(STORES.PENDING, "readonly", (store) =>
      store.getAll()
    );
    return items.sort((a, b) => a.queueId - b.queueId);
  }

  async function clearPendingOperation(queueId) {
    await tx(STORES.PENDING, "readwrite", (store) => store.delete(queueId));
  }

  function notify(reason, meta = {}) {
    const payload = {
      data: [...currentData],
      reason,
      meta,
    };
    subscribers.forEach((callback) => {
      try {
        callback(payload);
      } catch (error) {
        console.error("[DataStore] Subscriber error", error);
      }
    });
  }

  function logDebug(message, extra) {
    if (!DEBUG) return;
    if (extra !== undefined) {
      console.info(`[DataStore] ${message}`, extra);
    } else {
      console.info(`[DataStore] ${message}`);
    }
  }

  function formatToastForError(prefix, error) {
    const code = error && error.code ? String(error.code) : "";
    const message = error && error.message ? String(error.message) : "";
    if (
      code.includes("permission") ||
      message.includes("Missing or insufficient permissions")
    ) {
      return `${prefix} Firebase security rules rejected the request. Saved offline instead.`;
    }
    return `${prefix} Saved locally and will retry when online. Check console for details.`;
  }

  async function queueOfflineOperation(type, payload, error) {
    await upsertLocalTransaction(payload.type ? payload : { ...payload });
    await addPendingOperation({
      type,
      payload,
      timestamp: Date.now(),
      errorMessage: error ? error.message : undefined,
      errorCode: error ? error.code : undefined,
    });
    currentData = await readAllTransactions();
  }

  function getClientId() {
    if (!firestore) {
      return `local-${Math.random().toString(36).slice(2, 10)}`;
    }
    return firestore.collection(FIRESTORE_COLLECTION).doc().id;
  }

  async function refreshFromFirestore(metaReason = "refresh") {
    if (!firestore) {
      currentData = await readAllTransactions();
      notify(metaReason, { source: "indexeddb", toast: null });
      return;
    }

    const snapshot = await firestore
      .collection(FIRESTORE_COLLECTION)
      .orderBy("createdAt", "desc")
      .get();

    const records = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    currentData = records;
    await replaceLocalTransactions(records);
    notify(metaReason, { source: "firebase" });
  }

  async function syncPendingOperations() {
    if (syncing) return { synced: 0 };
    syncing = true;

    const operations = await getPendingOperations();
    if (!operations.length) {
      syncing = false;
      return { synced: 0 };
    }

    if (!firestore || !navigator.onLine) {
      syncing = false;
      return { synced: 0 };
    }

    let successCount = 0;
    for (const op of operations) {
      try {
        const docRef = firestore
          .collection(FIRESTORE_COLLECTION)
          .doc(op.payload.id);

        if (op.type === "create" || op.type === "update") {
          await docRef.set(op.payload, { merge: true });
        } else if (op.type === "delete") {
          await docRef.delete();
        }
        await clearPendingOperation(op.queueId);
        successCount += 1;
      } catch (error) {
        console.error("[DataStore] Failed to sync operation", op, error);
        break;
      }
    }

    if (successCount > 0) {
      await refreshFromFirestore("sync-refresh");
    } else {
      currentData = await readAllTransactions();
      notify("sync-failed", {
        source: "indexeddb",
        toast: {
          message: "Offline changes pending sync. We'll retry when online.",
          classes: "orange darken-2",
        },
      });
    }

    syncing = false;
    return { synced: successCount };
  }

  async function createTransaction(data) {
    const now = new Date().toISOString();
    const txId = data.id || getClientId();
    const record = {
      ...data,
      id: txId,
      createdAt: data.createdAt || now,
      updatedAt: now,
    };

    const isOnline = navigator.onLine && firestore;

    if (isOnline) {
      try {
        await firestore.collection(FIRESTORE_COLLECTION).doc(txId).set(record);
        await upsertLocalTransaction(record);
        currentData = await readAllTransactions();
        notify("create-online", {
          source: "firebase",
          toast: {
            message: "Transaction saved to Firebase.",
            classes: "green darken-2",
          },
        });
        logDebug("Create committed to Firebase", record);
        return record;
      } catch (error) {
        console.error(
          "[DataStore] Firestore create failed, queueing offline.",
          error
        );
        await queueOfflineOperation("create", record, error);
        notify("create-fallback", {
          source: "indexeddb",
          toast: {
            message: formatToastForError(
              "Firebase rejected the change.",
              error
            ),
            classes: "orange darken-2",
          },
        });
        return record;
      }
    }

    await queueOfflineOperation("create", record);
    notify("create-offline", {
      source: "indexeddb",
      toast: {
        message: "Saved offline. We'll sync when you're back online.",
        classes: "orange darken-2",
      },
    });
    return record;
  }

  async function updateTransaction(data) {
    const now = new Date().toISOString();
    const record = { ...data, updatedAt: now };
    const isOnline = navigator.onLine && firestore;

    if (isOnline) {
      try {
        await firestore
          .collection(FIRESTORE_COLLECTION)
          .doc(record.id)
          .set(record, { merge: true });
        await upsertLocalTransaction(record);
        currentData = await readAllTransactions();
        notify("update-online", {
          source: "firebase",
          toast: {
            message: "Transaction updated in Firebase.",
            classes: "green darken-2",
          },
        });
        logDebug("Update committed to Firebase", record);
        return record;
      } catch (error) {
        console.error(
          "[DataStore] Firestore update failed, queueing offline.",
          error
        );
        await queueOfflineOperation("update", record, error);
        notify("update-fallback", {
          source: "indexeddb",
          toast: {
            message: formatToastForError(
              "Firebase rejected the change.",
              error
            ),
            classes: "orange darken-2",
          },
        });
        return record;
      }
    }

    await queueOfflineOperation("update", record);
    notify("update-offline", {
      source: "indexeddb",
      toast: {
        message: "Update saved offline. Sync will resume when online.",
        classes: "orange darken-2",
      },
    });
    return record;
  }

  async function deleteTransaction(id) {
    const isOnline = navigator.onLine && firestore;

    if (isOnline) {
      try {
        await firestore.collection(FIRESTORE_COLLECTION).doc(id).delete();
        await removeLocalTransaction(id);
        currentData = await readAllTransactions();
        notify("delete-online", {
          source: "firebase",
          toast: {
            message: "Transaction removed from Firebase.",
            classes: "green darken-2",
          },
        });
        logDebug("Delete committed to Firebase", { id });
        return;
      } catch (error) {
        console.error(
          "[DataStore] Firestore delete failed, queueing offline.",
          error
        );
        await addPendingOperation({
          type: "delete",
          payload: { id },
          timestamp: Date.now(),
          errorMessage: error ? error.message : undefined,
          errorCode: error ? error.code : undefined,
        });
        await removeLocalTransaction(id);
        currentData = await readAllTransactions();
        notify("delete-fallback", {
          source: "indexeddb",
          toast: {
            message: formatToastForError(
              "Firebase rejected the deletion.",
              error
            ),
            classes: "orange darken-2",
          },
        });
        return;
      }
    }

    await removeLocalTransaction(id);
    await addPendingOperation({
      type: "delete",
      payload: { id },
      timestamp: Date.now(),
    });
    currentData = await readAllTransactions();
    notify("delete-offline", {
      source: "indexeddb",
      toast: {
        message: "Deleted locally. We'll sync the removal when online.",
        classes: "orange darken-2",
      },
    });
  }

  async function handleOnline() {
    const { synced } = await syncPendingOperations();
    if (synced > 0) {
      notify("sync-complete", {
        source: "firebase",
        toast: {
          message: `Synced ${synced} offline change${synced > 1 ? "s" : ""}.`,
          classes: "green darken-2",
        },
      });
    } else {
      // Even if there were no queued operations, refresh data to ensure we have the latest.
      await refreshFromFirestore("online-refresh");
    }
  }

  async function handleOffline() {
    currentData = await readAllTransactions();
    notify("offline", {
      source: "indexeddb",
      toast: {
        message: "You're offline. Changes will be stored locally.",
        classes: "blue darken-2",
      },
    });
  }

  async function init() {
    await openDatabase();
    currentData = await readAllTransactions();

    if (navigator.onLine && firestore) {
      try {
        await refreshFromFirestore("initial-online");
        await syncPendingOperations();
      } catch (error) {
        console.warn(
          "[DataStore] Falling back to IndexedDB due to online fetch error",
          error
        );
        currentData = await readAllTransactions();
        notify("initial-offline", {
          source: "indexeddb",
        });
      }
    } else {
      notify("initial-offline", {
        source: "indexeddb",
      });
    }

    window.addEventListener("online", () => {
      handleOnline().catch((error) =>
        console.error("[DataStore] Error handling online event", error)
      );
    });
    window.addEventListener("offline", () => {
      handleOffline().catch((error) =>
        console.error("[DataStore] Error handling offline event", error)
      );
    });

    return [...currentData];
  }

  function subscribe(callback) {
    if (typeof callback !== "function") return () => {};
    subscribers.add(callback);
    callback({ data: [...currentData], reason: "subscribe", meta: {} });
    return () => subscribers.delete(callback);
  }

  const api = {
    init,
    subscribe,
    getSnapshot: () => [...currentData],
    create: createTransaction,
    update: updateTransaction,
    remove: deleteTransaction,
    syncPending: syncPendingOperations,
    refresh: refreshFromFirestore,
  };

  global.dataStore = api;
})(window);
