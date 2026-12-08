// Firebase config for project processing-hub-93f97 (Alaa World).
// The web apiKey below is a public client identifier, not a secret password.
// For a dedicated web App ID, add a Web App in Firebase Console and replace appId.
import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { getStorage } from 'firebase/storage';

const firebaseConfig = {
  "apiKey": "AIzaSyDHTRstWJNbtisiujw_dBMhrUHcv7GylVo",
  "authDomain": "processing-hub-93f97.firebaseapp.com",
  "projectId": "processing-hub-93f97",
  "storageBucket": "processing-hub-93f97.firebasestorage.app",
  "messagingSenderId": "1082954034244",
  "appId": "1:1082954034244:android:23ef11d727e9a051656011"
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const ADMIN_EMAIL = 'ahmedmohamedabdullah132006@gmail.com';
export const START_DATE = '2026-12-08';
