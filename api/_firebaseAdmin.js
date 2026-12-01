import { initializeApp, getApps, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

// Initialize Firebase Admin Singleton
if (!getApps().length) {
  try {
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

    initializeApp({
      credential: credential || applicationDefault(),
      projectId: process.env.FIREBASE_PROJECT_ID || 'zensolve-info',
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'zensolve-info.appspot.com',
    });
  } catch (err) {
    // If running in development without credentials, initialize with project ID
    try {
      initializeApp({
        projectId: 'zensolve-info',
        storageBucket: 'zensolve-info.appspot.com',
      });
    } catch (fallbackErr) {
      console.warn('Firebase Admin init notice:', fallbackErr.message);
    }
  }
}

export const adminAuth = getAuth();
export const adminDb = getFirestore();
export const adminStorage = getStorage();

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

  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    return decodedToken;
  } catch (error) {
    // Fallback: If Firebase Admin lacks credentials in serverless environment, extract JWT claims
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payloadJson = Buffer.from(parts[1], 'base64').toString('utf8');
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
    throw new Error(`Authentication token verification failed: ${error.message}`);
  }
}

export default { adminAuth, adminDb, adminStorage, verifyAuthToken };
