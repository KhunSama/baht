
"use client";

import { useEffect, useState } from "react";

type LoginState =
  | "loading"
  | "authenticated"
  | "unauthorized"
  | "error";

export default function DashboardPage() {
  const [state, setState] =
    useState<LoginState>("loading");

  useEffect(() => {
    let cancelled = false;

    async function authenticate() {
      try {
        const { default: liff } = await import("@line/liff");

        const liffId = process.env.NEXT_PUBLIC_LIFF_ID;

        if (!liffId) {
          throw new Error("Missing LIFF configuration");
        }

        await liff.init({ liffId });

        if (cancelled) return;

        if (!liff.isLoggedIn()) {
          liff.login({
            redirectUri: window.location.href,
          });
          return;
        }

        const idToken = liff.getIDToken();

        if (!idToken) {
          throw new Error("Missing LINE ID token");
        }

        const response = await fetch("/api/auth/line", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          credentials: "same-origin",
          body: JSON.stringify({ idToken }),
        });

        if (cancelled) return;

        if (response.status === 403) {
          setState("unauthorized");
          return;
        }

        if (!response.ok) {
          throw new Error("Authentication failed");
        }

        setState("authenticated");
      } catch {
        if (!cancelled) {
          setState("error");
        }
      }
    }

    void authenticate();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="min-h-screen bg-background px-6 py-12 text-foreground">
      <div className="mx-auto max-w-md space-y-6">
        <h1 className="text-3xl font-bold text-purple-600">
          Baht 💜
        </h1>

        {state === "loading" && (
          <p>กำลังเข้าสู่ระบบด้วย LINE...</p>
        )}

        {state === "authenticated" && (
          <div className="space-y-3">
            <h2 className="text-xl font-semibold">
              เข้าสู่ระบบสำเร็จ!
            </h2>
            <p>
              ยินดีต้อนรับสู่ Baht Dashboard
            </p>
            <p className="text-sm text-gray-500">
              Financial dashboard coming next.
            </p>
          </div>
        )}

        {state === "unauthorized" && (
          <p>
            บัญชี LINE นี้ยังไม่ได้รับอนุญาตให้ใช้งาน Baht
          </p>
        )}

        {state === "error" && (
          <p>
            ไม่สามารถเข้าสู่ระบบได้ กรุณาลองใหม่อีกครั้ง
          </p>
        )}
      </div>
    </main>
  );
}
