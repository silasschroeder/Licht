"use client";
import LabView from "@/components/lab/LabView";
import { treemapLayout } from "@/lib/lab/layouts";

export default function Page() {
  return <LabView name="Treemap" layout={treemapLayout} legendKinds={["ns", "Deployment", "StatefulSet", "DaemonSet", "Job", "Pod", "Service", "PVC"]} />;
}
