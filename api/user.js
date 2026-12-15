
import {
  initializeApp,
  getApps,
  cert
} from "firebase-admin/app";

import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

function getServices() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

    if (!raw) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT is missing");
    }

    initializeApp({
      credential: cert(JSON.parse(raw))
    });
  }

  return {
    auth: getAuth(),
    db: getFirestore()
  };
}

async function verifyUser(req) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    const error = new Error("يجب تسجيل الدخول أولًا.");
    error.status = 401;
    throw error;
  }

  const { auth, db } = getServices();

  const decoded = await auth.verifyIdToken(
    header.slice(7)
  );

  if (!decoded.email_verified) {
    const error = new Error("أكد بريدك الإلكتروني أولًا.");
    error.status = 403;
    throw error;
  }

  return { decoded, db, auth };
}

async function verifyOwner(decoded) {
  const ownerEmail = (
    process.env.TOFAS_ADMIN_EMAIL || ""
  ).trim().toLowerCase();

  if (
    !ownerEmail ||
    !decoded.email ||
    decoded.email.toLowerCase() !== ownerEmail
  ) {
    const error = new Error("هذا الإجراء خاص بالمالك.");
    error.status = 403;
    throw error;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");

    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const { decoded, db } = await verifyUser(req);

    const userRef = db
      .collection("users")
      .doc(decoded.uid);

    if (req.method === "GET") {
      let snapshot = await userRef.get();

      if (!snapshot.exists) {
        const profile = {
          uid: decoded.uid,
          email: decoded.email || "",
          displayName: decoded.name || "",
          credits: 0,
          plan: "free",
          status: "active",
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        };

        await userRef.create(profile);
        snapshot = await userRef.get();
      }

      const data = snapshot.data() || {};

      return res.status(200).json({
        profile: {
          uid: decoded.uid,
          email: decoded.email || "",
          displayName: data.displayName || "",
          credits: Number(data.credits || 0),
          plan: data.plan || "free",
          status: data.status || "active"
        }
      });
    }

    const body = req.body || {};

    if (body.action !== "set-credits") {
      return res.status(400).json({
        error: "الإجراء غير معروف."
      });
    }

    await verifyOwner(decoded);

    const uid = String(body.uid || "").trim();
    const credits = Number(body.credits);

    if (
      !uid ||
      uid.length > 128 ||
      !Number.isSafeInteger(credits) ||
      credits < 0 ||
      credits > 100000000
    ) {
      return res.status(400).json({
        error: "بيانات الرصيد غير صحيحة."
      });
    }

    const target = await getAuth().getUser(uid);

    await db.collection("users").doc(uid).set({
      uid,
      email: target.email || "",
      displayName: target.displayName || "",
      credits,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    await db.collection("adminLogs").add({
      action: "set-credits",
      targetUid: uid,
      targetEmail: target.email || "",
      newCredits: credits,
      adminUid: decoded.uid,
      createdAt: FieldValue.serverTimestamp()
    });

    return res.status(200).json({
      success: true,
      credits
    });

  } catch (error) {
    console.error("TOFAS user API error:", error);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : "حدث خطأ أثناء معالجة الحساب."
    });
  }
}
