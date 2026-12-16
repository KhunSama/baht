
import { GoogleGenAI } from "@google/genai";
import nextEnv from "@next/env";

const { loadEnvConfig } = nextEnv;

// Load environment variables from .env.local
loadEnvConfig(process.cwd());

const apiKey = process.env.GEMINI_API_KEY;

if (!apiKey) {
  throw new Error("GEMINI_API_KEY is missing");
}

const ai = new GoogleGenAI({ apiKey });

try {
  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: "Reply with exactly: Baht AI connected!",
  });

  console.log(response.text);
} catch (error) {
  console.error("Gemini API test failed:", error);
  process.exitCode = 1;
}
