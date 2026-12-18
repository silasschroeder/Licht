"use client";
import LabView from "@/components/lab/LabView";
import { flowLayout } from "@/lib/lab/layouts";

export default function Page() {
  return <LabView name="Flow" layout={flowLayout} legendKinds={["Service", "Deployment", "StatefulSet", "Job", "Pod", "PVC", "PV"]} />;
}
