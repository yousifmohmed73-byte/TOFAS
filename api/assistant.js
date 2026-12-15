// TOFAS server endpoint
// المساعد الذكي غير موصول بمزود AI حتى الآن.

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  return res.status(503).json({
    error: "TOFAS AI is not connected yet.",
    message: "The assistant endpoint is prepared. Add the selected AI provider and verify the Firebase ID token before enabling requests."
  });
}
