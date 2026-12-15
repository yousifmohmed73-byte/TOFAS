
import OpenAI from "openai";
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

    const decoded = await getAuth().verifyIdToken(idToken);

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
        role: item.role,
        content: item.content
      };
    });

    if (!process.env.AI_GATEWAY_API_KEY) {
      return res.status(503).json({
        error: "خدمة الذكاء الاصطناعي لم يتم إعدادها بعد."
      });
    }

    const client = new OpenAI({
      apiKey: process.env.AI_GATEWAY_API_KEY,
      baseURL: "https://ai-gateway.vercel.sh/v1"
    });

    const completion = await client.chat.completions.create({
      model:
        process.env.AI_GATEWAY_MODEL ||
        "openai/gpt-4.1-mini",
      messages: [
        {
          role: "system",
          content:
            "أنت مساعد TOFAS الذكي. أجب باللغة التي يستخدمها الشخص، وكن واضحًا ودقيقًا ومفيدًا."
        },
        ...safeMessages
      ]
    });

    const answer =
      completion.choices?.[0]?.message?.content;

    return res.status(200).json({
      answer:
        typeof answer === "string"
          ? answer
          : "لم أتمكن من تكوين إجابة."
    });

  } catch (error) {
    console.error("TOFAS assistant error:", error);

    return res.status(500).json({
      error: "حصل خطأ أثناء تشغيل المساعد. حاول مرة أخرى."
    });
  }
}
