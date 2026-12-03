import type { Metadata } from "next";
import { Anton, Bricolage_Grotesque, Fraunces, Caveat, JetBrains_Mono } from "next/font/google";
import ConvexClientProvider from "./convex-provider";
import AnalyticsTracker from "./analytics-tracker";
import Day2PushNavigation from "./day2-push-navigation";
import { AndroidBackHandler } from "./back-button";
import { StructuredData } from "@/components/structured-data";
import "./globals.css";

// App look: Anton for shouty headlines, Bricolage for chat text, Caveat for side notes.
const anton = Anton({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-display",
});

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-body",
});

// Fraunces + JetBrains Mono are only used by the marketing/blog/admin pages now.
const fraunces = Fraunces({
  subsets: ["latin"],
  variable: "--font-serif",
  preload: false,
});

const caveat = Caveat({
  subsets: ["latin"],
  variable: "--font-caveat",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  preload: false,
});

export const metadata: Metadata = {
  metadataBase: new URL("https://machax.xyz"),
  title: "MachaX — Dimaag ki parliament, pocket mein.",
  description:
    "Dump your messiest thought. Your council of AI agents debates it, picks one action, drops it in Notion, and nudges you on WhatsApp.",
  openGraph: {
    siteName: "MachaX",
    locale: "en_US",
    type: "website",
    images: [
      {
        url: "https://machax.xyz/blog/landing-page.png",
        width: 1200,
        height: 630,
        alt: "MachaX \u2014 AI decision-making companion",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: ["https://machax.xyz/blog/landing-page.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${anton.variable} ${bricolage.variable} ${fraunces.variable} ${caveat.variable} ${jetbrainsMono.variable}`}
    >
      <body>
        <StructuredData
          type="Organization"
          data={{
            name: "MachaX",
            url: "https://machax.xyz",
            logo: "https://machax.xyz/blog/landing-page.png",
          }}
        />
        <StructuredData
          type="WebSite"
          data={{
            name: "MachaX",
            url: "https://machax.xyz",
          }}
        />
        <AnalyticsTracker />
        <AndroidBackHandler />
        <ConvexClientProvider>
          <Day2PushNavigation>{children}</Day2PushNavigation>
        </ConvexClientProvider>
      </body>
    </html>
  );
}
