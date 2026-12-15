
import {
  initializeApp,
  getApps,
  cert
} from "firebase-admin/app";

import { getAuth } from "firebase-admin/auth";

function getFirebaseAdmin() {
  if (getApps().length) return getApps()[0];

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!raw) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is missing");
  }

  initializeApp({
    credential: cert(JSON.parse(raw))
  });

  return getApps()[0];
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    getFirebaseAdmin();

    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : "";

    if (!idToken) {
      return res.status(401).json({
        error: "يجب تسجيل الدخول أولًا."
      });
    }

    await getAuth().verifyIdToken(idToken);

    const { messages } = req.body || {};

    if (
      !Array.isArray(messages) ||
      messages.length === 0 ||
      messages.length > 20
    ) {
      return res.status(400).json({
        error: "الرسائل المرسلة غير صالحة."
      });
    }

    const safeMessages = messages.map(item => {
      if (!["user", "assistant"].includes(item.role)) {
        throw new Error("Invalid message role");
      }

      if (
        typeof item.content !== "string" ||
        item.content.length > 12000
      ) {
        throw new Error("Invalid message content");
      }

      return {
        role: item.role === "assistant" ? "model" : "user",
        parts: [{ text: item.content }]
      };
    });

    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        error: "مفتاح Gemini غير موجود في إعدادات الموقع."
      });
    }

    const model =
      process.env.GEMINI_MODEL ||
      "gemini-3.5-flash-lite";

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text:
                "أنت مساعد TOFAS الذكي. أجب باللغة التي يستخدمها الشخص، وكن واضحًا ودقيقًا ومفيدًا. اجعل إجاباتك مباشرة وسهلة الفهم."
            }]
          },
          contents: safeMessages,
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 2048
          }
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error(
        "Gemini API error:",
        response.status,
        result?.error?.message || "Unknown error"
      );

      return res.status(
        response.status === 429 ? 503 : 502
      ).json({
        error:
          response.status === 429
            ? "وصلنا إلى حد الاستخدام الحالي. حاول لاحقًا."
            : "تعذر الاتصال بخدمة الذكاء الاصطناعي."
      });
    }

    const answer = result.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    return res.status(200).json({
      answer: answer || "لم أتمكن من تكوين إجابة."
    });

  } catch (error) {
    console.error("TOFAS assistant error:", error);

    return res.status(500).json({
      error: "حصل خطأ أثناء تشغيل المساعد. حاول مرة أخرى."
    });
  }
}
