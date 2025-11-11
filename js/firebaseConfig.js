/**
 * Firebase initialization for Finance Tracker PWA.
 * The configuration values are provided by the instructor-owned Firebase project.
 * We intentionally keep this file as a plain script (no modules) so it works
 * with older browsers and the service worker cache strategy.
 */
(function registerFirebase() {
  if (!window.firebase) {
    console.error(
      "[Firebase] SDK not loaded. Ensure firebase-app-compat.js is included before firebaseConfig.js."
    );
    return;
  }

  const firebaseConfig = {
    apiKey: "AIzaSyBqfT_cLJw4F96Ujl7PCRrj0eEWWA4W_UE",
    authDomain: "inf654assignment4.firebaseapp.com",
    projectId: "inf654assignment4",
    storageBucket: "inf654assignment4.firebasestorage.app",
    messagingSenderId: "688091239257",
    appId: "1:688091239257:web:cd4c3cf59a8d02e5f57248",
  };

  let app;
  if (!firebase.apps.length) {
    app = firebase.initializeApp(firebaseConfig);
  } else {
    app = firebase.app();
  }

  const db = firebase.firestore();
  db.settings({ ignoreUndefinedProperties: true });

  // Expose Firebase handles so the rest of the app can use them without modules.
  window.firebaseServices = {
    app,
    db,
  };
})();
