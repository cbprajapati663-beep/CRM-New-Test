(function () {
  'use strict';
  const firebaseConfig = window.HAF_STAGING_FIREBASE_CONFIG;
  if (!firebaseConfig || firebaseConfig.projectId !== 'heritage-crm-staging') {
    const errorBox = document.getElementById('loginError');
    if (errorBox) {
      errorBox.textContent = 'Staging Firebase configuration is missing or invalid. Please contact support.';
      errorBox.style.display = 'block';
    }
    return;
  }
  if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(firebaseConfig);
  const tenants = firebase.firestore().collection('tenants');
  const form = document.getElementById('clientLoginForm');
  const button = document.getElementById('loginSubmit');
  const errorBox = document.getElementById('loginError');

  const PASSWORD_ITERATIONS = 120000;

  function bytesToHex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function hexToBytes(hex) {
    const clean = String(hex || '');
    const out = new Uint8Array(Math.floor(clean.length / 2));
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  function timingSafeEqualStr(a, b) {
    const sa = String(a || '');
    const sb = String(b || '');
    if (sa.length !== sb.length || sa.length === 0) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    return diff === 0;
  }

  async function verifyTenantPassword(password, user) {
    if (!user || !password) return false;
    if (user.passwordHash && user.salt) {
      const salt = hexToBytes(user.salt);
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PASSWORD_ITERATIONS, hash: 'SHA-256' }, key, 256);
      return timingSafeEqualStr(bytesToHex(bits), user.passwordHash);
    }
    if (typeof user.password === 'string' && user.password.length > 0) {
      return timingSafeEqualStr(user.password, password);
    }
    return false;
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    errorBox.style.display = 'none';
    const tenantId = document.getElementById('loginUserId').value.trim().toLowerCase();
    const password = document.getElementById('loginPassword').value.trim();
    if (!tenantId || !password) return;
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      // Try Spark-compatible Render backend login first
      try {
        const fetchFn = window.hafApiFetch || fetch;
        const authResp = await fetchFn('/api/auth/login', {
          method: 'POST',
          skipAuth: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ loginId: tenantId, password })
        });
        const authData = await authResp.json().catch(() => ({}));
        if (authResp.ok && authData.ok && authData.user) {
          if (authData.firebaseCustomToken && window.firebase && firebase.auth) {
            try {
              await firebase.auth().signInWithCustomToken(authData.firebaseCustomToken);
            } catch (_) {}
          }
          localStorage.setItem('haf_active_session_user_v2', JSON.stringify(authData.user));
          window.location.replace('../index.html');
          return;
        }
        if (authResp.status === 401 || authResp.status === 403 || authResp.status === 429) {
          throw new Error(authData.code === 'TENANT_SUSPENDED'
            ? 'This workspace is suspended. Please contact your service provider.'
            : 'Invalid tenant ID or password.');
        }
      } catch (serverErr) {
        if (serverErr.message === 'Invalid tenant ID or password.' ||
            serverErr.message === 'This workspace is suspended. Please contact your service provider.') {
          throw serverErr;
        }
      }

      // Legacy fallback until FIREBASE_SERVICE_ACCOUNT_JSON is configured on Render
      const snapshot = await tenants.where('tenantId', '==', tenantId).limit(1).get();
      if (snapshot.empty) throw new Error('Invalid tenant ID or password.');
      const doc = snapshot.docs[0];
      const user = { docId: doc.id, ...doc.data() };
      const valid = await verifyTenantPassword(password, user);
      if (!valid) throw new Error('Invalid tenant ID or password.');
      if (user.status === 'Suspended') throw new Error('This workspace is suspended. Please contact your service provider.');
      // Do not persist tenant credentials or hashes in the browser session object.
      delete user.password;
      delete user.passwordHash;
      delete user.salt;
      localStorage.setItem('haf_active_session_user_v2', JSON.stringify(user));
      window.location.replace('../index.html');
    } catch (error) {
      const safeMessage = error.message === 'Invalid tenant ID or password.' ||
        error.message === 'This workspace is suspended. Please contact your service provider.'
          ? error.message
          : 'Login service error. Check your connection or contact support.';
      errorBox.textContent = safeMessage;
      errorBox.style.display = 'block';
    } finally {
      button.disabled = false;
      button.textContent = 'Launch Portal';
    }
  });
}());
