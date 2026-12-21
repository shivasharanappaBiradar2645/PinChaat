import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "PinChaat — Community Foodie Discovery & AI Cravings Guide",
    template: "%s | PinChaat",
  },
  description:
    "Curated, community-driven foodie spot discovery powered by Google Gemini semantic cravings search and OpenStreetMap.",
  keywords: ["foodie", "street food", "chaat", "restaurant reviews", "semantic search", "local eats", "maps"],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-background text-foreground selection:bg-primary/20 selection:text-foreground">
        {children}
      </body>
    </html>
  );
}
