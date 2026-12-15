
import OpenAI from "openai";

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

    if (!process.env.AI_GATEWAY_API_KEY) {
      return res.status(503).json({
        error: "خدمة الذكاء الاصطناعي لم يتم إعدادها بعد."
      });
    }

    const client = new OpenAI({
      apiKey: process.env.AI_GATEWAY_API_KEY,
      baseURL: "https://ai-gateway.vercel.sh/v1"
    });

    const context =
      typeof pageContext === "string"
        ? pageContext.slice(0, 5000)
        : "";

    const completion = await client.chat.completions.create({
      model:
        process.env.TOFAS_VISION_MODEL ||
        "openai/gpt-4.1-mini",

      messages: [
        {
          role: "system",
          content: `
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

أعد النتيجة بشكل منظم وسهل القراءة.
          `.trim()
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "افحص الصفحة وحل الأسئلة الظاهرة بالترتيب.\n" +
                (context
                  ? "معلومات إضافية عن الصفحة:\n" + context
                  : "")
            },
            {
              type: "image_url",
              image_url: {
                url: imageData,
                detail: "high"
              }
            }
          ]
        }
      ],
      max_tokens: 3000
    });

    const answer =
      completion.choices?.[0]?.message?.content;

    return res.status(200).json({
      success: true,
      uid: decoded.uid,
      answer:
        typeof answer === "string" && answer.trim()
          ? answer
          : "لم أتمكن من استخراج إجابة من الصورة."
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
