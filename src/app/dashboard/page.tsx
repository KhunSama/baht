
"use client";

import DashboardView from "@/features/dashboard/dashboard-view";
import { useEffect, useState } from "react";

type LoginState =
  | "loading"
  | "authenticated"
  | "unauthorized"
  | "error";

const RETRY_KEY = "baht_liff_auth_retry";

export default function DashboardPage() {
  const [state, setState] = useState<LoginState>("loading");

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
            redirectUri: `${window.location.origin}/dashboard`,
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
          cache: "no-store",
          body: JSON.stringify({ idToken }),
        });

        if (cancelled) return;

        if (response.status === 401) {
          const alreadyRetried =
            sessionStorage.getItem(RETRY_KEY) === "true";

          if (!alreadyRetried) {
            sessionStorage.setItem(RETRY_KEY, "true");

            liff.logout();

            liff.login({
              redirectUri: `${window.location.origin}/dashboard`,
            });

            return;
          }

          sessionStorage.removeItem(RETRY_KEY);
          throw new Error("LINE authentication was rejected");
        }

        if (response.status === 403) {
          sessionStorage.removeItem(RETRY_KEY);
          setState("unauthorized");
          return;
        }

        if (!response.ok) {
          throw new Error(
            `Authentication failed (${response.status})`,
          );
        }

        sessionStorage.removeItem(RETRY_KEY);
        setState("authenticated");
      } catch (error) {
        if (!cancelled) {
          console.error(
            "Baht authentication failed:",
            error instanceof Error ? error.message : "Unknown error",
          );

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

        {state === "authenticated" && <DashboardView />}

        {state === "unauthorized" && (
          <p>
            บัญชี LINE นี้ยังไม่ได้รับอนุญาตให้เข้าใช้งาน Baht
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
