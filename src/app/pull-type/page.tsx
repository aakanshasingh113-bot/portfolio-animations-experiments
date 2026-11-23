import type { Metadata } from "next";
import { PullTypeStudio } from "@/components/pull-type/PullTypeStudio";

export const metadata: Metadata = {
  title: "PULL TYPE",
  description: "Type a word, grab a letter, pull it out of shape, and watch the rest of the word respond.",
};

export default function PullTypePage() {
  return <PullTypeStudio />;
}
