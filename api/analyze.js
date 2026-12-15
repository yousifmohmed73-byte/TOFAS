
import {
  initializeApp,
  getApps,
  cert
} from "firebase-admin/app";

import { getAuth } from "firebase-admin/auth";

function initializeFirebase() {
  if (getApps().length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!raw) {
    throw new Error("Firebase configuration missing");
  }

  initializeApp({
    credential: cert(JSON.parse(raw))
  });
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
    initializeFirebase();

    const header = req.headers.authorization || "";

    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "سجّل الدخول أولًا."
      });
    }

    const decoded = await getAuth().verifyIdToken(
      header.slice(7)
    );

    const { imageData, pageContext } = req.body || {};

    if (
      typeof imageData !== "string" ||
      imageData.length > 7_000_000
    ) {
      return res.status(400).json({
        error: "الصورة غير صالحة أو حجمها كبير."
      });
    }

    const match = imageData.match(
      /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/
    );

    if (!match) {
      return res.status(400).json({
        error: "استخدم صورة PNG أو JPG أو WEBP."
      });
    }

    const mimeType = match[1];
    const base64 = match[2];

    const imageSize = Buffer.from(base64, "base64").length;

    if (imageSize > 5 * 1024 * 1024) {
      return res.status(400).json({
        error: "حجم الصورة يجب ألا يتجاوز 5 ميجابايت."
      });
    }

    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        error: "مفتاح Gemini غير موجود في إعدادات الموقع."
      });
    }

    const model =
      process.env.TOFAS_VISION_MODEL ||
      "gemini-3.5-flash-lite";

    const context =
      typeof pageContext === "string"
        ? pageContext.slice(0, 5000)
        : "";

    const prompt = `
أنت محرك فحص الأسئلة في TOFAS.

مهمتك:
1. افحص الصورة بدقة وحدد هل تحتوي على أسئلة فعلية.
2. استخرج الأسئلة الظاهرة والمقروءة.
3. أجب عن الأسئلة بالترتيب نفسه الذي تظهر به.
4. اجعل الإجابات واضحة ومباشرة دون دروس أو شروحات طويلة.
5. لا تخترع سؤالًا أو إجابة عند عدم وضوح الصورة.
6. إذا كانت الصورة لا تحتوي على أسئلة، قل ذلك بوضوح.
7. إذا كان جزء من الصورة غير مقروء، وضّح الجزء الذي لم تتمكن من قراءته.
8. حافظ على ترقيم الأسئلة وترتيبها.
9. أجب باللغة العربية، إلا إذا طلب المستخدم لغة أخرى.
10. لا تدّعِ أنك قرأت محتوى غير ظاهر في الصورة.

${context ? "معلومات إضافية عن الصفحة:\n" + context : ""}

افحص الصورة وحل الأسئلة الظاهرة بالترتيب.
أعد النتيجة بشكل منظم وسهل القراءة.
    `.trim();

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: prompt
                },
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: base64
                  }
                }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 3000
          }
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error(
        "Gemini image API error:",
        response.status,
        result?.error?.message || "Unknown error"
      );

      return res.status(
        response.status === 429 ? 503 : 502
      ).json({
        error:
          response.status === 429
            ? "وصلنا إلى حد الاستخدام الحالي. حاول لاحقًا."
            : "تعذر فحص الصورة. حاول مرة أخرى."
      });
    }

    const answer = result.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    return res.status(200).json({
      success: true,
      uid: decoded.uid,
      answer: answer ||
        "لم أتمكن من استخراج إجابة من الصورة."
    });

  } catch (error) {
    console.error("TOFAS image analysis error:", error);

    return res.status(error.status || 500).json({
      error:
        error.status === 401
          ? "انتهت جلسة الدخول. سجّل الدخول مرة أخرى."
          : "حدث خطأ أثناء فحص الصورة. حاول مرة أخرى."
    });
  }
}
