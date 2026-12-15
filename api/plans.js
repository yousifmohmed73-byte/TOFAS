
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

    if (!raw) throw new Error("Firebase configuration missing");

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

  const user = await auth.verifyIdToken(
    header.slice(7)
  );

  if (!user.email_verified) {
    const error = new Error("أكد بريدك الإلكتروني أولًا.");
    error.status = 403;
    throw error;
  }

  return { user, db };
}

function isOwner(user) {
  const email = (
    process.env.TOFAS_ADMIN_EMAIL || ""
  ).trim().toLowerCase();

  return Boolean(
    email &&
    user.email &&
    user.email.toLowerCase() === email
  );
}

function validPlan(plan) {
  return (
    plan &&
    typeof plan.name === "string" &&
    plan.name.trim().length >= 2 &&
    plan.name.length <= 60 &&
    typeof plan.type === "string" &&
    ["free", "paid"].includes(plan.type) &&
    Number.isFinite(Number(plan.price)) &&
    Number(plan.price) >= 0 &&
    Number.isInteger(Number(plan.durationDays)) &&
    Number(plan.durationDays) >= 1 &&
    Number(plan.durationDays) <= 3650 &&
    Number.isInteger(Number(plan.credits)) &&
    Number(plan.credits) >= 0 &&
    Number(plan.credits) <= 100000000 &&
    typeof plan.active === "boolean"
  );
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
    const plansRef = db.collection("plans");

    if (req.method === "GET") {
      const snapshot = await plansRef.get();

      const plans = snapshot.docs
        .map(doc => ({
          id: doc.id,
          ...doc.data()
        }))
        .filter(plan => isOwner(user) || plan.active === true);

      return res.status(200).json({ plans });
    }

    if (!isOwner(user)) {
      return res.status(403).json({
        error: "هذه العملية خاصة بالمالك."
      });
    }

    const body = req.body || {};
    const action = body.action;

    if (action === "save") {
      const plan = body.plan || {};

      if (!validPlan(plan)) {
        return res.status(400).json({
          error: "بيانات الباقة غير صحيحة."
        });
      }

      const id = String(plan.id || "").trim();

      if (
        id &&
        !/^[a-zA-Z0-9_-]{1,60}$/.test(id)
      ) {
        return res.status(400).json({
          error: "معرّف الباقة غير صالح."
        });
      }

      const ref = id
        ? plansRef.doc(id)
        : plansRef.doc();

      const existing = await ref.get();

      const data = {
        name: plan.name.trim(),
        type: plan.type,
        price: Number(plan.price),
        durationDays: Number(plan.durationDays),
        credits: Number(plan.credits),
        active: plan.active,
        description: String(plan.description || "").slice(0, 500),
        features: Array.isArray(plan.features)
          ? plan.features
              .filter(item => typeof item === "string")
              .slice(0, 20)
              .map(item => item.slice(0, 120))
          : [],
        updatedAt: FieldValue.serverTimestamp()
      };

      if (!existing.exists) {
        data.createdAt = FieldValue.serverTimestamp();
      }

      await ref.set(data, { merge: true });

      await db.collection("adminLogs").add({
        action: "save-plan",
        planId: ref.id,
        adminUid: user.uid,
        createdAt: FieldValue.serverTimestamp()
      });

      return res.status(200).json({
        success: true,
        planId: ref.id
      });
    }

    if (action === "delete") {
      const id = String(body.id || "").trim();

      if (!/^[a-zA-Z0-9_-]{1,60}$/.test(id)) {
        return res.status(400).json({
          error: "معرّف الباقة غير صالح."
        });
      }

      const ref = plansRef.doc(id);
      const existing = await ref.get();

      if (!existing.exists) {
        return res.status(404).json({
          error: "الباقة غير موجودة."
        });
      }

      await ref.delete();

      await db.collection("adminLogs").add({
        action: "delete-plan",
        planId: id,
        adminUid: user.uid,
        createdAt: FieldValue.serverTimestamp()
      });

      return res.status(200).json({
        success: true
      });
    }

    return res.status(400).json({
      error: "الإجراء غير معروف."
    });

  } catch (error) {
    console.error("TOFAS plans API:", error);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : "حدث خطأ أثناء إدارة الباقات."
    });
  }
}
