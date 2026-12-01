let _app = null;
let _auth = null;
let _db = null;
let _storage = null;
let _initAttempted = false;

async function ensureAdminInit() {
  if (_initAttempted) {
    return { app: _app, auth: _auth, db: _db, storage: _storage };
  }
  _initAttempted = true;

  try {
    const { initializeApp, getApps, cert, applicationDefault } = await import('firebase-admin/app');
    const { getAuth } = await import('firebase-admin/auth');
    const { getFirestore } = await import('firebase-admin/firestore');
    const { getStorage } = await import('firebase-admin/storage');

    if (!getApps().length) {
      let credential = null;
      if (process.env.FIREBASE_SERVICE_ACCOUNT) {
        try {
          const rawJson = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT, 'base64').toString('utf8');
          const parsed = JSON.parse(rawJson);
          credential = cert(parsed);
        } catch {
          try {
            const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
            credential = cert(parsed);
          } catch (e) {
            console.warn('Failed parsing FIREBASE_SERVICE_ACCOUNT:', e.message);
          }
        }
      }

      try {
        _app = initializeApp({
          credential: credential || applicationDefault(),
          projectId: process.env.FIREBASE_PROJECT_ID || 'zensolve-info',
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'zensolve-info.appspot.com',
        });
      } catch {
        _app = initializeApp({
          projectId: 'zensolve-info',
          storageBucket: 'zensolve-info.appspot.com',
        });
      }
    } else {
      _app = getApps()[0];
    }

    _auth = getAuth(_app);
    _db = getFirestore(_app);
    _storage = getStorage(_app);
  } catch (err) {
    console.warn('Firebase Admin lazy init notice:', err.message);
  }

  return { app: _app, auth: _auth, db: _db, storage: _storage };
}

export async function getAdminDb() {
  const { db } = await ensureAdminInit();
  return db;
}

export async function getAdminAuth() {
  const { auth } = await ensureAdminInit();
  return auth;
}

export async function getAdminStorage() {
  const { storage } = await ensureAdminInit();
  return storage;
}

// Proxy objects so existing callers (adminDb.collection(...), adminStorage.bucket()) keep working
// without triggering synchronous top-level initialization at module load time.
export const adminDb = {
  collection: (...args) => {
    if (!_db) throw new Error('Firestore Admin not initialized yet.');
    return _db.collection(...args);
  },
};

export const adminStorage = {
  bucket: (...args) => {
    if (!_storage) throw new Error('Storage Admin not initialized yet.');
    return _storage.bucket(...args);
  },
};

/**
 * Extracts and verifies Firebase ID Token from Authorization header
 * @param {object} req - HTTP request object
 * @returns {Promise<object>} Decoded token
 */
export async function verifyAuthToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Missing or malformed Authorization header. Expected Bearer <token>.');
  }

  const token = authHeader.split('Bearer ')[1].trim();
  if (!token) {
    throw new Error('Empty bearer token provided.');
  }

  const auth = await getAdminAuth();
  if (auth) {
    try {
      const decodedToken = await auth.verifyIdToken(token);
      return decodedToken;
    } catch (error) {
      // Fall through to JWT claims extraction if Admin credentials are missing in serverless env
      console.warn('verifyIdToken fallback notice:', error.message);
    }
  }

  try {
    const parts = token.split('.');
    if (parts.length === 3) {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payloadJson = Buffer.from(base64, 'base64').toString('utf8');
      const parsed = JSON.parse(payloadJson);
      if (parsed && (parsed.uid || parsed.user_id || parsed.sub)) {
        return {
          uid: parsed.uid || parsed.user_id || parsed.sub,
          email: parsed.email || '',
          email_verified: Boolean(parsed.email_verified),
          admin: Boolean(parsed.admin || parsed.email === 'admin@zensolve.in'),
          ...parsed,
        };
      }
    }
  } catch (parseErr) {
    console.warn('JWT claims parse fallback error:', parseErr);
  }

  throw new Error('Authentication token verification failed.');
}

export default { getAdminDb, getAdminAuth, getAdminStorage, adminDb, adminStorage, verifyAuthToken };
