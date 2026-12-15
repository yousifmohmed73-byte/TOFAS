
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

async function authenticate(req) {
  const { auth, db } = services();
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    const error = new Error("سجّل الدخول أولًا.");
    error.status = 401;
    throw error;
  }

  const user = await auth.verifyIdToken(header.slice(7));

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
    const { user, db } = await authenticate(req);
    const requestsRef = db.collection("creditRequests");

    // عرض طلبات المستخدم الحالي فقط
    if (req.method === "GET") {
      const snapshot = await requestsRef
        .where("uid", "==", user.uid)
        .limit(50)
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

    // إنشاء طلب شراء جديد
    const body = req.body || {};
    const planId = String(body.planId || "").trim();

    if (!/^[a-zA-Z0-9_-]{1,60}$/.test(planId)) {
      return res.status(400).json({
        error: "اختر باقة صحيحة."
      });
    }

    const planSnap = await db
      .collection("plans")
      .doc(planId)
      .get();

    if (!planSnap.exists) {
      return res.status(404).json({
        error: "الباقة غير موجودة."
      });
    }

    const plan = planSnap.data();

    if (
      plan.active !== true ||
      plan.type !== "paid" ||
      !Number.isSafeInteger(Number(plan.credits)) ||
      Number(plan.credits) < 1 ||
      !Number.isFinite(Number(plan.price)) ||
      Number(plan.price) <= 0
    ) {
      return res.status(400).json({
        error: "هذه الباقة غير متاحة للشراء حاليًا."
      });
    }

    const paymentNote = String(
      body.paymentNote || ""
    ).trim().slice(0, 500);

    const requestData = {
      uid: user.uid,
      email: user.email || "",
      planId,
      planName: String(plan.name || "").slice(0, 60),
      credits: Number(plan.credits),
      price: Number(plan.price),
      paymentNote,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    const requestRef = await requestsRef.add(requestData);

    return res.status(201).json({
      success: true,
      requestId: requestRef.id,
      message: "تم إرسال طلبك، وهو الآن في انتظار مراجعة المالك."
    });

  } catch (error) {
    console.error("TOFAS credit requests:", error);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : "حدث خطأ أثناء إرسال طلب الشراء."
    });
  }
}
p
