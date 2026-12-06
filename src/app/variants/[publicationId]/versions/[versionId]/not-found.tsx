import type { Metadata } from "next";
import { PublicVersionNotFound } from "@/features/public-variant/public-shell";

export const metadata: Metadata = { title: "Version not found" };

export default function NotFound() {
  return <PublicVersionNotFound />;
}
