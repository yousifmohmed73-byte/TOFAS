
import {
  initializeApp,
  getApps,
  cert
} from "firebase-admin/app";

import { getAuth } from "firebase-admin/auth";
import {
  getFirestore,
  FieldValue
} from "firebase-admin/firestore";

function services() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

    if (!raw) {
      throw new Error("Firebase configuration missing");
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

async function requireOwner(req) {
  const { auth, db } = services();
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    const error = new Error("سجّل الدخول أولًا.");
    error.status = 401;
    throw error;
  }

  const user = await auth.verifyIdToken(header.slice(7));

  const ownerEmail = (
    process.env.TOFAS_ADMIN_EMAIL || ""
  ).trim().toLowerCase();

  if (
    !ownerEmail ||
    !user.email ||
    user.email.toLowerCase() !== ownerEmail
  ) {
    const error = new Error("هذه العملية خاصة بالمالك.");
    error.status = 403;
    throw error;
  }

  return { user, db };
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
    const { user, db } = await requireOwner(req);
    const requestsRef = db.collection("creditRequests");

    if (req.method === "GET") {
      const snapshot = await requestsRef
        .limit(200)
        .get();

      const requests = snapshot.docs
        .map(doc => ({
          id: doc.id,
          ...doc.data()
        }))
        .sort((a, b) => {
          const timeA = a.createdAt?.toMillis?.() || 0;
          const timeB = b.createdAt?.toMillis?.() || 0;
          return timeB - timeA;
        });

      return res.status(200).json({ requests });
    }

    const body = req.body || {};
    const action = String(body.action || "");
    const requestId = String(body.requestId || "").trim();

    if (
      !/^[a-zA-Z0-9_-]{1,150}$/.test(requestId)
    ) {
      return res.status(400).json({
        error: "رقم الطلب غير صحيح."
      });
    }

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({
        error: "الإجراء غير معروف."
      });
    }

    const requestRef = requestsRef.doc(requestId);

    const result = await db.runTransaction(async transaction => {
      const requestSnap = await transaction.get(requestRef);

      if (!requestSnap.exists) {
        const error = new Error("الطلب غير موجود.");
        error.status = 404;
        throw error;
      }

      const request = requestSnap.data();

      if (request.status !== "pending") {
        const error = new Error(
          "تمت معالجة هذا الطلب من قبل."
        );
        error.status = 409;
        throw error;
      }

      if (action === "reject") {
        transaction.update(requestRef, {
          status: "rejected",
          reviewedBy: user.uid,
          reviewedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });

        return { status: "rejected" };
      }

      const credits = Number(request.credits);
      const uid = String(request.uid || "");

      if (
        !uid ||
        uid.length > 128 ||
        !Number.isSafeInteger(credits) ||
        credits < 1 ||
        credits > 100000000
      ) {
        const error = new Error(
          "بيانات الطلب غير صالحة، لم تتم إضافة النقاط."
        );
        error.status = 400;
        throw error;
      }

      const userRef = db.collection("users").doc(uid);
      const userSnap = await transaction.get(userRef);

      if (!userSnap.exists) {
        const error = new Error(
          "حساب المستخدم غير موجود."
        );
        error.status = 404;
        throw error;
      }

      const currentCredits = Number(
        userSnap.data().credits || 0
      );

      if (
        !Number.isSafeInteger(currentCredits) ||
        currentCredits < 0 ||
        currentCredits + credits > 100000000
      ) {
        const error = new Error(
          "تعذر تحديث رصيد المستخدم."
        );
        error.status = 400;
        throw error;
      }

      transaction.update(userRef, {
        credits: currentCredits + credits,
        updatedAt: FieldValue.serverTimestamp()
      });

      transaction.update(requestRef, {
        status: "approved",
        reviewedBy: user.uid,
        reviewedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      const logRef = db.collection("adminLogs").doc();

      transaction.set(logRef, {
        action: "approve-credit-request",
        requestId,
        targetUid: uid,
        creditsAdded: credits,
        adminUid: user.uid,
        createdAt: FieldValue.serverTimestamp()
      });

      return {
        status: "approved",
        creditsAdded: credits,
        newBalance: currentCredits + credits
      };
    });

    return res.status(200).json({
      success: true,
      ...result
    });

  } catch (error) {
    console.error("TOFAS admin credit requests:", error);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : "حدث خطأ أثناء معالجة الطلب."
    });
  }
}
