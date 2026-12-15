
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

function adminServices() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is missing");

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
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    const error = new Error("سجّل الدخول أولًا.");
    error.status = 401;
    throw error;
  }

  const { auth } = adminServices();
  const decoded = await auth.verifyIdToken(token);

  const ownerEmail = (
    process.env.TOFAS_ADMIN_EMAIL || ""
  ).trim().toLowerCase();

  if (
    !ownerEmail ||
    !decoded.email ||
    decoded.email.toLowerCase() !== ownerEmail
  ) {
    const error = new Error("ليس لديك صلاحية دخول لوحة المالك.");
    error.status = 403;
    throw error;
  }

  if (!decoded.email_verified) {
    const error = new Error("يجب تأكيد البريد الإلكتروني.");
    error.status = 403;
    throw error;
  }

  return adminServices();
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
    const { auth, db } = await requireOwner(req);

    if (req.method === "GET") {
      const [usersPage, settingsSnap, requestsSnap] =
        await Promise.all([
          auth.listUsers(100),
          db.collection("settings").doc("public").get(),
          db.collection("creditRequests").limit(100).get()
        ]);

      const users = usersPage.users.map(user => ({
        uid: user.uid,
        email: user.email || "",
        displayName: user.displayName || "",
        disabled: user.disabled,
        emailVerified: user.emailVerified,
        createdAt: user.metadata.creationTime || ""
      }));

      return res.status(200).json({
        users,
        settings: settingsSnap.exists
          ? settingsSnap.data()
          : {},
        pendingRequests: requestsSnap.docs
          .map(doc => doc.data())
          .filter(item => item.status === "pending")
          .length,
        note: usersPage.pageToken
          ? "يتم عرض أول 100 مستخدم."
          : ""
      });
    }

    const body = req.body || {};

    if (body.action === "set-user-status") {
      const uid = String(body.uid || "").trim();

      if (
        !uid ||
        uid.length > 128 ||
        typeof body.disabled !== "boolean"
      ) {
        return res.status(400).json({
          error: "بيانات المستخدم غير صحيحة."
        });
      }

      const target = await auth.getUser(uid);

      if (
        target.email &&
        target.email.toLowerCase() ===
        (process.env.TOFAS_ADMIN_EMAIL || "")
          .trim()
          .toLowerCase()
      ) {
        return res.status(400).json({
          error: "لا يمكن تعطيل حساب المالك من اللوحة."
        });
      }

      await auth.updateUser(uid, {
        disabled: body.disabled
      });

      return res.status(200).json({
        success: true
      });
    }

    if (body.action === "save-settings") {
      const allowed = [
        "siteName",
        "announcement",
        "supportEmail",
        "maintenanceMode"
      ];

      const settings = {};

      for (const key of allowed) {
        if (
          Object.prototype.hasOwnProperty.call(
            body.settings || {},
            key
          )
        ) {
          settings[key] = body.settings[key];
        }
      }

      if (typeof settings.siteName === "string") {
        settings.siteName = settings.siteName.slice(0, 60);
      }

      if (typeof settings.announcement === "string") {
        settings.announcement =
          settings.announcement.slice(0, 500);
      }

      if (typeof settings.supportEmail === "string") {
        settings.supportEmail =
          settings.supportEmail.slice(0, 160);
      }

      if (
        typeof settings.maintenanceMode !== "undefined" &&
        typeof settings.maintenanceMode !== "boolean"
      ) {
        return res.status(400).json({
          error: "قيمة وضع الصيانة غير صحيحة."
        });
      }

      await db.collection("settings")
        .doc("public")
        .set(settings, { merge: true });

      return res.status(200).json({
        success: true
      });
    }

    return res.status(400).json({
      error: "الإجراء غير معروف."
    });

  } catch (error) {
    console.error("TOFAS admin error:", error);

    return res.status(error.status || 500).json({
      error: error.status
        ? error.message
        : "حدث خطأ في لوحة التحكم."
    });
  }
}
