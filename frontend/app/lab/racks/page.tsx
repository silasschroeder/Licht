"use client";
import LabView from "@/components/lab/LabView";
import { racksLayout } from "@/lib/lab/layouts";

export default function Page() {
  return <LabView name="Racks" layout={racksLayout} legendKinds={["node", "Pod"]} />;
}
