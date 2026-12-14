import type { Metadata, Viewport } from "next";
// Self-hosted variable fonts (npm packages) so builds never depend on Google.
// Inter covers Latin text; Noto Sans Thai provides Thai glyph coverage.
import "@fontsource-variable/inter";
import "@fontsource-variable/noto-sans-thai";
import "./globals.css";

export const metadata: Metadata = {
  title: "Baht",
  description: "Your money, one message away.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover", // lets us respect safe areas inside LINE's in-app browser
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="th" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
