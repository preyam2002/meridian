import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Meridian | Funding Rate Vault",
  description: "Systematic cross-market funding rate capture on Drift via Ranger Earn",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-zinc-950 text-zinc-100 antialiased">
        {children}
      </body>
    </html>
  );
}
