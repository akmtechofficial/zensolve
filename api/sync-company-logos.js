import { getAdminDb, getAdminStorage, verifyAuthToken } from './_firebaseAdmin.js';

const cleanLogo = (url) => {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (trimmed === '/zen.jpeg' || trimmed === 'zen.jpeg') return '';
  return trimmed;
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  try {
    let caller;
    try {
      caller = await verifyAuthToken(req);
    } catch (authErr) {
      return res.status(401).json({ error: 'Unauthorized: ' + authErr.message });
    }

    const isSuperAdmin = Boolean(caller.admin === true || caller.email === 'admin@zensolve.in');
    if (!isSuperAdmin) {
      return res.status(403).json({ error: 'Forbidden: Super Admin access required.' });
    }

    const adminDb = await getAdminDb();
    const adminStorage = await getAdminStorage();
    if (!adminDb) {
      return res.status(500).json({ error: 'Firestore Admin SDK is not configured on this server.' });
    }

    const [usersSnap, jobsSnap] = await Promise.all([
      adminDb.collection('users').get(),
      adminDb.collection('jobs').get(),
    ]);

    const companyUsers = usersSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => u.role === 'company' || u.role === 'employer');

    const allJobs = jobsSnap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));

    let bucket = null;
    try {
      bucket = adminStorage.bucket();
    } catch (storageErr) {
      console.warn('Storage bucket init notice:', storageErr.message);
    }

    let syncedCompanies = 0;
    let updatedJobs = 0;

    for (const comp of companyUsers) {
      let resolvedLogo =
        cleanLogo(comp.logo) ||
        cleanLogo(comp.companyLogo) ||
        cleanLogo(comp.logoUrl) ||
        cleanLogo(comp.companyData?.logo);

      // If no logo in Firestore user doc, check Storage prefixes for uploaded files
      if (!resolvedLogo && bucket) {
        for (const prefix of [`company_logos/${comp.id}/`, `companies/${comp.id}/`]) {
          try {
            const [files] = await bucket.getFiles({ prefix });
            if (files && files.length > 0) {
              // Sort descending by timeCreated or name to get latest upload
              files.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
              const latestFile = files[0];
              const token = latestFile.metadata?.metadata?.firebaseStorageDownloadTokens;
              resolvedLogo = token
                ? `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(latestFile.name)}?alt=media&token=${token}`
                : `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(latestFile.name)}?alt=media`;
              break;
            }
          } catch (listErr) {
            // Non-fatal if prefix lookup fails
          }
        }
      }

      if (!resolvedLogo) continue;

      // 1. Update users/{uid} if it was missing or had '/zen.jpeg'
      if (cleanLogo(comp.logo) !== resolvedLogo || cleanLogo(comp.companyLogo) !== resolvedLogo) {
        await adminDb.collection('users').doc(comp.id).set(
          { logo: resolvedLogo, companyLogo: resolvedLogo },
          { merge: true }
        );
      }

      // 2. Update publicCompanies/{uid} if approved
      const isApproved = comp.approved === true || comp.status === 'approved';
      if (isApproved) {
        await adminDb.collection('publicCompanies').doc(comp.id).set(
          {
            id: comp.id,
            companyName: comp.companyName || comp.displayName || 'Partner Organization',
            name: comp.companyName || comp.displayName || 'Partner Organization',
            logo: resolvedLogo,
            companyLogo: resolvedLogo,
            location: comp.location || 'India',
            industry: comp.industry || 'Staffing & Manpower',
            companyType: comp.companyType || 'Private Limited',
            website: comp.website || '',
            about: comp.description || comp.about || 'Verified hiring partner on ZenSolve.',
            verified: true,
          },
          { merge: true }
        );
        syncedCompanies += 1;
      }

      // 3. Update jobs owned by this company that have empty or '/zen.jpeg' logo
      const compNameLower = (comp.companyName || '').trim().toLowerCase();
      const matchingJobs = allJobs.filter(
        (j) =>
          j.companyId === comp.id ||
          (compNameLower && (j.companyName || '').trim().toLowerCase() === compNameLower)
      );

      for (const job of matchingJobs) {
        if (!cleanLogo(job.companyLogo)) {
          await job.ref.update({ companyLogo: resolvedLogo });
          updatedJobs += 1;
        }
      }
    }

    return res.status(200).json({
      success: true,
      syncedCompanies,
      updatedJobs,
      message: `Synced logos for ${syncedCompanies} companies and ${updatedJobs} job listings.`,
    });
  } catch (err) {
    console.error('sync-company-logos error:', err);
    return res.status(500).json({ error: err.message || 'Failed to sync company logos.' });
  }
}
